import { Series, SeriesOptionsBase, SeriesType } from '../model/series';
import { BarData } from '../model/data';
import { toEpochMs } from '../helpers/time';
import { autoRenkoBox, deriveRenko, resolveRenkoBox, RenkoSettings } from './derived/renko';
import { deriveLineBreak, LineBreakSettings } from './derived/line-break';
import { derivedChartSignature, normalizeLineBreakSettings, normalizeRenkoSettings, renkoBoxKeysEqual } from './derived/derived-settings';
import type { DerivedBar, DerivedError, DerivedResult } from './derived/types';
import { createDerivedRenderer } from '../renderers/derived-renderers';

export type DerivedKind = 'renko' | 'line-break';

export interface DerivedBarSeriesOptions extends SeriesOptionsBase {
    upColor: string;
    downColor: string;
    borderVisible: boolean;
}

export const defaultDerivedOptions: Record<DerivedKind, DerivedBarSeriesOptions> = {
    'renko': { visible: true, priceScaleId: 'right', upColor: '#26a69a', downColor: '#ef5350', borderVisible: true },
    'line-break': { visible: true, priceScaleId: 'right', upColor: '#26a69a', downColor: '#ef5350', borderVisible: false },
};

/**
 * Main series of a derived chart type (Renko, Line Break). `data` stays the raw source bars; `displayData`
 * is the derived bricks / lines (srcIndex / srcTime on each), so display bar i does NOT map to source bar i.
 *
 * Renko with ATR / percentage box: the box size is frozen (computed once, reused on ticks and appends). It is
 * recomputed only when the settings change, the symbol / timeframe context changes, or setData brings a new
 * first bar time (a new dataset) -- except right after beginPrepend() (older history merged in: keep the box).
 */
export class DerivedBarSeries extends Series<BarData> {
    private _derived: DerivedBarSeriesOptions;
    private readonly _kind: DerivedKind;
    private _renko: RenkoSettings;
    private _lineBreak: Required<LineBreakSettings>;
    private _bricks: DerivedBar[] = [];
    private _result: DerivedResult | null = null;
    private _version = 0;
    private _frozenBox: number | null = null;
    private _contextKey = '';
    private _tfMs = 0;
    private _keepFrozenOnce = false;
    private _dirty = true;
    private _memoLen = -1;
    private _memoFirstTime: number | null = null;
    private _memoLast: BarData | null = null;
    private _memoForming = false;
    /** A stored auto box (Traditional, boxSize unset) valid for one symbol / timeframe context key; used instead of re-deriving while the context matches */
    private _seed: { box: number; key: string } | null = null;
    /** Replay: the normal chart's box at replay start, pinned until replay stops (never recomputed from the replay buffer) */
    private _replayBox: number | null = null;
    /** Price tick frozen per context key (a later bar with more decimals must not change it); host override wins */
    private _tick: { key: string; value: number } | null = null;
    private _precisionOverride: number | null = null;
    /** Replay: the box is computed from these (full) source bars up to endIdx (the replay start), never from later bars */
    private _replayRef: { bars: readonly BarData[]; endIdx: number } | null = null;

    constructor(kind: DerivedKind, options: Partial<DerivedBarSeriesOptions> = {}, renko?: unknown, lineBreak?: unknown) {
        super(SeriesType.Candlestick, options);
        this._kind = kind;
        this._derived = { ...defaultDerivedOptions[kind], ...options };
        this._options = this._derived;
        this._renko = normalizeRenkoSettings(renko);
        this._lineBreak = normalizeLineBreakSettings(lineBreak);
    }

    /** Symbol / timeframe identity set by setContext (the key the auto box is stored with) */
    get contextKey(): string { return this._contextKey; }

    /**
     * Use `box` as the auto Traditional box while the context key equals `key` (a persisted auto box restored from a layout).
     * Another context, or new settings (applyDerivedSettings), drop it and the box is derived again.
     */
    seedAutoBox(box: number | null, key = ''): void {
        this._seed = box !== null && box > 0 && key ? { box, key } : null;
        if (this._frozenBox !== box) { // the live series already holds exactly this box (just persisted): nothing to recompute
            this._frozenBox = null;
            this._dirty = true;
        }
    }

    get kind(): DerivedKind { return this._kind; }
    get derivedOptions(): Readonly<DerivedBarSeriesOptions> { return this._derived; }
    get renkoSettings(): Readonly<RenkoSettings> { return this._renko; }
    get lineBreakSettings(): Readonly<Required<LineBreakSettings>> { return this._lineBreak; }

    applyOptions(options: Partial<DerivedBarSeriesOptions>): void {
        this._derived = { ...this._derived, ...options };
        this._options = this._derived;
    }

    /**
     * New settings (normalised): rebuilds the bricks. The frozen / seeded / replay-pinned box is kept when no box-relevant key
     * changed (colours, wicks, open mode, source, reversal, anchor ...), so such an edit never resizes the bricks; otherwise
     * the box is re-frozen.
     */
    applyDerivedSettings(renko?: unknown, lineBreak?: unknown): void {
        const prev = this._renko;
        if (renko !== undefined) this._renko = normalizeRenkoSettings(renko);
        if (lineBreak !== undefined) this._lineBreak = normalizeLineBreakSettings(lineBreak);
        if (!renkoBoxKeysEqual(prev, this._renko)) {
            this._frozenBox = null;
            this._seed = null;
            this._replayBox = null;
        }
        this._dirty = true;
        this.syncDerived();
        this._dataChanged.fire();
    }

    /** Host price precision (decimals) override; null = estimate the tick from the data (frozen per context). */
    setPrecisionOverride(precision: number | null): void {
        const p = precision === null || !Number.isFinite(precision) ? null : Math.max(0, Math.min(12, Math.round(precision)));
        if (p === this._precisionOverride) return;
        this._precisionOverride = p;
        this._dirty = true;
    }

    private _currentTick(): number | undefined {
        if (this._precisionOverride !== null) return Math.pow(10, -this._precisionOverride);
        const t = this._tick;
        if (t && t.key === this._contextKey) return t.value;
        const p = this.pricePrecision;
        if (p === null || !(p >= 0 && p <= 12)) return undefined;
        this._tick = { key: this._contextKey, value: Math.pow(10, -p) };
        return this._tick.value;
    }

    /** Symbol / timeframe identity and the timeframe length (for the forming flag). A changed key re-freezes the box. */
    setContext(key: string, timeframeMs: number): void {
        const changed = key !== this._contextKey;
        this._contextKey = key;
        this._tfMs = Number.isFinite(timeframeMs) && timeframeMs > 0 ? timeframeMs : 0;
        if (changed) { this._frozenBox = null; this._replayBox = null; this._dirty = true; }
    }

    /** The next setData is older history merged in front of the current bars: keep the frozen box. */
    beginPrepend(): void {
        this._keepFrozenOnce = true;
    }

    /** Chart-type signature (type + the settings it uses), see derivedChartSignature */
    get signature(): string {
        return derivedChartSignature(this._kind, this._renko, this._lineBreak);
    }

    /**
     * Replay: pin the frozen box (ATR 'last', percentage, auto traditional) to the full loaded source bars `bars`, so replay
     * bricks use the SAME box as the normal chart (the box is one number; the bricks are still built only from the bars the
     * series holds, i.e. up to the cursor). `endIdx` is the last index of `bars` (a smaller value limits the box to bars[0..endIdx]).
     * Re-frozen now and again after any settings / context reset, until cleared with `setReplayFreeze(null)`.
     * Same bars + index again is a no-op.
     */
    setReplayFreeze(bars: readonly BarData[] | null, endIdx = -1): void {
        const next = bars && endIdx >= 0 ? { bars, endIdx: Math.min(endIdx, bars.length - 1) } : null;
        const cur = this._replayRef;
        if (cur === next || (cur && next && cur.bars === next.bars && cur.endIdx === next.endIdx)) return;
        if (next && !cur) {
            // replay start: pin the box the normal chart shows right now (frozen, else the stored auto box of this context)
            this.syncDerived();
            const sd = this._seed;
            this._replayBox = this._frozenBox !== null && this._frozenBox > 0 ? this._frozenBox
                : sd && sd.key === this._contextKey ? sd.box : null;
        } else if (!next) this._replayBox = null;
        this._replayRef = next;
        this._frozenBox = null;
        this._dirty = true;
    }

    /** True while a replay freeze is set */
    get replayFrozen(): boolean {
        return this._replayRef !== null;
    }

    /** Number of bricks that are final (not provisional): the "next brick" replay step waits for this to grow */
    get closedBrickCount(): number {
        this.syncDerived();
        const b = this._bricks;
        let n = b.length;
        while (n > 0 && (b[n - 1] as DerivedBar).provisional) n--;
        return n;
    }

    /** The box size in use (frozen for ATR / percentage); NaN for Line Break / when nothing could be derived. */
    get boxSize(): number {
        this.syncDerived();
        return this._result?.boxSize ?? NaN;
    }

    get error(): DerivedError | undefined {
        this.syncDerived();
        return this._result?.error;
    }

    get truncated(): boolean {
        this.syncDerived();
        return !!this._result?.truncated;
    }

    override get isOneToOne(): boolean { return false; }

    override get displayData(): readonly BarData[] {
        this.syncDerived();
        return this._bricks;
    }

    override get derivedVersion(): number {
        this.syncDerived();
        return this._version;
    }

    override sourceIndexOf(displayIdx: number): number {
        this.syncDerived();
        const b = this._bricks[displayIdx];
        if (b) return b.srcIndex;
        return displayIdx < 0 ? 0 : Math.max(0, this._data.length - 1);
    }

    /** Display index of the first brick produced by source bar `srcIdx`, or -1 */
    firstBrickOfSource(srcIdx: number): number {
        this.syncDerived();
        const f = this._result?.firstBrickOfSrc;
        return f && srcIdx >= 0 && srcIdx < f.length ? f[srcIdx] : -1;
    }

    override setData(data: BarData[]): void {
        const firstTime = data.length > 0 ? toEpochMs(data[0].time) : null;
        if (!this._keepFrozenOnce && firstTime !== (this._memoFirstTime ?? null)) this._frozenBox = null;
        this._keepFrozenOnce = false;
        super.setData(data);
    }

    override invalidateDerived(_fromIndex: number = 0): void {
        this._dirty = true;
    }

    override syncDerived(): void {
        const data = this._data;
        const n = data.length;
        const last = n > 0 ? data[n - 1] : null;
        const firstTime = n > 0 ? toEpochMs(data[0].time) : null;
        const forming = !!last && this._tfMs > 0 && toEpochMs(last.time) + this._tfMs > Date.now();
        const m = this._memoLast;
        const sameLast = !!last && !!m && last.time === m.time && last.open === m.open && last.high === m.high
            && last.low === m.low && last.close === m.close && last.volume === m.volume;
        if (!this._dirty && n === this._memoLen && firstTime === this._memoFirstTime && forming === this._memoForming
            && (n === 0 || sameLast)) {
            return;
        }
        this._dirty = false;
        this._recompute(data, forming);
        this._memoLen = n;
        this._memoFirstTime = firstTime;
        this._memoLast = last ? { ...last } : null;
        this._memoForming = forming;
        this._version++;
    }

    private _recompute(data: readonly BarData[], forming: boolean): void {
        let res: DerivedResult;
        if (this._kind === 'renko') {
            let s = this._renko;
            const tick = this._currentTick();
            // frozen box: ATR 'last' / percentage / an unset traditional box (auto nice). Rolling ATR, log and UniRenko need no freeze.
            const needFreeze = s.style !== 'unirenko' && (
                (s.boxMethod === 'atr' && s.atrTiming !== 'rolling') || s.boxMethod === 'percentage'
                || (s.boxMethod === 'traditional' && !(s.boxSize !== undefined && s.boxSize > 0)));
            if (needFreeze) {
                // computed once (here) and frozen, ticks and appends reuse it
                if (this._frozenBox === null || !(this._frozenBox > 0)) {
                    // replay: the SAME box as the normal chart (all loaded bars, not just the ones up to the replay start)
                    const ref = this._replayRef;
                    const src: readonly BarData[] = ref ? ref.bars : data;
                    const endIdx = ref && ref.endIdx < ref.bars.length - 1 ? ref.endIdx : undefined;
                    let box: number;
                    const seed = this._seed;
                    if (this._replayBox !== null && this._replayBox > 0) box = this._replayBox;
                    else if (s.boxMethod === 'traditional' && seed && seed.key === this._contextKey) box = seed.box;
                    else if (s.boxMethod === 'traditional') box = src.length > 0 ? autoRenkoBox(src[endIdx ?? src.length - 1].close, tick) : NaN;
                    else box = resolveRenkoBox(src, s, { tick, atrEndIdx: endIdx });
                    this._frozenBox = Number.isFinite(box) && box > 0 ? box : null;
                }
                s = { ...s, boxMethod: 'traditional', boxSize: this._frozenBox ?? NaN };
            }
            res = deriveRenko(data, s, { formingLast: forming, tick });
        } else {
            res = deriveLineBreak(data, this._lineBreak, { formingLast: forming });
        }
        this._result = res;
        this._bricks = res.bricks;
    }

    getRenderer(): unknown {
        return createDerivedRenderer(this);
    }

    /** Colour for the last-price label */
    lastValueColor(bar: BarData): string {
        return bar.close >= bar.open ? this._derived.upColor : this._derived.downColor;
    }

    override destroy(): void {
        super.destroy();
        this._bricks = [];
        this._result = null;
    }
}

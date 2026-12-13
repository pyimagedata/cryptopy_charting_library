import { Series, SeriesOptionsBase, SeriesType } from '../model/series';
import { BarData } from '../model/data';
import { toEpochMs } from '../helpers/time';
import { deriveRenko, resolveRenkoBox, RenkoSettings } from './derived/renko';
import { deriveLineBreak, LineBreakSettings } from './derived/line-break';
import { derivedChartSignature, normalizeLineBreakSettings, normalizeRenkoSettings } from './derived/derived-settings';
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

    get kind(): DerivedKind { return this._kind; }
    get derivedOptions(): Readonly<DerivedBarSeriesOptions> { return this._derived; }
    get renkoSettings(): Readonly<RenkoSettings> { return this._renko; }
    get lineBreakSettings(): Readonly<Required<LineBreakSettings>> { return this._lineBreak; }

    applyOptions(options: Partial<DerivedBarSeriesOptions>): void {
        this._derived = { ...this._derived, ...options };
        this._options = this._derived;
    }

    /** New settings (normalised): rebuilds the bricks and re-freezes the box. */
    applyDerivedSettings(renko?: unknown, lineBreak?: unknown): void {
        if (renko !== undefined) this._renko = normalizeRenkoSettings(renko);
        if (lineBreak !== undefined) this._lineBreak = normalizeLineBreakSettings(lineBreak);
        this._frozenBox = null;
        this._dirty = true;
        this.syncDerived();
        this._dataChanged.fire();
    }

    /** Symbol / timeframe identity and the timeframe length (for the forming flag). A changed key re-freezes the box. */
    setContext(key: string, timeframeMs: number): void {
        const changed = key !== this._contextKey;
        this._contextKey = key;
        this._tfMs = Number.isFinite(timeframeMs) && timeframeMs > 0 ? timeframeMs : 0;
        if (changed) { this._frozenBox = null; this._dirty = true; }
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
     * Replay: pin the ATR / percentage box to the source bars up to `endIdx` (the replay start) of `bars`, so no later
     * bar leaks into the box size. The box is re-frozen from them now and again after any settings / context reset,
     * until cleared with `setReplayFreeze(null)` (replay stop: back to the normal freeze on the loaded data).
     * Same bars + index again is a no-op.
     */
    setReplayFreeze(bars: readonly BarData[] | null, endIdx = -1): void {
        const next = bars && endIdx >= 0 ? { bars, endIdx: Math.min(endIdx, bars.length - 1) } : null;
        const cur = this._replayRef;
        if (cur === next || (cur && next && cur.bars === next.bars && cur.endIdx === next.endIdx)) return;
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
            if (s.boxMethod !== 'traditional') {
                // ATR / percentage: computed once (here) and frozen, ticks and appends reuse it
                if (this._frozenBox === null || !(this._frozenBox > 0)) {
                    const ref = this._replayRef;
                    const box = ref ? resolveRenkoBox(ref.bars, s, { atrEndIdx: ref.endIdx }) : resolveRenkoBox(data, s, {});
                    this._frozenBox = Number.isFinite(box) && box > 0 ? box : null;
                }
                s = { ...s, boxMethod: 'traditional', boxSize: this._frozenBox ?? NaN };
            }
            res = deriveRenko(data, s, { formingLast: forming });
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

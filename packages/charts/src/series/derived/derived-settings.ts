// Pure (DOM-free) settings of the derived chart types: defaults, defensive normalisation, persisted shape.
import type { LineBreakSettings } from './line-break';
import type { RenkoSettings, RenkoStyle } from './renko';

export const RENKO_ATR_MIN = 2;
export const RENKO_ATR_MAX = 200;
export const RENKO_PERCENT_MIN = 0.01;
export const RENKO_PERCENT_MAX = 50;
export const RENKO_REVERSAL_MIN = 1;
export const RENKO_REVERSAL_MAX = 10;
export const RENKO_OFFSET_PCT_MIN = 0;
export const RENKO_TREND_OFFSET_PCT_MAX = 99;
export const RENKO_REVERSAL_OFFSET_PCT_MAX = 100;
export const RENKO_UNI_TICKS_MIN = 1;
export const RENKO_UNI_TICKS_MAX = 1_000_000;
export const RENKO_UNI_OPEN_TICKS_MAX = 1_000_000;
export const RENKO_STYLES: readonly RenkoStyle[] = ['classic', 'median', 'geometric', 'turbo', 'custom', 'unirenko'];
export const LINE_BREAK_LINES_MIN = 1;
export const LINE_BREAK_LINES_MAX = 10;

/** Persisted under ChartStyleState.derived: { renko, lineBreak } (each optional) */
export interface DerivedSettingsState {
    renko?: RenkoSettings;
    lineBreak?: LineBreakSettings;
}

/** The settings of a layout saved before the variants existed (and the base every saved object is merged onto): ATR(14) 'last', close, reversal 2. */
export function legacyRenkoSettings(): RenkoSettings {
    return { boxMethod: 'atr', atrLength: 14, source: 'close', reversal: 2, wicks: false };
}

/**
 * Defaults of a NEW chart (no saved settings): Traditional with an auto "nice" box (boxSize unset: about price / 200 on the
 * 1-2-2.5-5 ladder, tick-rounded, frozen once per dataset by DerivedBarSeries), Classic style, trend-ordered HL.
 */
export function defaultRenkoSettings(): RenkoSettings {
    return {
        boxMethod: 'traditional', atrLength: 14, source: 'close', reversal: 2, wicks: false,
        style: 'classic', trendOffset: 0, reversalOffset: 0, uniTrendTicks: 10, uniReversalTicks: 20, uniOpenTicks: 0,
        atrTiming: 'last', rounding: 'tick', anchor: 'aligned', wickMode: 'off', openMode: 'renko', hlOrder: 'trend',
    };
}

/**
 * Restoring a saved chart style: a Renko layout without a saved renko object predates the variants, so it gets the legacy
 * settings (ATR 14, old behaviour) instead of the new default. Anything else is returned unchanged.
 */
export function restoreDerivedState(type: string, derived: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
    if (type === 'renko' && !(derived && 'renko' in derived)) return { ...(derived ?? {}), renko: legacyRenkoSettings() };
    return derived;
}

/**
 * Auto box persistence. The derived blob keeps the resolved auto box in renko.boxSize together with `autoBoxKey` (the
 * symbol / timeframe context it was derived for). `live` are the series' settings (Traditional, boxSize unset = auto), `box`
 * the box the series resolved, `key` its context key. Returns the derived state with box + key written, or null when nothing
 * must be written: not an auto Traditional box, UniRenko, invalid box / key, a user-typed box stored (boxSize without
 * autoBoxKey is never overwritten), or the same context already stored (the stored box stays, once per context).
 */
export function withAutoRenkoBox(derived: Record<string, unknown> | undefined, live: RenkoSettings, box: number, key: string): Record<string, unknown> | null {
    if (live.boxMethod !== 'traditional' || live.style === 'unirenko' || (live.boxSize !== undefined && live.boxSize > 0)) return null;
    if (!(box > 0) || !Number.isFinite(box) || !key) return null;
    const stored = (derived?.renko ?? undefined) as { boxSize?: unknown } | undefined;
    const storedKey = derived?.autoBoxKey;
    if (stored && typeof stored.boxSize === 'number' && stored.boxSize > 0) {
        if (typeof storedKey !== 'string' || storedKey === key) return null; // user box, or this context is already stored
    }
    return { ...(derived ?? {}), renko: { ...(stored ?? live), boxSize: box }, autoBoxKey: key };
}

/**
 * Restore side: splits a persisted derived blob into the renko settings the series is built from and the auto box to seed.
 * With an `autoBoxKey` the stored boxSize is an auto box (not user-typed): it is removed from the settings (the series stays
 * auto) and returned as `seed` (used only while the context key matches). Without a key the box is user-set and kept.
 */
export function splitAutoRenkoBox(derived: Record<string, unknown> | undefined): { renko: unknown; seed: { box: number; key: string } | null } {
    const renko = derived?.renko;
    const key = derived?.autoBoxKey;
    if (typeof renko !== 'object' || renko === null || typeof key !== 'string' || !key) return { renko, seed: null };
    const { boxSize, ...rest } = renko as Record<string, unknown>;
    return { renko: rest, seed: typeof boxSize === 'number' && boxSize > 0 ? { box: boxSize, key } : null };
}

export function defaultLineBreakSettings(): Required<LineBreakSettings> {
    return { lines: 3 };
}

const clampInt = (v: unknown, min: number, max: number): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : undefined;

const clampNum = (v: unknown, min: number, max: number): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined;

/**
 * Any input -> a valid RenkoSettings. Not an object (undefined, null, junk): the NEW chart defaults. An object (a saved layout or
 * a patch of the dialog): merged onto the legacy settings, so an old blob keeps exactly its old behaviour. The variant keys
 * (style, offsets, atrTiming, rounding, anchor, wickMode, openMode, hlOrder) are only present in the result when the input has
 * a valid value for them; the engine treats a missing key as the legacy behaviour. Invalid fields fall back to the base;
 * a traditional box size stays unset when invalid (= auto).
 */
export function normalizeRenkoSettings(raw: unknown): RenkoSettings {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return defaultRenkoSettings();
    const o = raw as Record<string, unknown>;
    const out: RenkoSettings = legacyRenkoSettings();
    if (o.boxMethod === 'traditional' || o.boxMethod === 'atr' || o.boxMethod === 'percentage' || o.boxMethod === 'log') out.boxMethod = o.boxMethod;
    if (typeof o.boxSize === 'number' && Number.isFinite(o.boxSize) && o.boxSize > 0) out.boxSize = o.boxSize;
    const atr = clampInt(o.atrLength, RENKO_ATR_MIN, RENKO_ATR_MAX);
    if (atr !== undefined) out.atrLength = atr;
    if (typeof o.percent === 'number' && Number.isFinite(o.percent)) out.percent = Math.min(RENKO_PERCENT_MAX, Math.max(RENKO_PERCENT_MIN, o.percent));
    if (o.source === 'close' || o.source === 'hl') out.source = o.source;
    const rev = clampInt(o.reversal, RENKO_REVERSAL_MIN, RENKO_REVERSAL_MAX);
    if (rev !== undefined) out.reversal = rev;
    if (typeof o.wicks === 'boolean') out.wicks = o.wicks;
    if (typeof o.style === 'string' && (RENKO_STYLES as readonly string[]).includes(o.style)) out.style = o.style as RenkoStyle;
    const to = clampNum(o.trendOffset, RENKO_OFFSET_PCT_MIN, RENKO_TREND_OFFSET_PCT_MAX);
    if (to !== undefined) out.trendOffset = to;
    const ro = clampNum(o.reversalOffset, RENKO_OFFSET_PCT_MIN, RENKO_REVERSAL_OFFSET_PCT_MAX);
    if (ro !== undefined) out.reversalOffset = ro;
    const ut = clampInt(o.uniTrendTicks, RENKO_UNI_TICKS_MIN, RENKO_UNI_TICKS_MAX);
    if (ut !== undefined) out.uniTrendTicks = ut;
    const ur = clampInt(o.uniReversalTicks, RENKO_UNI_TICKS_MIN, RENKO_UNI_TICKS_MAX);
    if (ur !== undefined) out.uniReversalTicks = ur;
    const uo = clampInt(o.uniOpenTicks, 0, RENKO_UNI_OPEN_TICKS_MAX);
    if (uo !== undefined) out.uniOpenTicks = uo;
    if (o.atrTiming === 'last' || o.atrTiming === 'rolling') out.atrTiming = o.atrTiming;
    if (o.rounding === 'tick' || o.rounding === 'nice') out.rounding = o.rounding;
    if (o.anchor === 'aligned' || o.anchor === 'first') out.anchor = o.anchor;
    if (o.wickMode === 'off' || o.wickMode === 'full' || o.wickMode === 'counter') {
        out.wickMode = o.wickMode;
        out.wicks = o.wickMode !== 'off';
    }
    if (o.openMode === 'renko' || o.openMode === 'real') out.openMode = o.openMode;
    if (o.hlOrder === 'candle' || o.hlOrder === 'trend') out.hlOrder = o.hlOrder;
    return out;
}

const BOX_KEYS = ['boxMethod', 'boxSize', 'atrLength', 'atrTiming', 'percent', 'rounding', 'style', 'uniTrendTicks', 'uniReversalTicks', 'uniOpenTicks'] as const;

/** True when both settings produce the same box (no box-relevant key differs): other keys never resize the bricks. */
export function renkoBoxKeysEqual(a: RenkoSettings, b: RenkoSettings): boolean {
    for (const k of BOX_KEYS) if (a[k] !== b[k]) return false;
    return true;
}

export function normalizeLineBreakSettings(raw: unknown): Required<LineBreakSettings> {
    const o = (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) ? raw as Record<string, unknown> : {};
    const lines = clampInt(o.lines, LINE_BREAK_LINES_MIN, LINE_BREAK_LINES_MAX);
    return { lines: lines ?? defaultLineBreakSettings().lines };
}

/** Validates the renko / lineBreak members of a persisted `derived` blob; other members are returned untouched. */
export function normalizeDerivedBlob(raw: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = { ...raw };
    if ('renko' in out) {
        const r = out.renko;
        out.renko = typeof r === 'object' && r !== null && !Array.isArray(r) ? normalizeRenkoSettings(r) : legacyRenkoSettings(); // junk: the old look, not the new default
    }
    if ('lineBreak' in out) out.lineBreak = normalizeLineBreakSettings(out.lineBreak);
    return out;
}

/** Brick size suggestion for 'traditional' when none is set: the ATR rounded to the symbol's price precision (or 2 significant digits) */
export function roundBoxSize(atr: number, precision: number | null): number {
    if (!(atr > 0) || !Number.isFinite(atr)) return NaN;
    if (precision !== null && precision >= 0 && precision <= 12) {
        const step = Math.pow(10, -precision);
        const r = Math.round(atr / step) * step;
        if (r > 0) return Number(r.toFixed(precision));
    }
    return Number(atr.toPrecision(2));
}

/**
 * Signature of a derived chart type + its settings: part of the Evo run context key and of script alert run keys, so
 * a type / settings change re-runs scripts and a Renko run is never mistaken for a candle run. '' for time-based types.
 * Only the settings the type actually uses are included; no '|' (the key format 'symbol|timeframe|sig' relies on it).
 */
export function derivedChartSignature(kind: 'renko' | 'line-break', renko?: unknown, lineBreak?: unknown): string {
    if (kind === 'line-break') return `line-break:${normalizeLineBreakSettings(lineBreak).lines}`;
    const r = normalizeRenkoSettings(renko);
    const size = r.boxMethod === 'traditional' ? r.boxSize : r.boxMethod === 'atr' ? r.atrLength : r.percent;
    let sig = `renko:${r.boxMethod}/${size ?? ''}/${r.source}/${r.reversal ?? 2}/${(r.wickMode ?? (r.wicks ? 'full' : 'off')) === 'off' ? 0 : 1}`;
    // variant keys: appended only when they differ from the legacy behaviour, so old signatures stay unchanged
    const extra: string[] = [];
    const wm = r.wickMode ?? (r.wicks ? 'full' : 'off');
    if (wm === 'counter') extra.push('wc');
    if (r.style && r.style !== 'classic') {
        extra.push(r.style === 'custom' ? `custom${r.trendOffset ?? 0}:${r.reversalOffset ?? 0}`
            : r.style === 'unirenko' ? `uni${r.uniTrendTicks ?? ''}:${r.uniReversalTicks ?? ''}:${r.uniOpenTicks ?? 0}` : r.style);
    }
    if (r.atrTiming === 'rolling') extra.push('roll');
    if (r.rounding) extra.push('r' + r.rounding);
    if (r.anchor === 'first') extra.push('af');
    if (r.openMode === 'real') extra.push('real');
    if (r.hlOrder === 'trend') extra.push('hlt');
    if (extra.length) sig += '/' + extra.join('.');
    return sig;
}

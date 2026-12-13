// Pure (DOM-free) settings of the derived chart types: defaults, defensive normalisation, persisted shape.
import type { LineBreakSettings } from './line-break';
import type { RenkoSettings } from './renko';

export const RENKO_ATR_MIN = 2;
export const RENKO_ATR_MAX = 200;
export const RENKO_PERCENT_MIN = 0.01;
export const RENKO_PERCENT_MAX = 50;
export const RENKO_REVERSAL_MIN = 1;
export const RENKO_REVERSAL_MAX = 10;
export const LINE_BREAK_LINES_MIN = 1;
export const LINE_BREAK_LINES_MAX = 10;

/** Persisted under ChartStyleState.derived: { renko, lineBreak } (each optional) */
export interface DerivedSettingsState {
    renko?: RenkoSettings;
    lineBreak?: LineBreakSettings;
}

export function defaultRenkoSettings(): RenkoSettings {
    return { boxMethod: 'atr', atrLength: 14, source: 'close', reversal: 2, wicks: false };
}

export function defaultLineBreakSettings(): Required<LineBreakSettings> {
    return { lines: 3 };
}

const clampInt = (v: unknown, min: number, max: number): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : undefined;

/** Any input -> a valid RenkoSettings (invalid fields fall back to the defaults; a traditional box size stays unset when invalid) */
export function normalizeRenkoSettings(raw: unknown): RenkoSettings {
    const d = defaultRenkoSettings();
    const o = (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) ? raw as Record<string, unknown> : {};
    const out: RenkoSettings = { ...d };
    if (o.boxMethod === 'traditional' || o.boxMethod === 'atr' || o.boxMethod === 'percentage') out.boxMethod = o.boxMethod;
    if (typeof o.boxSize === 'number' && Number.isFinite(o.boxSize) && o.boxSize > 0) out.boxSize = o.boxSize;
    const atr = clampInt(o.atrLength, RENKO_ATR_MIN, RENKO_ATR_MAX);
    if (atr !== undefined) out.atrLength = atr;
    if (typeof o.percent === 'number' && Number.isFinite(o.percent)) out.percent = Math.min(RENKO_PERCENT_MAX, Math.max(RENKO_PERCENT_MIN, o.percent));
    if (o.source === 'close' || o.source === 'hl') out.source = o.source;
    const rev = clampInt(o.reversal, RENKO_REVERSAL_MIN, RENKO_REVERSAL_MAX);
    if (rev !== undefined) out.reversal = rev;
    if (typeof o.wicks === 'boolean') out.wicks = o.wicks;
    return out;
}

export function normalizeLineBreakSettings(raw: unknown): Required<LineBreakSettings> {
    const o = (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) ? raw as Record<string, unknown> : {};
    const lines = clampInt(o.lines, LINE_BREAK_LINES_MIN, LINE_BREAK_LINES_MAX);
    return { lines: lines ?? defaultLineBreakSettings().lines };
}

/** Validates the renko / lineBreak members of a persisted `derived` blob; other members are returned untouched. */
export function normalizeDerivedBlob(raw: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = { ...raw };
    if ('renko' in out) out.renko = normalizeRenkoSettings(out.renko);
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
    return `renko:${r.boxMethod}/${size ?? ''}/${r.source}/${r.reversal ?? 2}/${r.wicks ? 1 : 0}`;
}

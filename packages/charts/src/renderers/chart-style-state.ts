// Pure (DOM-free) persisted chart style state: schema, defensive normalisation, settings rows.
import { ChartTypeId, allChartTypeIds } from './chart-style-helpers';
import { normalizeDerivedBlob } from '../series/derived/derived-settings';

export type StyleValue = string | number | boolean;
export type StyleOptions = Record<string, StyleValue>;

/**
 * Persisted per-chart style. `styles` holds the option overrides of each chart type the user changed.
 * `derived` holds the settings of the derived chart types: { renko, lineBreak } are validated, any other member
 * (later types) is carried through untouched (plain JSON objects only) so a newer layout survives a round trip.
 */
export interface ChartStyleState {
    type: ChartTypeId;
    styles: Partial<Record<ChartTypeId, StyleOptions>>;
    derived?: Record<string, unknown>;
}

type FieldSpec = 'color' | 'bool' | { min: number; max: number };

const UPDOWN: Record<string, FieldSpec> = { upColor: 'color', downColor: 'color' };

/** Allowed option keys (and value kind) per chart type. */
export const STYLE_SCHEMA: Record<ChartTypeId, Record<string, FieldSpec>> = {
    'candles': {
        upColor: 'color', downColor: 'color', wickUpColor: 'color', wickDownColor: 'color',
        borderUpColor: 'color', borderDownColor: 'color', wickVisible: 'bool', borderVisible: 'bool',
    },
    'heiken-ashi': { ...UPDOWN, wickVisible: 'bool', borderVisible: 'bool' },
    'line': { color: 'color', lineWidth: { min: 1, max: 6 } },
    'area': { lineColor: 'color', topColor: 'color', bottomColor: 'color', lineWidth: { min: 1, max: 6 } },
    'bars': { ...UPDOWN, hlcOnly: 'bool' },
    'hollow-candles': { ...UPDOWN },
    'columns': { ...UPDOWN },
    'high-low': { ...UPDOWN },
    'baseline': {
        baseLevelPct: { min: 0, max: 100 }, lineWidth: { min: 1, max: 6 },
        topLineColor: 'color', topFillColor: 'color', bottomLineColor: 'color', bottomFillColor: 'color',
    },
    'step-line': { lineColor: 'color', lineWidth: { min: 1, max: 6 } },
    'line-markers': { lineColor: 'color', lineWidth: { min: 1, max: 6 } },
    'renko': { ...UPDOWN, borderVisible: 'bool' },
    'line-break': { ...UPDOWN, borderVisible: 'bool' },
    'hlc-area': {
        ...UPDOWN, lineColor: 'color', lineWidth: { min: 1, max: 6 }, topFillColor: 'color', bottomFillColor: 'color',
    },
};

/** Upper bound of the reserved `derived` blob (JSON chars); larger input is dropped */
export const MAX_DERIVED_JSON = 8 * 1024;

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB = /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:0|1|0?\.\d+|1\.0+)\s*)?\)$/i;

export function isValidColor(v: unknown): v is string {
    return typeof v === 'string' && v.length <= 40 && (HEX.test(v) || RGB.test(v));
}

function normalizeOptions(type: ChartTypeId, raw: unknown): StyleOptions | null {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const schema = STYLE_SCHEMA[type];
    const out: StyleOptions = {};
    for (const key of Object.keys(schema)) {
        if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
        const v = (raw as Record<string, unknown>)[key];
        const spec = schema[key];
        if (spec === 'color') { if (isValidColor(v)) out[key] = v; }
        else if (spec === 'bool') { if (typeof v === 'boolean') out[key] = v; }
        else if (typeof v === 'number' && Number.isFinite(v)) out[key] = Math.min(spec.max, Math.max(spec.min, v));
    }
    return out;
}

export function defaultChartStyleState(): ChartStyleState {
    return { type: 'candles', styles: {} };
}

/** Defensive parse of anything (saved layouts, cloud sync): unknown type -> candles, unknown keys / bad values dropped. */
export function normalizeChartStyleState(raw: unknown, fallbackType: unknown = 'candles'): ChartStyleState {
    const ids = allChartTypeIds() as string[];
    const obj = (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) ? raw as Record<string, unknown> : {};
    const typeCandidate = typeof obj.type === 'string' ? obj.type : fallbackType;
    const type: ChartTypeId = typeof typeCandidate === 'string' && ids.includes(typeCandidate) ? typeCandidate as ChartTypeId : 'candles';
    const styles: Partial<Record<ChartTypeId, StyleOptions>> = {};
    const rawStyles = (typeof obj.styles === 'object' && obj.styles !== null && !Array.isArray(obj.styles)) ? obj.styles as Record<string, unknown> : {};
    for (const id of ids as ChartTypeId[]) {
        if (!Object.prototype.hasOwnProperty.call(rawStyles, id)) continue;
        const o = normalizeOptions(id, rawStyles[id]);
        if (o && Object.keys(o).length > 0) styles[id] = o;
    }
    const state: ChartStyleState = { type, styles };
    if (typeof obj.derived === 'object' && obj.derived !== null && !Array.isArray(obj.derived)) {
        try {
            const json = JSON.stringify(obj.derived);
            if (json.length <= MAX_DERIVED_JSON) state.derived = normalizeDerivedBlob(JSON.parse(json)); // oversized blobs are dropped
        } catch { /* not serialisable: drop */ }
    }
    return state;
}

/** Keep only the valid options of one chart type (used when applying a settings draft). */
export function sanitizeStyleOptions(type: ChartTypeId, raw: unknown): StyleOptions {
    return normalizeOptions(type, raw) ?? {};
}

// ---- Colour helpers (settings chips edit opaque hex; fills keep their alpha) ----

/** '#rrggbb' for any colour accepted by isValidColor (alpha dropped); null if it cannot be read. */
export function toHexColor(c: string): string | null {
    if (!isValidColor(c)) return null;
    if (c[0] === '#') {
        if (c.length === 4 || c.length === 5) return ('#' + c[1] + c[1] + c[2] + c[2] + c[3] + c[3]).toLowerCase();
        return c.slice(0, 7).toLowerCase();
    }
    const m = c.match(/\d+(?:\.\d+)?/g);
    if (!m || m.length < 3) return null;
    return '#' + m.slice(0, 3).map(n => Math.min(255, Number(n)).toString(16).padStart(2, '0')).join('');
}

/** Alpha of a colour string (1 for opaque hex / rgb). */
export function colorAlpha(c: string): number {
    if (c[0] === '#') {
        if (c.length === 9) return parseInt(c.slice(7, 9), 16) / 255;
        if (c.length === 5) return parseInt(c[4] + c[4], 16) / 255;
        return 1;
    }
    const m = c.match(/\d+(?:\.\d+)?|\.\d+/g);
    return m && m.length >= 4 ? Math.min(1, Number(m[3])) : 1;
}

/** rgba() string of a '#rrggbb' colour with the given alpha. */
export function hexWithAlpha(hex: string, alpha: number): string {
    const h = toHexColor(hex) ?? '#000000';
    const r = parseInt(h.slice(1, 3), 16), g = parseInt(h.slice(3, 5), 16), b = parseInt(h.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${Math.round(alpha * 100) / 100})`;
}

// ---- Settings rows (Symbol tab) ----

export type StyleRow =
    | { kind: 'updown'; label: string; up: string; down: string }
    | { kind: 'color'; label: string; key: string; fill?: boolean }
    | { kind: 'number'; label: string; key: string; min: number; max: number; step: number }
    | { kind: 'bool'; label: string; key: string };

const LINE_W: StyleRow = { kind: 'number', label: 'Line width', key: 'lineWidth', min: 1, max: 6, step: 1 };

export const STYLE_ROWS: Partial<Record<ChartTypeId, StyleRow[]>> = {
    'line': [{ kind: 'color', label: 'Color', key: 'color' }, LINE_W],
    'area': [{ kind: 'color', label: 'Color', key: 'lineColor' }, { kind: 'color', label: 'Fill', key: 'topColor', fill: true }, LINE_W],
    'bars': [{ kind: 'updown', label: 'Up / down colors', up: 'upColor', down: 'downColor' }, { kind: 'bool', label: 'HLC only (no open tick)', key: 'hlcOnly' }],
    'hollow-candles': [{ kind: 'updown', label: 'Up / down colors', up: 'upColor', down: 'downColor' }],
    'columns': [{ kind: 'updown', label: 'Up / down colors', up: 'upColor', down: 'downColor' }],
    'high-low': [{ kind: 'updown', label: 'Up / down colors', up: 'upColor', down: 'downColor' }],
    'step-line': [{ kind: 'color', label: 'Color', key: 'lineColor' }, LINE_W],
    'line-markers': [{ kind: 'color', label: 'Color', key: 'lineColor' }, LINE_W],
    'baseline': [
        { kind: 'number', label: 'Base level (%)', key: 'baseLevelPct', min: 0, max: 100, step: 1 },
        { kind: 'color', label: 'Top line', key: 'topLineColor' },
        { kind: 'color', label: 'Top fill', key: 'topFillColor', fill: true },
        { kind: 'color', label: 'Bottom line', key: 'bottomLineColor' },
        { kind: 'color', label: 'Bottom fill', key: 'bottomFillColor', fill: true },
        LINE_W,
    ],
    'renko': [{ kind: 'updown', label: 'Up / down colors', up: 'upColor', down: 'downColor' }, { kind: 'bool', label: 'Borders', key: 'borderVisible' }],
    'line-break': [{ kind: 'updown', label: 'Up / down colors', up: 'upColor', down: 'downColor' }, { kind: 'bool', label: 'Borders', key: 'borderVisible' }],
    'hlc-area': [
        { kind: 'updown', label: 'High / low lines', up: 'upColor', down: 'downColor' },
        { kind: 'color', label: 'Close line', key: 'lineColor' },
        { kind: 'color', label: 'Top fill', key: 'topFillColor', fill: true },
        { kind: 'color', label: 'Bottom fill', key: 'bottomFillColor', fill: true },
        LINE_W,
    ],
};

export function chartTypeHasStyleRows(type: ChartTypeId): boolean {
    return STYLE_ROWS[type] !== undefined;
}

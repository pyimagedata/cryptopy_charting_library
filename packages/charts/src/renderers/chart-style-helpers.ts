// DOM-free colour / geometry helpers for the time-based chart types (unit-tested in scripts/chart-style.test.ts).

/** Chart type menu groups, in menu order (a separator is drawn between groups). */
export const CHART_TYPE_GROUPS = [
    ['bars', 'candles', 'hollow-candles', 'heiken-ashi'],
    ['line', 'line-markers', 'step-line'],
    ['area', 'hlc-area', 'baseline'],
    ['columns', 'high-low'],
    ['renko', 'line-break'],
] as const;

export type ChartTypeId = typeof CHART_TYPE_GROUPS[number][number];

/** Chart types whose bars are derived from the source bars (display bars do not map 1:1: DerivedBarSeries) */
export type DerivedTypeId = 'renko' | 'line-break';

export function isDerivedTypeId(v: string): v is DerivedTypeId {
    return v === 'renko' || v === 'line-break';
}

/** Chart types drawn by the style-aware series (the others have their own series classes). */
export type ChartStyleId = Exclude<ChartTypeId, 'candles' | 'line' | 'area' | 'heiken-ashi' | DerivedTypeId>;

export const CHART_STYLE_IDS: readonly ChartStyleId[] = [
    'bars', 'hollow-candles', 'columns', 'high-low', 'baseline', 'step-line', 'line-markers', 'hlc-area',
];

export function isChartStyleId(v: string): v is ChartStyleId {
    return (CHART_STYLE_IDS as readonly string[]).includes(v);
}

/** Flat list of every chart type id, in menu order. */
export function allChartTypeIds(): ChartTypeId[] {
    const out: ChartTypeId[] = [];
    for (const g of CHART_TYPE_GROUPS) for (const id of g) out.push(id);
    return out;
}

/** Which values feed the price autoscale: the whole high-low range or the close only. */
export type AutoscaleMode = 'ohlc' | 'close';

/** Autoscale source per chart type: line-like types follow the close, the others the whole high-low range. */
export function autoscaleModeFor(type: ChartTypeId): AutoscaleMode {
    switch (type) {
        case 'line':
        case 'area':
        case 'line-markers':
        case 'step-line':
        case 'baseline':
        case 'columns':
            return 'close';
        default:
            return 'ohlc';
    }
}

export interface UpDown { up: string; down: string }

/** Colour by close vs previous close (equal = up). The first bar has no previous close and compares with its open. */
export function colorByPrevClose(close: number, prevClose: number | null, open: number, c: UpDown): string {
    const ref = prevClose ?? open;
    return close >= ref ? c.up : c.down;
}

/** Colour by close vs open (equal = up). */
export function colorByOpenClose(open: number, close: number, c: UpDown): string {
    return close >= open ? c.up : c.down;
}

/** Hollow candle: hollow when close > open, filled when close < open (doji = filled); colour by close vs previous close. */
export function hollowCandleStyle(
    open: number, close: number, prevClose: number | null, c: UpDown,
): { color: string; hollow: boolean } {
    return { color: colorByPrevClose(close, prevClose, open, c), hollow: close > open };
}

export interface Pt { x: number; y: number }

/** Step line: horizontal run at the previous y up to the next x, then the vertical move. */
export function stepPoints(pts: readonly Pt[]): Pt[] {
    const out: Pt[] = [];
    for (let i = 0; i < pts.length; i++) {
        if (i > 0) out.push({ x: pts[i].x, y: pts[i - 1].y });
        out.push({ x: pts[i].x, y: pts[i].y });
    }
    return out;
}

/** Coordinate that renders a crisp line of the given bitmap width (odd widths sit on pixel centres). */
export function snapLine(v: number, lineWidthBitmap: number): number {
    const off = (lineWidthBitmap % 2) / 2;
    return Math.round(v - off) + off;
}

/**
 * Baseline base level as a price: `pct` percent of the price scale's visible range (0 = bottom, 100 = top), so it
 * stays put while panning and only follows the axis range.
 */
export function baseLevelPrice(min: number, max: number, pct: number): number {
    const p = Math.min(100, Math.max(0, pct)) / 100;
    return min + (max - min) * p;
}

export interface BaselineSegment { side: 'top' | 'bottom'; pts: Pt[] }

/**
 * Split a polyline at the base level. 'top' = above the base (smaller y). Crossings are interpolated and shared by
 * both neighbouring segments so the pieces join exactly. Points on the base belong to the side of their neighbour.
 */
export function splitAtBase(pts: readonly Pt[], baseY: number): BaselineSegment[] {
    const out: BaselineSegment[] = [];
    if (pts.length === 0) return out;
    const sideOf = (y: number): 'top' | 'bottom' => (y <= baseY ? 'top' : 'bottom');
    let cur: BaselineSegment = { side: sideOf(pts[0].y), pts: [pts[0]] };
    for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1];
        const b = pts[i];
        const sa = a.y === baseY ? cur.side : sideOf(a.y);
        const sb = b.y === baseY ? sa : sideOf(b.y);
        if (sa !== sb) {
            const t = (baseY - a.y) / (b.y - a.y);
            const cross = { x: a.x + (b.x - a.x) * t, y: baseY };
            cur.pts.push(cross);
            out.push(cur);
            cur = { side: sb, pts: [cross, b] };
        } else {
            cur.side = sa;
            cur.pts.push(b);
        }
    }
    out.push(cur);
    return out;
}

/** Marker radius in media px for line-with-markers; 0 = markers hidden because the bars are tightly packed. */
export function markerRadius(barSpacing: number): number {
    if (barSpacing < 7) return 0;
    return Math.min(4, Math.max(2, barSpacing * 0.16));
}

/** Bar / candle body width in bitmap px (same rule as the candlestick renderer). */
export function bodyWidth(barSpacing: number, hpr: number): number {
    return Math.max(1, Math.floor(barSpacing * 0.8 * hpr));
}

/** OHLC bar tick length in bitmap px (0 when bars are too tight for ticks). */
export function tickLength(barSpacing: number, hpr: number): number {
    const len = Math.floor(barSpacing * 0.4 * hpr);
    return barSpacing < 3 ? 0 : Math.max(1, len);
}

/** Renderers that honour the Evo Script barcolor() override (bar index -> colour, null = series colours). */
export interface BarColorTarget {
    barColor: ((index: number) => string | null) | null;
}

export function isBarColorTarget(r: unknown): r is BarColorTarget {
    return typeof r === 'object' && r !== null && 'barColor' in r;
}

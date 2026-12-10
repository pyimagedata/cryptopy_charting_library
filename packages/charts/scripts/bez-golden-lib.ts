// Shared by bez-golden-gen.ts (runs the original Evo Script through the engine) and bias-entry-zones.test.ts (runs the native indicator):
// deterministic synthetic OHLC series, the case list and the summary shape both sides are reduced to before comparing.
import { createHash } from 'node:crypto';
import type { EvoOutput } from '../src/indicators/evo-script-core';
import type { BezParams } from '../src/indicators/bias-entry-zones-math';

export interface SynBar { time: number; open: number; high: number; low: number; close: number; volume: number }

/** Regime-switching random walk (trend up / down / range segments, changing volatility); the same numbers on every machine */
export function makeSeries(seed: number, n: number, base: number, volPct: number, decimals: number): SynBar[] {
    let s = seed >>> 0;
    const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
    const gauss = () => (rnd() + rnd() + rnd() - 1.5) * 2; // ~N(0,1)-ish, bounded
    const q = (v: number) => Number(v.toFixed(decimals));
    const bars: SynBar[] = [];
    let p = base, left = 0, drift = 0, vol = volPct;
    for (let i = 0; i < n; i++) {
        if (left <= 0) {
            left = 120 + Math.floor(rnd() * 380);
            const k = Math.floor(rnd() * 4);
            drift = k === 0 ? 0.22 : k === 1 ? -0.22 : 0; // two in four segments range
            vol = volPct * (0.6 + rnd() * 1.4);
        }
        left--;
        const o = p;
        const c = o * (1 + (drift * vol + gauss() * vol) / 100);
        const wick = vol / 100 * o * (0.2 + rnd() * 0.9);
        const hi = Math.max(o, c) + wick * rnd();
        const lo = Math.min(o, c) - wick * rnd();
        const b = { time: 1_700_000_000 + i * 900, open: q(o), high: q(hi), low: q(lo), close: q(c), volume: 100 + i % 17 };
        b.high = Math.max(b.high, b.open, b.close);
        b.low = Math.min(b.low, b.open, b.close);
        bars.push(b);
        p = b.close;
    }
    return bars;
}

export interface BezCase {
    name: string;
    ticker: string;
    mintick: number;
    bars: SynBar[];
    params: Partial<BezParams>;
    /** max_*_count of the script and the native object cap (default 500) */
    cap?: number;
}

export const CASES: BezCase[] = [
    { name: 'gold-default', ticker: 'XAUUSD', mintick: 0.01, bars: makeSeries(11, 6000, 2000, 0.09, 2), params: {} },
    { name: 'btc-default (non-gold, percent text)', ticker: 'BTCUSDT', mintick: 0.01, bars: makeSeries(23, 6000, 30000, 0.16, 2), params: {} },
    { name: 'gold-custom-params', ticker: 'XAUUSD', mintick: 0.01, bars: makeSeries(37, 5000, 1900, 0.11, 2),
        params: { fibA: 0.4, fibB: 0.7, minDepth: 0.15, maxPend: 10, maxTrack: 50, strongUp: 65, strongDn: 35, pivLen: 3, rsiLen: 10, minShow: 5, c1Len: 20, c2Len: 40, c3Len: 80, emaLen: 5, wmaLen: 20, pipSize: 0.05 } },
    { name: 'eth-toggles-off', ticker: 'ETHUSDT', mintick: 0.01, bars: makeSeries(41, 4000, 2000, 0.14, 2),
        params: { showMax: false, showCloud: false, colorBars: false, showPanel: false } },
    { name: 'eurusd-5-decimals (percent, mintick 0.00001)', ticker: 'EURUSD', mintick: 0.00001, bars: makeSeries(53, 5000, 1.1, 0.05, 5), params: { minShow: 0.01 } },
    { name: 'gold-object-cap-10', ticker: 'XAUUSD', mintick: 0.01, bars: makeSeries(11, 6000, 2000, 0.09, 2), params: {}, cap: 10 },
    { name: 'gold-short-series', ticker: 'XAUUSD', mintick: 0.01, bars: makeSeries(7, 150, 2000, 0.09, 2), params: {} },
    { name: 'gold-in-pair-name (GOLD ticker)', ticker: 'GOLDUSDT', mintick: 0.01, bars: makeSeries(61, 4000, 2300, 0.1, 2), params: { fibA: 0.382, fibB: 0.618, minDepth: 0.1 } },
];

// Prefixes of the first two series: the info panel and the live objects at every end state (zone 0..6, win / loss / reverse-bias loss / cancel)
const _gold = CASES[0], _btc = CASES[1];
for (const n of [300, 366, 377, 410, 795, 817, 1323, 2621, 2632, 2830, 2852, 2940, 2951, 2962, 2995, 3006]) {
    CASES.push({ name: `gold-prefix-${n}`, ticker: _gold.ticker, mintick: _gold.mintick, bars: _gold.bars.slice(0, n), params: {} });
}
for (const n of [344, 355, 2489]) {
    CASES.push({ name: `btc-prefix-${n}`, ticker: _btc.ticker, mintick: _btc.mintick, bars: _btc.bars.slice(0, n), params: {} });
}

/** Hash of a float series (bit patterns; every non-finite value counts as NaN) */
export function hashSeries(a: ArrayLike<number>): string {
    const buf = Buffer.alloc(a.length * 8);
    for (let i = 0; i < a.length; i++) buf.writeDoubleLE(Number.isFinite(a[i]) ? a[i] : NaN, i * 8);
    return createHash('sha256').update(buf).digest('hex').slice(0, 24);
}

/** [startIndex, colour] change points of a per-bar colour series over the bars where `on(i)` holds */
export function colorRuns(n: number, colorAt: (i: number) => string | null, on: (i: number) => boolean = () => true): Array<[number, string | null]> {
    const out: Array<[number, string | null]> = [];
    let prev: string | null | undefined;
    for (let i = 0; i < n; i++) {
        if (!on(i)) continue;
        const c = colorAt(i);
        if (c !== prev) { out.push([i, c]); prev = c; }
    }
    return out;
}

export interface BezSummary {
    n: number;
    boxes: unknown[];
    labels: unknown[];
    lines: unknown[];
    tables: unknown[];
    /** per cloud plot (edge, e1, e2, e3, hi, lo): hash of the values and the number of finite bars */
    plots: Array<{ hash: string; finite: number }>;
    plotTitle: string;
    edgeColors: Array<[number, string | null]>;
    barColors: Array<[number, string | null]> | null;
}

const clean = (o: unknown) => JSON.parse(JSON.stringify(o));

/** Reduce a normalised Evo output (engine side) or the native pieces to the comparable shape */
export function summarize(
    n: number, out: Pick<EvoOutput, 'boxes' | 'labels' | 'lines' | 'tables'>,
    plots: ArrayLike<number>[], plotTitle: string, edgeColorAt: (i: number) => string | null,
    barColorAt: ((i: number) => string | null) | null,
): BezSummary {
    const edge = plots[0];
    const bc = barColorAt ? colorRuns(n, barColorAt) : null;
    return {
        n,
        boxes: clean(out.boxes), labels: clean(out.labels), lines: clean(out.lines),
        tables: clean(out.tables.filter((t) => t.cells.length > 0)),
        plots: plots.map((p) => ({ hash: hashSeries(p), finite: Array.from(p as ArrayLike<number>).filter(Number.isFinite).length })),
        plotTitle,
        edgeColors: colorRuns(n, edgeColorAt, (i) => Number.isFinite(edge[i])),
        barColors: bc && bc.some(([, c]) => c !== null) ? bc : null,
    };
}

// Varied deterministic inputs for the Renko regression fixture (derived-renko-legacy.json).
// The JSON holds the output of the ORIGINAL (pre-variants) engine for these cases; the engine must keep reproducing it byte for byte.
import type { BarData } from '../../src/model/data';
import type { RenkoSettings } from '../../src/series/derived/renko';

const T0 = 1_700_000_000;
function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
/** Random walk with volatility regimes, gaps, and a few flat / zero-volume bars. */
export function legacyBars(n: number, seed: number, start: number, step: number): BarData[] {
    const r = rng(seed);
    const out: BarData[] = [];
    let p = start;
    for (let i = 0; i < n; i++) {
        const amp = step * (0.4 + 2.2 * Math.abs(Math.sin(i / 37)));
        if (i % 53 === 52) p += (r() - 0.5) * amp * 9; // gap
        const o = p;
        const c = i % 41 === 40 ? o : o + (r() - 0.5) * 2 * amp;
        const h = Math.max(o, c) + r() * amp * 0.6;
        const l = Math.min(o, c) - r() * amp * 0.6;
        out.push({ time: T0 + 60 * i, open: o, high: h, low: l, close: c, volume: i % 29 === 28 ? 0 : 1 + Math.floor(r() * 100) });
        p = c;
    }
    return out;
}

export interface LegacyCase { name: string; bars: BarData[]; settings: RenkoSettings; opts: { formingLast?: boolean; maxBricks?: number; atrEndIdx?: number } }

export function legacyCases(): LegacyCase[] {
    const a = legacyBars(500, 11, 1000, 3);
    const b = legacyBars(400, 22, 0.8, 0.01);
    const c = legacyBars(300, 33, 45000, 120);
    const d = legacyBars(350, 44, 50, 0.4);
    const t = (boxSize: number, extra: Partial<RenkoSettings> = {}): RenkoSettings => ({ boxMethod: 'traditional', boxSize, source: 'close', ...extra });
    return [
        { name: 'trad close', bars: a, settings: t(2.5), opts: {} },
        { name: 'trad close rev1', bars: a, settings: t(2.5, { reversal: 1 }), opts: {} },
        { name: 'trad close rev3 wicks', bars: a, settings: t(3, { reversal: 3, wicks: true }), opts: {} },
        { name: 'trad hl rev2 wicks', bars: a, settings: t(4, { source: 'hl', wicks: true }), opts: {} },
        { name: 'trad hl rev4', bars: c, settings: t(150, { source: 'hl', reversal: 4 }), opts: {} },
        { name: 'trad small price fractional box', bars: b, settings: t(0.0125, { source: 'hl', wicks: true }), opts: {} },
        { name: 'trad forming last', bars: d, settings: t(0.7, { wicks: true }), opts: { formingLast: true } },
        { name: 'trad cap', bars: a, settings: t(0.9), opts: { maxBricks: 120 } },
        { name: 'atr14 close', bars: a, settings: { boxMethod: 'atr', atrLength: 14, source: 'close', reversal: 2 }, opts: {} },
        { name: 'atr5 hl wicks', bars: d, settings: { boxMethod: 'atr', atrLength: 5, source: 'hl', reversal: 2, wicks: true }, opts: {} },
        { name: 'atr14 endIdx', bars: c, settings: { boxMethod: 'atr', atrLength: 14, source: 'hl', reversal: 3 }, opts: { atrEndIdx: 120 } },
        { name: 'atr partial endIdx', bars: a, settings: { boxMethod: 'atr', atrLength: 30, source: 'close' }, opts: { atrEndIdx: 8 } },
        { name: 'percent close', bars: c, settings: { boxMethod: 'percentage', percent: 0.3, source: 'close', reversal: 2 }, opts: {} },
        { name: 'percent hl endIdx wicks', bars: a, settings: { boxMethod: 'percentage', percent: 0.25, source: 'hl', wicks: true }, opts: { atrEndIdx: 200 } },
    ];
}

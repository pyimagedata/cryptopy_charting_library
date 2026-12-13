import type { BarData } from '../../model/data';
import { toEpochMs } from '../../helpers/time';
import { frozenAtr } from './atr';
import { DEFAULT_MAX_BRICKS, MAX_BRICKS_PER_SRC, capNewestBricks, type DerivedBar, type DerivedOpts, type DerivedResult } from './types';

export interface RenkoSettings {
    boxMethod: 'traditional' | 'atr' | 'percentage';
    /** Box size in price (traditional). */
    boxSize?: number;
    /** ATR length (default 14). */
    atrLength?: number;
    /** Percentage method: box = percent% of the LAST close of the input (or of bars[atrEndIdx]), computed once. */
    percent?: number;
    source: 'close' | 'hl';
    /** Reversal in boxes (default 2). */
    reversal?: number;
    wicks?: boolean;
}

const EPS = 1e-9;

export function resolveRenkoBox(bars: ReadonlyArray<BarData>, s: RenkoSettings, opts: DerivedOpts): number {
    let box = NaN;
    if (s.boxMethod === 'traditional') box = s.boxSize ?? NaN;
    else if (s.boxMethod === 'atr') box = frozenAtr(bars, s.atrLength ?? 14, opts.atrEndIdx, opts.atrEndIdx !== undefined);
    else if (s.boxMethod === 'percentage') {
        // replay start (atrEndIdx): the close of that bar, nothing after it
        const i = opts.atrEndIdx === undefined ? bars.length - 1 : Math.min(bars.length - 1, Math.floor(opts.atrEndIdx));
        if (i >= 0 && s.percent !== undefined) box = bars[i].close * s.percent / 100;
    }
    return Number.isFinite(box) && box > 0 ? box : NaN;
}

/**
 * Renko bricks on an absolute grid (levels are integer multiples of the box size, anchored at 0).
 *
 * Work in grid units q = price / box. State: direction and `c`, the integer level of the last brick's
 * leading edge (top of an up brick, bottom of a down brick). With reversal N (boxes, >= 1):
 *   - up trend:   continue  when q >= c + 1          -> brick open c,       close c + 1
 *                 reverse   when q <= c - N          -> brick open c-(N-1), close c - N  (down)
 *   - down trend: continue  when q <= c - 1          -> brick open c,       close c - 1
 *                 reverse   when q >= c + N          -> brick open c+(N-1), close c + N  (up)
 * i.e. a reversal needs price to move N boxes against the brick from its far end (top of an up brick,
 * bottom of a down brick); the reversal brick opens N-1 boxes from that end (N=2: at the previous
 * brick's open edge; N=1: the opposite brick over the same cell). Several bricks may form per price.
 * Initial state: c = floor(q of the first price), no direction; up when q >= c + 1 (open c), down when
 * q <= c - 1 (open c). Comparisons use a 1e-9 grid-unit tolerance.
 *
 * Source 'close' processes closes; 'hl' processes the low then high when close >= open, else the high
 * then low. Wicks: brick.wickLow (up) / wickHigh (down) = extreme price against the brick direction
 * since the previous brick was emitted (clamped to the body); high/low include the wick.
 * Time: srcTime + k ms for the k-th brick of a source bar. Volume: the first brick of a bar gets that bar's volume plus the carried volume of earlier bars that produced no brick.
 */
export function deriveRenko(bars: ReadonlyArray<BarData>, settings: RenkoSettings, opts: DerivedOpts = {}): DerivedResult {
    const n = bars.length;
    const first = new Int32Array(n).fill(-1);
    const bricks: DerivedBar[] = [];
    const box = resolveRenkoBox(bars, settings, opts);
    if (!(box > 0)) return { bricks, firstBrickOfSrc: first, boxSize: NaN, error: 'invalid-box-size' };
    const N = Math.max(1, Math.floor(settings.reversal ?? 2));
    const maxBricks = opts.maxBricks ?? DEFAULT_MAX_BRICKS;
    const hl = settings.source === 'hl';
    const wicks = !!settings.wicks;

    let dir = 0;
    let c = 0;
    let started = false;
    let runMin = 0;
    let runMax = 0;
    let carry = 0;

    for (let i = 0; i < n; i++) {
        const bar = bars[i];
        carry += bar.volume ?? 0;
        const srcTime = toEpochMs(bar.time);
        const provisional = !!opts.formingLast && i === n - 1;
        let k = 0;
        const np = hl ? 2 : 1;
        for (let pi = 0; pi < np; pi++) {
            let price: number;
            if (!hl) price = bar.close;
            else if (bar.close >= bar.open) price = pi === 0 ? bar.low : bar.high;
            else price = pi === 0 ? bar.high : bar.low;
            const q = price / box;
            if (!started) {
                started = true;
                c = Math.floor(q + EPS);
                runMin = runMax = price;
            }
            if (price < runMin) runMin = price;
            if (price > runMax) runMax = price;
            for (;;) {
                let open: number;
                let close: number;
                let nd: 1 | -1;
                if (dir >= 0 && q >= c + 1 - EPS) { open = c; close = c + 1; nd = 1; }
                else if (dir === 1 && q <= c - N + EPS) { open = c - (N - 1); close = c - N; nd = -1; }
                else if (dir <= 0 && q <= c - 1 + EPS) { open = c; close = c - 1; nd = -1; }
                else if (dir === -1 && q >= c + N - EPS) { open = c + (N - 1); close = c + N; nd = 1; }
                else break;
                const o = open * box;
                const cl = close * box;
                const b: DerivedBar = {
                    time: srcTime + k,
                    open: o,
                    high: o > cl ? o : cl,
                    low: o > cl ? cl : o,
                    close: cl,
                    volume: k === 0 ? carry : 0,
                    srcIndex: i,
                    srcTime,
                    dir: nd,
                };
                if (provisional) b.provisional = true;
                if (wicks) {
                    if (nd === 1) { const w = runMin < o ? runMin : o; b.wickLow = w; b.low = w; }
                    else { const w = runMax > o ? runMax : o; b.wickHigh = w; b.high = w; }
                }
                if (k === 0) { first[i] = bricks.length; carry = 0; }
                bricks.push(b);
                dir = nd;
                c = close;
                k++;
                runMin = runMax = price;
                if (k > MAX_BRICKS_PER_SRC) return { bricks: [], firstBrickOfSrc: new Int32Array(n).fill(-1), boxSize: box, error: 'box-too-small' };
            }
        }
    }
    const res: DerivedResult = { bricks, firstBrickOfSrc: first, boxSize: box };
    // over the cap: keep the newest bricks
    if (capNewestBricks(bricks, first, maxBricks)) res.truncated = true;
    return res;
}

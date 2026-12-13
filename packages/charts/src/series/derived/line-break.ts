import type { BarData } from '../../model/data';
import { toEpochMs } from '../../helpers/time';
import { DEFAULT_MAX_BRICKS, capNewestBricks, type DerivedBar, type DerivedOpts, type DerivedResult } from './types';

export interface LineBreakSettings {
    /** Number of lines for the reversal rule (default 3). */
    lines?: number;
}

/**
 * Classic N-line break on closes. The first close is only the reference. With the last line L:
 *   - white (up) line when close > L.high (L.high = max(open, close) of the last line);
 *     black (down) line when close < L.low;
 *   - a reversal against the last line's direction needs close to break the extreme of the last N
 *     lines: close < min(low of last N lines) turns white->black, close > max(high of last N lines)
 *     turns black->white.
 * New line: open = previous line's close (the reference close for the first), close = the new close.
 * At most one line per source bar (k = 0), time = srcTime + k, provisional as in Renko. Volume: the line gets its bar's volume plus the carried volume of earlier bars that produced no line.
 */
export function deriveLineBreak(bars: ReadonlyArray<BarData>, settings: LineBreakSettings = {}, opts: DerivedOpts = {}): DerivedResult {
    const n = bars.length;
    const first = new Int32Array(n).fill(-1);
    const bricks: DerivedBar[] = [];
    const N = Math.max(1, Math.floor(settings.lines ?? 3));
    const maxBricks = opts.maxBricks ?? DEFAULT_MAX_BRICKS;
    if (n === 0) return { bricks, firstBrickOfSrc: first, boxSize: 0 };
    let ref = bars[0].close;
    let carry = bars[0].volume ?? 0;

    for (let i = 1; i < n; i++) {
        const bar = bars[i];
        const close = bar.close;
        carry += bar.volume ?? 0;
        let nd: 0 | 1 | -1 = 0;
        const cnt = bricks.length;
        if (cnt === 0) {
            if (close > ref) nd = 1; else if (close < ref) nd = -1;
        } else {
            const L = bricks[cnt - 1];
            const lo = Math.min(L.open, L.close);
            const hi = Math.max(L.open, L.close);
            if (L.dir === 1) {
                if (close > hi) nd = 1;
                else {
                    let m = lo;
                    for (let j = cnt - 2; j >= 0 && j > cnt - 1 - N; j--) { const v = Math.min(bricks[j].open, bricks[j].close); if (v < m) m = v; }
                    if (close < m) nd = -1;
                }
            } else {
                if (close < lo) nd = -1;
                else {
                    let m = hi;
                    for (let j = cnt - 2; j >= 0 && j > cnt - 1 - N; j--) { const v = Math.max(bricks[j].open, bricks[j].close); if (v > m) m = v; }
                    if (close > m) nd = 1;
                }
            }
        }
        if (nd === 0) continue;
        const open = cnt === 0 ? ref : bricks[cnt - 1].close;
        const srcTime = toEpochMs(bar.time);
        const b: DerivedBar = {
            time: srcTime,
            open,
            high: open > close ? open : close,
            low: open > close ? close : open,
            close,
            volume: carry,
            srcIndex: i,
            srcTime,
            dir: nd,
        };
        if (opts.formingLast && i === n - 1) b.provisional = true;
        first[i] = cnt;
        carry = 0;
        bricks.push(b);
    }
    const res: DerivedResult = { bricks, firstBrickOfSrc: first, boxSize: 0 };
    if (capNewestBricks(bricks, first, maxBricks)) res.truncated = true;
    return res;
}

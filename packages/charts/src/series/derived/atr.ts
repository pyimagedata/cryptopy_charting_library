import type { BarData } from '../../model/data';

/**
 * Wilder ATR. TR of bar 0 is high-low; ATR is seeded at index length-1 with the simple mean of the
 * first `length` TRs, then ATR[i] = (ATR[i-1]*(length-1) + TR[i]) / length. Earlier values are NaN.
 */
export function wilderAtr(bars: ReadonlyArray<BarData>, length: number, endIdx?: number): Float64Array {
    const n = bars.length;
    const out = new Float64Array(n).fill(NaN);
    const last = Math.min(n - 1, endIdx === undefined ? n - 1 : Math.floor(endIdx));
    const len = Math.max(1, Math.floor(length));
    let sum = 0;
    let atr = NaN;
    for (let i = 0; i <= last; i++) {
        const b = bars[i];
        let tr = b.high - b.low;
        if (i > 0) {
            const pc = bars[i - 1].close;
            const a = Math.abs(b.high - pc);
            const c = Math.abs(b.low - pc);
            if (a > tr) tr = a;
            if (c > tr) tr = c;
        }
        if (i < len) {
            sum += tr;
            if (i === len - 1) { atr = sum / len; out[i] = atr; }
        } else {
            atr = (atr * (len - 1) + tr) / len;
            out[i] = atr;
        }
    }
    return out;
}

/** The "frozen" box size: the last ATR value computed over bars[0..endIdx] only. NaN if not enough bars (unless `partial`: then the mean TR of the available bars, min 2). */
export function frozenAtr(bars: ReadonlyArray<BarData>, length: number, endIdx?: number, partial = false): number {
    const n = bars.length;
    if (n === 0) return NaN;
    const last = Math.min(n - 1, endIdx === undefined ? n - 1 : Math.floor(endIdx));
    if (last < 0) return NaN;
    const v = wilderAtr(bars, length, last)[last];
    // partial window (replay started within the first `length` bars): plain mean TR of bars[0..last], at least 2 bars
    if (partial && !Number.isFinite(v) && last >= 1) return wilderAtr(bars, last + 1, last)[last];
    return v;
}

/**
 * Causal ATR for rolling Renko boxes: out[i] depends on bars[0..i] only. Equal to wilderAtr from index length-1 on;
 * before that the plain mean TR of bars[0..i] (so every bar has a value).
 */
export function rollingAtr(bars: ReadonlyArray<BarData>, length: number): Float64Array {
    const n = bars.length;
    const out = new Float64Array(n).fill(NaN);
    const len = Math.max(1, Math.floor(length));
    let sum = 0;
    let atr = NaN;
    for (let i = 0; i < n; i++) {
        const b = bars[i];
        let tr = b.high - b.low;
        if (i > 0) {
            const pc = bars[i - 1].close;
            const a = Math.abs(b.high - pc);
            const c = Math.abs(b.low - pc);
            if (a > tr) tr = a;
            if (c > tr) tr = c;
        }
        if (i < len) {
            sum += tr;
            atr = sum / (i + 1);
        } else {
            atr = (atr * (len - 1) + tr) / len;
        }
        out[i] = atr;
    }
    return out;
}

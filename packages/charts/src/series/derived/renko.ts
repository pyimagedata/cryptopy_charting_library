import type { BarData } from '../../model/data';
import { toEpochMs } from '../../helpers/time';
import { frozenAtr, rollingAtr } from './atr';
import { DEFAULT_MAX_BRICKS, MAX_BRICKS_PER_SRC, capNewestBricks, type DerivedBar, type DerivedOpts, type DerivedResult } from './types';

export type RenkoStyle = 'classic' | 'median' | 'geometric' | 'turbo' | 'custom' | 'unirenko';
export type RenkoWickMode = 'off' | 'full' | 'counter';

export interface RenkoSettings {
    boxMethod: 'traditional' | 'atr' | 'percentage' | 'log';
    /** Box size in price (traditional). */
    boxSize?: number;
    /** ATR length (default 14). */
    atrLength?: number;
    /** Percentage method: box = percent% of the LAST close of the input (or of bars[atrEndIdx]), computed once. Log method: the step in percent (ln space). */
    percent?: number;
    source: 'close' | 'hl';
    /** Reversal in boxes (default 2). */
    reversal?: number;
    /** Legacy wick switch; same as wickMode 'full' / 'off' (wickMode wins when both are present). */
    wicks?: boolean;
    /** Brick style (default 'classic'). */
    style?: RenkoStyle;
    /** Custom style: trend brick open inset, percent of the box (0..99). */
    trendOffset?: number;
    /** Custom style: reversal offset, percent of the box (0..100). */
    reversalOffset?: number;
    /** UniRenko: price distance (ticks) from the prior close that forms a trend brick. */
    uniTrendTicks?: number;
    /** UniRenko: price distance (ticks) from the prior close, against the trend, that forms a reversal brick. */
    uniReversalTicks?: number;
    /** UniRenko: how many ticks inside the prior brick a trend brick opens (0 = at the prior close). */
    uniOpenTicks?: number;
    /** ATR box timing: 'last' = one frozen value (default), 'rolling' = each brick uses the ATR known at its source bar. */
    atrTiming?: 'last' | 'rolling';
    /** Box rounding for ATR / percentage boxes: 'tick' = multiple of the price tick, 'nice' = 1-2-2.5-5 ladder then tick. Unset = none (legacy). */
    rounding?: 'tick' | 'nice';
    /** Grid anchor: 'aligned' = absolute grid (multiples of the box, default), 'first' = grid starts at the first price. */
    anchor?: 'aligned' | 'first';
    wickMode?: RenkoWickMode;
    /** 'renko' = nothing extra (default), 'real' = DerivedBar.realOpen is the first source price of the brick. */
    openMode?: 'renko' | 'real';
    /** Source 'hl' order within a bar: 'candle' = low first on an up bar, high first on a down bar (legacy, default); 'trend' = after an up brick highs first, after a down brick lows first. */
    hlOrder?: 'candle' | 'trend';
}

const EPS = 1e-9;

/** Style presets as fractions of the box: t = trend open inset, v = reversal offset. */
export const RENKO_STYLE_PRESETS: Record<'classic' | 'median' | 'geometric' | 'turbo', { t: number; v: number }> = {
    classic: { t: 0, v: 0 },
    median: { t: 0.5, v: 0.5 },
    geometric: { t: 0.125, v: 0.125 },
    turbo: { t: 0.12, v: 1 },
};

export function effectiveWickMode(s: RenkoSettings): RenkoWickMode {
    if (s.wickMode === 'off' || s.wickMode === 'full' || s.wickMode === 'counter') return s.wickMode;
    return s.wicks ? 'full' : 'off';
}

/** Round to a multiple of the tick (at least one tick), trimming float noise. */
export function roundToTick(x: number, tick: number): number {
    if (!(tick > 0) || !(x > 0)) return x;
    const k = Math.max(1, Math.round(x / tick));
    return Number((k * tick).toPrecision(12));
}

const NICE_LADDER = [1, 2, 2.5, 5, 10];
/** Nearest value (in ratio) of the 1-2-2.5-5 ladder x 10^n. */
export function niceStep(x: number): number {
    if (!(x > 0) || !Number.isFinite(x)) return NaN;
    const e = Math.floor(Math.log10(x));
    const m = x / Math.pow(10, e);
    let best = NICE_LADDER[0];
    for (const l of NICE_LADDER) if (Math.abs(Math.log(m / l)) < Math.abs(Math.log(m / best))) best = l;
    return Number((best * Math.pow(10, e)).toPrecision(12));
}

/** Auto "nice" Traditional box: about price / 200 on the 1-2-2.5-5 ladder, then tick-rounded. */
export function autoRenkoBox(price: number, tick?: number): number {
    const b = niceStep(price / 200);
    if (!(b > 0)) return NaN;
    return tick !== undefined && tick > 0 ? roundToTick(b, tick) : b;
}

function applyRounding(box: number, s: RenkoSettings, tick: number | undefined): number {
    if (!s.rounding || !(box > 0)) return box;
    let b = box;
    if (s.rounding === 'nice') b = niceStep(b);
    if (tick !== undefined && tick > 0) b = roundToTick(b, tick);
    return b;
}

export function resolveRenkoBox(bars: ReadonlyArray<BarData>, s: RenkoSettings, opts: DerivedOpts): number {
    let box = NaN;
    if (s.boxMethod === 'traditional') return Number.isFinite(s.boxSize ?? NaN) && (s.boxSize as number) > 0 ? s.boxSize as number : NaN;
    if (s.boxMethod === 'log') return s.percent !== undefined && s.percent > 0 && Number.isFinite(s.percent) ? s.percent : NaN;
    if (s.boxMethod === 'atr') {
        if (s.atrTiming === 'rolling') {
            const i = bars.length - 1;
            box = i >= 0 ? rollingAtr(bars, s.atrLength ?? 14)[i] : NaN;
        } else box = frozenAtr(bars, s.atrLength ?? 14, opts.atrEndIdx, opts.atrEndIdx !== undefined);
    } else if (s.boxMethod === 'percentage') {
        // replay start (atrEndIdx): the close of that bar, nothing after it
        const i = opts.atrEndIdx === undefined ? bars.length - 1 : Math.min(bars.length - 1, Math.floor(opts.atrEndIdx));
        if (i >= 0 && s.percent !== undefined) box = bars[i].close * s.percent / 100;
    }
    box = applyRounding(box, s, opts.tick);
    return Number.isFinite(box) && box > 0 ? box : NaN;
}

/**
 * Renko bricks, one generalised engine. Work in grid units q = (price - anchor) / box (log method: q = ln(price / anchor) / ln(1 + p)).
 * State: direction `dir` and `c`, the grid level of the last brick's CLOSE (top of an up brick, bottom of a down brick).
 * Two parameters describe every style (both in boxes):
 *   t  = trend inset:  how far inside the prior brick a trend brick opens
 *   dr = reversal distance: how far beyond the prior close (against the trend) the reversal brick closes
 * With d = +1 (prior brick up) or -1 (down), a brick is emitted when q reaches its close:
 *   - trend brick:    open = c - d*t,        close = open + d              (reached when q passes c + d*(1 - t))
 *   - reversal brick: close = c - d*dr,      open = close + d  (= c - d*(dr - 1))
 *   - first bricks (no direction yet): grid level c = floor(q of the first price); up brick open c, close c + 1 when q >= c + 1;
 *     down brick open c, close c - 1 when q <= c - 1.
 * Tolerance 1e-9 grid units. Several bricks may form per price.
 * Presets (v = reversal offset, N = `reversal` in boxes, default 2): dr = N - v.
 *   classic t=0 v=0 (T = V = 0, N = 2: a reversal needs 2 boxes from the close, i.e. 1 box beyond the prior open),
 *   median t=0.5 v=0.5, geometric t=0.125 v=0.125, turbo t=0.12 v=1 (reversal opens at the prior close, needs one box),
 *   custom t=trendOffset/100 v=reversalOffset/100.
 * UniRenko (ignores the box method): B = (uniTrendTicks + uniOpenTicks) * tick, t = uniOpenTicks * tick / B,
 *   dr = uniReversalTicks * tick / B. So trend distance = B - T = uniTrendTicks, reversal distance = uniReversalTicks.
 * Box methods: traditional (boxSize), atr (frozen 'last' value, or 'rolling': box_i = ATR known at source bar i, in force
 *   for the bricks that bar produces; the level c is carried in price and re-expressed in units of the new box), percentage,
 *   log (fixed step in ln space: levels are anchor * (1 + p)^k).
 * Anchor 'aligned': anchor 0 (log: 1) - levels are multiples of the box; 'first': anchor = the first price.
 *
 * Source 'close' processes closes. 'hl' processes two prices per bar: hlOrder 'candle' (legacy) low then high when
 * close >= open else high then low; 'trend': highs first when the previous brick is up, lows first when down (candle rule while
 * there is no brick yet).
 * Wicks (wickMode, or legacy `wicks` = full): brick.wickLow (up) / wickHigh (down) = extreme price against the brick direction
 * since the previous brick was emitted (clamped to the body); high/low include the wick. 'counter' is the same but reversal
 * bricks get none. openMode 'real': brick.realOpen = the price at which the previous brick was emitted (first price for the first
 * brick); with wickMode 'full' the wicks then also cover the extreme in the brick direction (real high/low on both sides).
 * Time: srcTime + k ms for the k-th brick of a source bar. Volume: the first brick of a bar gets that bar's volume plus the carried volume of earlier bars that produced no brick.
 */
export function deriveRenko(bars: ReadonlyArray<BarData>, settings: RenkoSettings, opts: DerivedOpts = {}): DerivedResult {
    const n = bars.length;
    const first = new Int32Array(n).fill(-1);
    const bricks: DerivedBar[] = [];
    const fail = (error: 'invalid-box-size' | 'box-too-small', box: number): DerivedResult => ({ bricks: [], firstBrickOfSrc: new Int32Array(n).fill(-1), boxSize: box, error });
    const style = settings.style ?? 'classic';
    const log = settings.boxMethod === 'log';
    const rolling = settings.boxMethod === 'atr' && settings.atrTiming === 'rolling' && style !== 'unirenko';
    const N = Math.max(1, Math.floor(settings.reversal ?? 2));

    // style -> t (trend inset) and dr (reversal distance), in boxes; unirenko also fixes the box
    let t = 0;
    let dr = N;
    let box = NaN;
    let L = NaN; // log step (ln units)
    let rollBoxes: Float64Array | null = null;
    if (style === 'unirenko') {
        const tick = opts.tick;
        const dt = settings.uniTrendTicks;
        const dRev = settings.uniReversalTicks;
        const op = settings.uniOpenTicks ?? 0;
        if (!(tick !== undefined && tick > 0) || !(dt !== undefined && dt > 0) || !(dRev !== undefined && dRev > 0) || !(op >= 0)) {
            return { bricks, firstBrickOfSrc: first, boxSize: NaN, error: 'invalid-box-size' };
        }
        box = (dt + op) * tick;
        t = op / (dt + op);
        dr = dRev * tick / box;
    } else {
        let v = 0;
        if (style === 'median' || style === 'geometric' || style === 'turbo') { t = RENKO_STYLE_PRESETS[style].t; v = RENKO_STYLE_PRESETS[style].v; }
        else if (style === 'custom') { t = (settings.trendOffset ?? 0) / 100; v = (settings.reversalOffset ?? 0) / 100; }
        t = Math.min(0.99, Math.max(0, t));
        dr = Math.max(0.02, N - Math.max(0, v));
        if (rolling) {
            const atr = rollingAtr(bars, settings.atrLength ?? 14);
            rollBoxes = new Float64Array(n);
            let lastBox = NaN;
            for (let i = 0; i < n; i++) {
                const b = applyRounding(atr[i], settings, opts.tick);
                rollBoxes[i] = Number.isFinite(b) && b > 0 ? b : NaN;
                if (rollBoxes[i] > 0) lastBox = rollBoxes[i];
            }
            box = lastBox;
        } else box = resolveRenkoBox(bars, settings, opts);
    }
    if (!(box > 0)) return { bricks, firstBrickOfSrc: first, boxSize: NaN, error: 'invalid-box-size' };
    if (log) L = Math.log1p(box / 100);
    if (log && !(L > 0)) return { bricks, firstBrickOfSrc: first, boxSize: NaN, error: 'invalid-box-size' };
    const maxBricks = opts.maxBricks ?? DEFAULT_MAX_BRICKS;
    const hl = settings.source === 'hl';
    const wmode = effectiveWickMode(settings);
    const real = settings.openMode === 'real';
    const trendOrder = settings.hlOrder === 'trend';
    const anchorFirst = settings.anchor === 'first';

    let curBox = rolling ? NaN : box;
    let anchor = log ? 1 : 0; // aligned: grid anchored at 0 (log: at price 1)
    const toU = (price: number): number => (log ? Math.log(price / anchor) / L : (price - anchor) / curBox);
    const fromU = (level: number): number => (log ? anchor * Math.exp(level * L) : level * curBox + anchor);

    let dir = 0;
    let c = 0;
    let cp = NaN; // price of the last brick's close (re-expressed in grid units when the rolling box changes)
    let started = false;
    let runMin = 0;
    let runMax = 0;
    let runOpen = 0;
    let carry = 0;

    for (let i = 0; i < n; i++) {
        const bar = bars[i];
        carry += bar.volume ?? 0;
        if (rollBoxes) {
            const bx = rollBoxes[i];
            if (!(bx > 0)) continue;
            if (bx !== curBox) {
                if (started) c = (cp - anchor) / bx;
                curBox = bx;
            }
        }
        const srcTime = toEpochMs(bar.time);
        const provisional = !!opts.formingLast && i === n - 1;
        let k = 0;
        const np = hl ? 2 : 1;
        const lowFirst = trendOrder && dir !== 0 ? dir === -1 : bar.close >= bar.open;
        for (let pi = 0; pi < np; pi++) {
            let price: number;
            if (!hl) price = bar.close;
            else if (lowFirst) price = pi === 0 ? bar.low : bar.high;
            else price = pi === 0 ? bar.high : bar.low;
            if (!Number.isFinite(price) || (log && !(price > 0))) continue; // invalid prices are skipped (log also needs > 0)
            if (!started) {
                started = true;
                if (anchorFirst) anchor = price;
                c = Math.floor(toU(price) + EPS);
                cp = fromU(c);
                runMin = runMax = runOpen = price;
            }
            const q = toU(price);
            if (price < runMin) runMin = price;
            if (price > runMax) runMax = price;
            for (;;) {
                let open = 0;
                let close = 0;
                let nd: 1 | -1 = 1;
                let hit = false;
                if (dir >= 0) {
                    open = dir === 0 ? c : c - t; close = open + 1;
                    if (q >= close - EPS) { nd = 1; hit = true; }
                }
                if (!hit && dir === 1) {
                    close = c - dr; open = close + 1;
                    if (q <= close + EPS) { nd = -1; hit = true; }
                }
                if (!hit && dir <= 0) {
                    open = dir === 0 ? c : c + t; close = open - 1;
                    if (q <= close + EPS) { nd = -1; hit = true; }
                }
                if (!hit && dir === -1) {
                    close = c + dr; open = close - 1;
                    if (q >= close - EPS) { nd = 1; hit = true; }
                }
                if (!hit) break;
                const o = fromU(open);
                const cl = fromU(close);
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
                if (wmode !== 'off' && (wmode === 'full' || dir === 0 || nd === dir)) {
                    if (nd === 1) { const w = runMin < o ? runMin : o; b.wickLow = w; b.low = w; }
                    else { const w = runMax > o ? runMax : o; b.wickHigh = w; b.high = w; }
                }
                if (real) {
                    b.realOpen = runOpen;
                    if (wmode === 'full') {
                        if (nd === 1) { const w = runMax > cl ? runMax : cl; b.wickHigh = w; b.high = w; }
                        else { const w = runMin < cl ? runMin : cl; b.wickLow = w; b.low = w; }
                    }
                }
                if (k === 0) { first[i] = bricks.length; carry = 0; }
                bricks.push(b);
                dir = nd;
                c = close;
                cp = cl;
                k++;
                runMin = runMax = runOpen = price;
                if (k > MAX_BRICKS_PER_SRC) return fail('box-too-small', box);
            }
        }
    }
    const res: DerivedResult = { bricks, firstBrickOfSrc: first, boxSize: box };
    // over the cap: keep the newest bricks
    if (capNewestBricks(bricks, first, maxBricks)) res.truncated = true;
    return res;
}

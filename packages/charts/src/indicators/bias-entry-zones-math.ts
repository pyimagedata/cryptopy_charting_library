/**
 * Bias Entry Zones (BEZ) - bar-by-bar state machine, port of the Evo Script / Pine source.
 *
 * Pure (no DOM): momentum (RSI / EMA / WMA), swing pivots, bias flips with a structure filter, the zone life cycle
 * (0 waiting .. 6 successful-tracking), the drawn objects (boxes / labels / lines, same caps as the script) and the
 * trend cloud series. The whole run is recomputed from the first bar, which is exactly what Pine does for the forming
 * bar (state rolled back to the previous close, bar re-run with the current values).
 *
 * The TA helpers follow the Evo engine algorithms operation for operation (SMA-seeded EMA / RMA, running-sum WMA with a
 * periodic exact recompute) so the numbers are bit-identical to the script, not just close.
 */

import type { EvoBox, EvoLabel, EvoLine } from './evo-script-core';

export interface BezParams {
    rsiLen: number;
    emaLen: number;
    wmaLen: number;
    strongUp: number;
    strongDn: number;
    pivLen: number;
    fibA: number;
    fibB: number;
    minDepth: number;
    maxPend: number;
    maxTrack: number;
    showMax: boolean;
    pipSize: number;
    minShow: number;
    showCloud: boolean;
    c1Len: number;
    c2Len: number;
    c3Len: number;
    colorBars: boolean;
    showPanel: boolean;
}

export const DEFAULT_BEZ_PARAMS: BezParams = {
    rsiLen: 14, emaLen: 9, wmaLen: 45, strongUp: 70, strongDn: 30, pivLen: 5,
    fibA: 0.50, fibB: 0.618, minDepth: 0.236, maxPend: 30, maxTrack: 200,
    showMax: true, pipSize: 0.1, minShow: 0.0,
    showCloud: true, c1Len: 50, c2Len: 100, c3Len: 200,
    colorBars: true, showPanel: true,
};

export const BEZ_BULL = '#26A69A';
export const BEZ_BEAR = '#EF5350';
export const BEZ_NEU = '#9E9E9E';

export interface BezBar { time: number; open: number; high: number; low: number; close: number }

export type BezLastRes =
    | { kind: 'none' }
    | { kind: 'win'; dir: 1 | -1 }
    | { kind: 'loss'; dir: 1 | -1; reverse: boolean }
    | { kind: 'cancel' };

/** Raw end-of-run state the info panel is built from (text is localised lazily) */
export interface BezPanelState {
    bias: number;
    zs: number;
    zNear: number;
    zFar: number;
    zMid: number;
    zOrg: number;
    wins: number;
    losses: number;
    lastRes: BezLastRes;
    /** "Max +x pip" text of the last max-profit label ('' = none yet) */
    lastMax: string;
}

export interface BezResult {
    n: number;
    gold: boolean;
    boxes: EvoBox[];
    labels: EvoLabel[];
    lines: EvoLine[];
    /** bias after each bar (barcolor source) */
    bias: Int8Array;
    /** cloud plots (already NaN when the cloud is off) */
    edge: Float64Array;
    e1: Float64Array;
    e2: Float64Array;
    e3: Float64Array;
    hi: Float64Array;
    lo: Float64Array;
    /** close above / below all three MAs, per bar */
    cUp: Uint8Array;
    cDn: Uint8Array;
    panel: BezPanelState;
}

export interface BezEnv {
    /** Ticker without the exchange prefix; "XAU" / "GOLD" inside switches the max-profit text to pips */
    ticker: string;
    /** Per-kind cap of live drawing objects (script: 500) */
    maxObjects?: number;
}

// ---------------------------------------------------------------------------
// colours / numbers (same canonical spelling as the Evo engine: upper-case hex, alpha dropped when opaque)
// ---------------------------------------------------------------------------

const hex2 = (x: number): string => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0').toUpperCase();

/** color.new(base, transparency) */
export function bezColor(base: string, transp: number): string {
    const t = Math.max(0, Math.min(100, transp));
    const a = hex2((255 * (100 - t)) / 100);
    return a === 'FF' ? base : base + a;
}

const bad = (x: number): boolean => !(x - x === 0);
const isNa = (x: number): boolean => x !== x;

function digitsOf(abs: number): { d: string; at: number } {
    if (abs === 0) return { d: '0', at: 1 };
    const [m, e] = abs.toExponential().split('e');
    return { d: m.replace('.', ''), at: Number(e) + 1 };
}

function roundDigits(x: { d: string; at: number }, frac: number): { d: string; at: number } {
    const { d } = x;
    let { at } = x;
    const cut = at + frac;
    if (cut >= d.length) return { d, at };
    if (cut < 0) return { d: '0', at: 1 };
    const kept = d.slice(0, cut), next = d[cut], rest = d.slice(cut + 1);
    const lastOdd = cut > 0 && (kept.charCodeAt(cut - 1) - 48) % 2 === 1;
    const up = next > '5' || (next === '5' && (/[1-9]/.test(rest) || lastOdd));
    if (!up) return { d: kept === '' ? '0' : kept, at: kept === '' ? 1 : at };
    if (kept === '') return { d: '1', at: at + 1 };
    const a = kept.split('');
    let i = a.length - 1;
    while (i >= 0) { if (a[i] === '9') { a[i] = '0'; i--; } else { a[i] = String.fromCharCode(a[i].charCodeAt(0) + 1); break; } }
    if (i < 0) { a.unshift('1'); at++; }
    return { d: a.join(''), at };
}

/** Pine str.tostring(v, "#.0" / "#.00"): `dec` fraction digits, half-even on the shortest decimal form, "0" for an empty integer part */
export function bezFixedPattern(v: number, dec: number): string {
    if (isNa(v)) return 'NaN';
    if (!Number.isFinite(v)) return v > 0 ? 'Infinity' : '-Infinity';
    const neg = v < 0 || Object.is(v, -0);
    const r = roundDigits(digitsOf(Math.abs(v)), dec);
    const { d, at } = r;
    let int: string, frac: string;
    if (at <= 0) { int = ''; frac = '0'.repeat(-at) + d; }
    else if (at >= d.length) { int = d + '0'.repeat(at - d.length); frac = ''; }
    else { int = d.slice(0, at); frac = d.slice(at); }
    int = int.replace(/^0+/, '');
    frac = frac.slice(0, dec);
    if (frac.length < dec) frac += '0'.repeat(dec - frac.length);
    if (int === '') int = '0';
    const isZero = !/[1-9]/.test(int + frac);
    return (neg && !isZero ? '-' : '') + int + (frac ? '.' + frac : '');
}

/** decimals of a tick size: 0.25 -> 2, 0.01 -> 2, 5 -> 0 */
export function bezTickDecimals(mintick: number): number {
    if (!(mintick > 0) || !Number.isFinite(mintick)) return 2;
    const { d, at } = digitsOf(mintick);
    return Math.max(0, Math.min(10, d.length - at));
}

/** Pine str.tostring(v, format.mintick) */
export function bezMintick(v: number, mintick: number): string {
    if (isNa(v)) return 'NaN';
    if (!Number.isFinite(v)) return v > 0 ? 'Infinity' : '-Infinity';
    const dec = bezTickDecimals(mintick);
    const tick = mintick > 0 && Number.isFinite(mintick) ? mintick : 0.01;
    const q = Math.sign(v) * Math.round(Math.abs(v) / tick);
    const t = (Number.isFinite(q * tick) ? q * tick : v).toFixed(dec);
    return /^-0(\.0+)?$/.test(t) ? t.slice(1) : t;
}

// ---------------------------------------------------------------------------
// TA (Evo engine algorithms)
// ---------------------------------------------------------------------------

/** Wilder RMA, SMA-seeded */
class Rma {
    v = NaN;
    private seed: number[] = [];
    constructor(private readonly n: number) {}
    update(x: number): number {
        const n = this.n;
        if (bad(x)) return NaN;
        if (this.v === this.v) { this.v = (this.v * (n - 1) + x) / n; return this.v; }
        this.seed.push(x);
        if (this.seed.length < n) return NaN;
        let s = 0;
        for (let k = 0; k < n; k++) s += this.seed[k];
        this.v = s / n;
        this.seed = [];
        return this.v;
    }
}

/** EMA, SMA-seeded */
class Ema {
    v = NaN;
    private seed: number[] = [];
    private readonly k: number;
    constructor(private readonly n: number) { this.k = 2 / (n + 1); }
    update(x: number): number {
        const n = this.n;
        if (bad(x)) return NaN;
        if (this.v === this.v) { this.v = x * this.k + this.v * (1 - this.k); return this.v; }
        this.seed.push(x);
        if (this.seed.length < n) return NaN;
        let s = 0;
        for (let k = 0; k < n; k++) s += this.seed[k];
        this.v = s / n;
        this.seed = [];
        return this.v;
    }
}

/** Ring of the last `cap` values; get(0) = newest */
class Ring {
    buf: Float64Array;
    pos = 0;
    filled = 0;
    constructor(readonly cap: number) { this.buf = new Float64Array(cap); }
    push(x: number): void { this.buf[this.pos] = x; if (++this.pos === this.cap) this.pos = 0; if (this.filled < this.cap) this.filled++; }
    get(k: number): number {
        if (!(k >= 0) || k >= this.filled) return NaN;
        let j = this.pos - 1 - k;
        if (j < 0) j += this.cap;
        return this.buf[j];
    }
}

/** Running-sum weighted MA (na values are skipped) with the engine's periodic exact rebuild */
class Wma {
    private readonly r: Ring;
    private S = 0;
    private W = 0;
    private nbad = 0;
    private since = 0;
    constructor(private readonly n: number) { this.r = new Ring(n); }
    update(x: number): number {
        const n = this.n;
        if (isNa(x)) return this.out();
        const r = this.r, v = bad(x) ? 0 : x;
        if (r.filled < n) {
            this.S += v; this.W += v * (r.filled + 1);
        } else {
            const o = r.get(n - 1), ov = bad(o) ? 0 : o;
            if (bad(o)) this.nbad--;
            this.W = this.W - this.S + n * v;
            this.S = this.S - ov + v;
        }
        if (bad(x)) this.nbad++;
        r.push(x);
        if (r.filled >= n && ++this.since >= Math.max(256, n)) { this.since = 0; this.recompute(); }
        return this.out();
    }
    private out(): number { const n = this.n; return this.r.filled >= n && this.nbad === 0 ? this.W / ((n * (n + 1)) / 2) : NaN; }
    private recompute(): void {
        const r = this.r, m = Math.min(r.filled, this.n);
        let S = 0, W = 0, nb = 0;
        for (let k = m - 1, w = 1; k >= 0; k--, w++) { const x = r.get(k); if (bad(x)) nb++; const u = bad(x) ? 0 : x; S += u; W += u * w; }
        this.S = S; this.W = W; this.nbad = nb;
    }
}

class Rsi {
    private readonly g: Rma;
    private readonly l: Rma;
    private prev = NaN;
    constructor(n: number) { this.g = new Rma(n); this.l = new Rma(n); }
    update(src: number): number {
        let ag = NaN, al = NaN;
        if (!bad(src) && !bad(this.prev)) {
            const c = src - this.prev;
            ag = this.g.update(c > 0 ? c : 0);
            al = this.l.update(c < 0 ? -c : 0);
        }
        if (!bad(src)) this.prev = src;
        if (ag !== ag || al !== al) return NaN;
        if (al === 0) return 100;
        return (100 * ag) / (ag + al);
    }
}

/** ta.pivothigh / ta.pivotlow (left = right = len): value of the bar `len` bars back when it is a pivot, else NaN */
class Pivot {
    private readonly r: Ring;
    private readonly L: number;
    constructor(private readonly len: number, private readonly isHigh: boolean) { this.L = 2 * len + 1; this.r = new Ring(this.L); }
    update(src: number): number {
        const r = this.r, right = this.len, left = this.len;
        r.push(src);
        if (r.filled < this.L) return NaN;
        const centre = r.get(right);
        if (isNa(centre)) return NaN;
        for (let k = 0; k < right; k++) { const v = r.get(k); if (this.isHigh ? v >= centre : v <= centre) return NaN; }
        for (let k = right + 1; k <= right + left; k++) { const v = r.get(k); if (this.isHigh ? v > centre : v < centre) return NaN; }
        return centre;
    }
}

// ---------------------------------------------------------------------------
// drawing objects
// ---------------------------------------------------------------------------

interface BoxObj { left: number; top: number; right: number; bottom: number; bg: string; border: string; style: string; textColor: string }
interface LabelObj { x: number; y: number; text: string; style: string; color: string; textcolor: string; size: string }
interface LineObj { x1: number; y1: number; x2: number; y2: number; color: string; style: string }

/** Insertion-ordered live set with a cap: the oldest object is dropped when the cap is exceeded (Pine max_*_count) */
class Live<T> {
    readonly items = new Set<T>();
    constructor(private readonly cap: number) {}
    add(o: T): T {
        this.items.add(o);
        if (this.items.size > this.cap) this.items.delete(this.items.values().next().value as T);
        return o;
    }
    delete(o: T): void { this.items.delete(o); }
}

const LABEL_DEFAULT_COLOR = '#2962FF';

// ---------------------------------------------------------------------------
// the indicator
// ---------------------------------------------------------------------------

export function computeBiasEntryZones(bars: readonly BezBar[], p: BezParams, env: BezEnv): BezResult {
    const n = bars.length;
    const cap = Math.max(1, Math.min(500, Math.floor(env.maxObjects ?? 500)));
    const ticker = env.ticker || '';
    const isGold = ticker.includes('XAU') || ticker.includes('GOLD');

    const fA = Math.min(p.fibA, p.fibB);
    const fB = Math.max(p.fibA, p.fibB);

    const bias = new Int8Array(n);
    const edge = new Float64Array(n).fill(NaN);
    const e1 = new Float64Array(n).fill(NaN);
    const e2 = new Float64Array(n).fill(NaN);
    const e3 = new Float64Array(n).fill(NaN);
    const hiP = new Float64Array(n).fill(NaN);
    const loP = new Float64Array(n).fill(NaN);
    const cUpA = new Uint8Array(n);
    const cDnA = new Uint8Array(n);

    const boxes = new Live<BoxObj>(cap);
    const labels = new Live<LabelObj>(cap);
    const lines = new Live<LineObj>(cap);

    // TA state
    const rsiS = new Rsi(p.rsiLen);
    const emaS = new Ema(p.emaLen);
    const wmaS = new Wma(p.wmaLen);
    const pivH = new Pivot(p.pivLen, true);
    const pivL = new Pivot(p.pivLen, false);
    const m1S = new Ema(p.c1Len), m2S = new Ema(p.c2Len), m3S = new Ema(p.c3Len);

    let swH = NaN, swL = NaN;

    // state variables
    let biasV = 0;
    let bExt = NaN, bExtBar = NaN, bOpp = NaN, bOppBar = NaN, bOppRsi = NaN, prot = NaN;
    let zDir = 0, zs = 5;
    let zOrg = NaN, zOrgBar = NaN, zExt = NaN, zExtBar = NaN, zNear = NaN, zFar = NaN, zMid = NaN;
    let rExt = NaN, rBar = NaN;
    let zFilled = false, zStar = false;
    let fillBar = NaN, pend = 0, entry = NaN, mfe = NaN, mfeBar = NaN, tStart = NaN;
    let zBox: BoxObj | null = null, midLn: LineObj | null = null, invLn: LineObj | null = null;
    let bsLbl: LabelObj | null = null, mfeLbl: LabelObj | null = null;
    let wins = 0, losses = 0;
    let lastRes: BezLastRes = { kind: 'none' };
    let lastMax = '';

    const fav = (d: number, hi: number, lo: number) => (d === 1 ? hi : lo);
    const adv = (d: number, hi: number, lo: number) => (d === 1 ? lo : hi);
    const dcol = (d: number) => (d === 1 ? BEZ_BULL : BEZ_BEAR);
    const profVal = (pp: number, e: number) => (isGold ? pp / p.pipSize : (pp / e) * 100);
    const profTxt = (pp: number, e: number) => (isGold ? bezFixedPattern(pp / p.pipSize, 1) + ' pip' : bezFixedPattern((pp / e) * 100, 2) + '%');

    const fClose = (b: BoxObj | null, m: LineObj | null, iv: LineObj | null, c: string, bi: number): void => {
        if (b) {
            b.right = bi;
            b.bg = bezColor(c, 88);
            b.border = bezColor(c, 55);
            b.style = 'solid';
        }
        if (m) m.x2 = bi;
        if (iv) iv.x2 = bi;
    };
    const fMark = (t: string, y: number, c: string, bi: number): void => {
        labels.add({ x: bi, y, text: t, style: 'none', color: LABEL_DEFAULT_COLOR, textcolor: c, size: 'large' });
    };

    for (let bi = 0; bi < n; bi++) {
        const bar = bars[bi];
        const high = bar.high, low = bar.low, close = bar.close;

        // ---- momentum & structure
        const r = rsiS.update(close);
        const rE = emaS.update(r);
        const rW = wmaS.update(r);
        const regime = rE > rW && r > 50 ? 1 : rE < rW && r < 50 ? -1 : 0;
        const ph = pivH.update(high);
        const pv = pivL.update(low);
        if (!isNa(ph)) swH = ph;
        if (!isNa(pv)) swL = pv;

        // ---- 1) track bias extremes
        if (biasV !== 0) {
            const fv = fav(biasV, high, low);
            const av = adv(biasV, high, low);
            if ((fv - bExt) * biasV > 0) {
                bExt = fv; bExtBar = bi; bOpp = av; bOppBar = bi; bOppRsi = r;
                prot = biasV === 1 ? swL : swH;
            } else {
                if ((av - bOpp) * biasV < 0) { bOpp = av; bOppBar = bi; }
                if ((r - bOppRsi) * biasV < 0) bOppRsi = r;
            }
        }

        // ---- 2) bias change (structure filter)
        let accepted = false;
        if (biasV === 0 && regime !== 0) {
            biasV = regime;
            bExt = fav(regime, high, low);
            bExtBar = bi;
            bOpp = adv(regime, high, low);
            bOppBar = bi;
            bOppRsi = r;
        } else if (biasV !== 0 && regime === -biasV) {
            const zActive = zDir === biasV && zs !== 5;
            const lvl = zActive ? zOrg : prot;
            if (isNa(lvl) || (close - lvl) * -biasV > 0) accepted = true;
        }

        if (accepted) {
            const nd = -biasV;
            if (zs === 4 || (zs === 2 && zFilled)) {
                losses += 1;
                lastRes = { kind: 'loss', dir: zDir === 1 ? 1 : -1, reverse: true };
                fMark('✕', zDir === 1 ? low : high, BEZ_BEAR, bi);
                fClose(zBox, midLn, invLn, BEZ_BEAR, bi);
            } else if (zs !== 5 && zs !== 6) {
                fClose(zBox, midLn, invLn, BEZ_NEU, bi);
            }
            zDir = nd;
            zOrg = bExt;
            zOrgBar = bExtBar;
            zExt = bOpp;
            zExtBar = bOppBar;
            const strong0 = nd === 1 ? bOppRsi >= p.strongUp : bOppRsi <= p.strongDn;
            zs = strong0 ? 1 : 0;
            zNear = NaN; zFar = NaN; zMid = NaN; rExt = NaN; rBar = NaN;
            zFilled = false; zStar = false;
            fillBar = NaN; pend = 0; entry = NaN; mfe = NaN; mfeBar = NaN; tStart = NaN;
            zBox = null; midLn = null; invLn = null; bsLbl = null; mfeLbl = null;
            biasV = nd;
            bExt = zExt;
            bExtBar = zExtBar;
            bOpp = adv(nd, high, low);
            bOppBar = bi;
            bOppRsi = r;
            prot = nd === 1 ? swL : swH;
        }

        // ---- 3) zone life cycle
        if (zDir !== 0 && zs !== 5) {
            const d = zDir;
            const fv = fav(d, high, low);
            const av = adv(d, high, low);
            const momAgainst = d === 1 ? r < rE : r > rE;
            const isStrong = d === 1 ? r >= p.strongUp : r <= p.strongDn;

            if (zs === 0 || zs === 1) {
                if ((fv - zExt) * d > 0) { zExt = fv; zExtBar = bi; }
                if (zs === 0 && isStrong) zs = 1;
                if (zs === 1) {
                    const rng = zExt - zOrg;
                    zNear = zExt - fA * rng;
                    zFar = zExt - fB * rng;
                    zMid = (zNear + zFar) / 2;
                    if (momAgainst) {
                        zs = 2;
                        rExt = av;
                        rBar = bi;
                    }
                }
            } else if (zs === 2) {
                if (!zFilled && (fv - zExt) * d > 0) {
                    zExt = fv;
                    zExtBar = bi;
                    const rng = zExt - zOrg;
                    zNear = zExt - fA * rng;
                    zFar = zExt - fB * rng;
                    zMid = (zNear + zFar) / 2;
                    rExt = av;
                    rBar = bi;
                    if (!momAgainst) zs = 1;
                } else {
                    if ((av - rExt) * d < 0) { rExt = av; rBar = bi; }
                    if (!zFilled && (av - zNear) * d <= 0) {
                        zFilled = true;
                        fillBar = bi;
                        zStar = (av - zMid) * d <= 0;
                        entry = zStar ? zMid : zNear;
                        mfe = entry;
                        mfeBar = bi;
                    } else if (zFilled) {
                        if (!zStar && (av - zMid) * d <= 0) {
                            zStar = true;
                            entry = zMid;
                            mfe = zMid;
                            mfeBar = bi;
                        } else if ((fv - mfe) * d > 0) {
                            mfe = fv;
                            mfeBar = bi;
                        }
                    }

                    if ((av - zOrg) * d <= 0) {
                        losses += 1;
                        lastRes = { kind: 'loss', dir: d === 1 ? 1 : -1, reverse: false };
                        fMark('✕', d === 1 ? low : high, BEZ_BEAR, bi);
                        fClose(zBox, midLn, invLn, BEZ_BEAR, bi);
                        zs = 5;
                    } else if (!momAgainst) {
                        const depth = zExt !== zOrg ? (zExt - rExt) / (zExt - zOrg) : 0.0;
                        if (depth < p.minDepth) {
                            zs = 1;
                        } else {
                            const dc = dcol(d);
                            bsLbl = labels.add({
                                x: rBar, y: rExt, text: d === 1 ? 'B' : 'S', style: d === 1 ? 'up' : 'down',
                                color: zFilled ? dc : bezColor(dc, 85), textcolor: zFilled ? '#FFFFFF' : dc, size: 'small',
                            });
                            if (zFilled) {
                                zs = 4;
                                tStart = fillBar;
                            } else {
                                zs = 3;
                                pend = 0;
                            }
                        }
                    }
                }
            } else if (zs === 3) {
                pend += 1;
                if ((av - rExt) * d < 0) rExt = av;
                if ((av - zNear) * d <= 0) {
                    zFilled = true;
                    fillBar = bi;
                    zStar = (av - zMid) * d <= 0;
                    entry = zStar ? zMid : zNear;
                    mfe = entry;
                    mfeBar = bi;
                    tStart = bi;
                    if (bsLbl) { bsLbl.x = bi; bsLbl.y = av; bsLbl.color = dcol(d); bsLbl.textcolor = '#FFFFFF'; }
                    zs = 4;
                } else if (pend > p.maxPend) {
                    fClose(zBox, midLn, invLn, BEZ_NEU, bi);
                    lastRes = { kind: 'cancel' };
                    zs = 5;
                }
            }

            if (zs === 4 || zs === 6) {
                if (zs === 4 && (av - rExt) * d < 0) rExt = av;
                if (bi !== fillBar) {
                    if (zs === 4 && !zStar && (av - zMid) * d <= 0) {
                        zStar = true;
                        entry = zMid;
                        mfe = zMid;
                        mfeBar = bi;
                    } else if ((fv - mfe) * d > 0) {
                        mfe = fv;
                        mfeBar = bi;
                    }
                }
                const lose = (av - zOrg) * d <= 0 || bi - tStart >= p.maxTrack;
                if (zs === 4) {
                    const tgt0 = rExt + 0.5 * (zExt - rExt);
                    const tgt = (tgt0 - entry) * d < 0 ? entry : tgt0;
                    const win = bi > fillBar && ((fv - tgt) * d >= 0 || (isStrong && (close - entry) * d > 0));
                    if (lose) {
                        losses += 1;
                        lastRes = { kind: 'loss', dir: d === 1 ? 1 : -1, reverse: false };
                        fMark('✕', d === 1 ? low : high, BEZ_BEAR, bi);
                        fClose(zBox, midLn, invLn, BEZ_BEAR, bi);
                        zs = 5;
                    } else if (win) {
                        wins += 1;
                        lastRes = { kind: 'win', dir: d === 1 ? 1 : -1 };
                        fMark('✓', d === 1 ? high : low, BEZ_BULL, bi);
                        fClose(zBox, midLn, invLn, BEZ_BULL, bi);
                        zs = 6;
                    }
                } else if (lose) {
                    zs = 5;
                }
            }
        }

        // ---- 4) max profit label
        if (p.showMax && zFilled && !isNa(mfe) && !isNa(entry) && (zs === 2 || zs === 4 || zs === 6)) {
            const pp = (mfe - entry) * zDir;
            if (pp > 0 && profVal(pp, entry) >= p.minShow) {
                const t = 'Max +' + profTxt(pp, entry);
                if (!mfeLbl) {
                    mfeLbl = labels.add({
                        x: mfeBar, y: mfe, text: t, style: zDir === 1 ? 'down' : 'up',
                        color: bezColor(dcol(zDir), 75), textcolor: '#FFFFFF', size: 'tiny',
                    });
                } else {
                    mfeLbl.x = mfeBar; mfeLbl.y = mfe; mfeLbl.text = t;
                }
                lastMax = t;
            } else if (mfeLbl) {
                labels.delete(mfeLbl);
                mfeLbl = null;
            }
        }

        // ---- 5) zone drawing
        if (zDir !== 0 && zs >= 1 && zs <= 4 && !isNa(zNear)) {
            const top = Math.max(zNear, zFar);
            const bot = Math.min(zNear, zFar);
            const c = dcol(zDir);
            const tr = zs === 1 ? 90 : 75;
            if (!zBox) {
                zBox = boxes.add({ left: zExtBar, top, right: bi + 5, bottom: bot, bg: bezColor(c, tr), border: bezColor(c, 40), style: 'dashed', textColor: c });
                midLn = lines.add({ x1: zExtBar, y1: zMid, x2: bi + 5, y2: zMid, color: bezColor(c, 30), style: 'dotted' });
                invLn = lines.add({ x1: zOrgBar, y1: zOrg, x2: bi + 5, y2: zOrg, color: bezColor(BEZ_NEU, 20), style: 'dashed' });
            } else {
                zBox.left = zExtBar; zBox.top = top;
                zBox.right = bi + 5; zBox.bottom = bot;
                zBox.bg = bezColor(c, tr);
                zBox.style = zs === 1 ? 'dashed' : 'solid';
                if (midLn) { midLn.x1 = zExtBar; midLn.y1 = zMid; midLn.x2 = bi + 5; midLn.y2 = zMid; }
                if (invLn) invLn.x2 = bi + 5;
            }
        }

        // ---- 6) trend cloud
        const m1 = m1S.update(close), m2 = m2S.update(close), m3 = m3S.update(close);
        const hiM = Math.max(m1, m2, m3);
        const loM = Math.min(m1, m2, m3);
        const cUp = close > hiM;
        const cDn = close < loM;
        const eg = cUp ? loM : cDn ? hiM : NaN;
        cUpA[bi] = cUp ? 1 : 0;
        cDnA[bi] = cDn ? 1 : 0;
        if (p.showCloud) {
            edge[bi] = eg;
            e1[bi] = eg + (close - eg) / 3;
            e2[bi] = eg + ((close - eg) * 2) / 3;
            e3[bi] = !isNa(eg) ? close : NaN;
            if (!cUp && !cDn) { hiP[bi] = hiM; loP[bi] = loM; }
        }

        bias[bi] = biasV;
    }

    // ---- outputs (same normalisation as the Evo output: non-finite objects are not drawn)
    const outBoxes: EvoBox[] = [];
    for (const b of boxes.items) {
        if (![b.left, b.top, b.right, b.bottom].every(Number.isFinite)) continue;
        outBoxes.push({
            left: b.left, right: b.right, top: b.top, bottom: b.bottom, fill: b.bg, border: b.border, text: '★',
            borderWidth: 1, borderStyle: b.style, extend: 'none', textSize: 'small', textColor: b.textColor,
            textHalign: 'right', textValign: 'center', textWrap: 'none',
        });
    }
    const outLabels: EvoLabel[] = [];
    for (const l of labels.items) {
        if (!Number.isFinite(l.x) || !Number.isFinite(l.y)) continue;
        outLabels.push({
            bar: Math.floor(l.x), price: l.y, text: l.text, style: l.style, color: l.color, textcolor: l.textcolor,
            size: l.size, yloc: 'price', textalign: 'center',
        });
    }
    const outLines: EvoLine[] = [];
    for (const l of lines.items) {
        if (![l.x1, l.y1, l.x2, l.y2].every(Number.isFinite)) continue;
        outLines.push({ x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2, extend: 'none', color: l.color, style: l.style, width: 1 });
    }

    return {
        n, gold: isGold, boxes: outBoxes, labels: outLabels, lines: outLines, bias,
        edge, e1, e2, e3, hi: hiP, lo: loP, cUp: cUpA, cDn: cDnA,
        panel: { bias: biasV, zs, zNear, zFar, zMid, zOrg, wins, losses, lastRes, lastMax },
    };
}

// Tests for the generalised Renko engine variants (hand-computed small cases), settings normalisation of old blobs,
// and the replay prefix property. Run: node scripts/run-derived-renko-variants-test.mjs
import assert from 'node:assert/strict';
import { deriveRenko, resolveRenkoBox, niceStep, autoRenkoBox, roundToTick, effectiveWickMode, type RenkoSettings } from '../src/series/derived/renko';
import { rollingAtr, frozenAtr } from '../src/series/derived/atr';
import { normalizeRenkoSettings, defaultRenkoSettings, derivedChartSignature } from '../src/series/derived/derived-settings';
import { DerivedBarSeries } from '../src/series/derived-bar-series';
import type { BarData } from '../src/model/data';

let passed = 0;
function test(name: string, fn: () => void): void {
    try { fn(); passed++; console.log('ok   - ' + name); } catch (e) { console.log('FAIL - ' + name); console.log(e); process.exitCode = 1; }
}
const near = (a: number, b: number, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} != ${b}`);

const T0 = 1_700_000_000; // seconds
function mk(spec: Array<number | number[]>): BarData[] {
    return spec.map((s, i) => {
        const [o, h, l, c] = typeof s === 'number' ? [s, s, s, s] : s;
        return { time: T0 + 60 * i, open: o, high: h, low: l, close: c, volume: 10 };
    });
}
const trad = (boxSize: number, extra: Partial<RenkoSettings> = {}): RenkoSettings => ({ boxMethod: 'traditional', boxSize, source: 'close', ...extra });
const oc = (r: ReturnType<typeof deriveRenko>) => r.bricks.map((b) => [b.open, b.close]);
function expectBricks(r: ReturnType<typeof deriveRenko>, exp: number[][], srcs?: number[], tol = 1e-9): void {
    assert.equal(r.error, undefined);
    assert.equal(r.bricks.length, exp.length, JSON.stringify(oc(r)));
    exp.forEach((e, i) => { near(r.bricks[i].open, e[0], tol); near(r.bricks[i].close, e[1], tol); });
    if (srcs) assert.deepEqual(r.bricks.map((b) => b.srcIndex), srcs);
}

// ---- styles (box B; t = trend inset, dr = reversal distance, in boxes) ----
test('classic offsets 0 == default (explicit style classic, trendOffset 0)', () => {
    const bars = mk([10.2, 12.5, 10, 9, 13]);
    assert.deepEqual(oc(deriveRenko(bars, trad(1, { style: 'classic' }))), oc(deriveRenko(bars, trad(1))));
});

test('median: t = v = 0.5, N = 2 (dr 1.5): trend bricks open mid prior brick, reversal opens at the midpoint', () => {
    // 10.2 start c=10; 11.5: [10,11], then trend open 10.5 close 11.5; 12.5: [11,12] then [11.5,12.5]; 11.0 = c - 1.5: reversal [12,11]
    const r = deriveRenko(mk([10.2, 11.5, 12.5, 11.0]), trad(1, { style: 'median' }));
    expectBricks(r, [[10, 11], [10.5, 11.5], [11, 12], [11.5, 12.5], [12, 11]], [1, 1, 2, 2, 3]);
});

test('geometric: t = v = 0.125 (box 8 -> inset 1)', () => {
    // 81: c=10 (80); 90: [80,88]; 95: trend open 87 close 95; 80: reversal close = 11.875 - 1.875 = 10 -> 80, open 88
    const r = deriveRenko(mk([81, 90, 95, 80]), trad(8, { style: 'geometric' }));
    expectBricks(r, [[80, 88], [87, 95], [88, 80]], [1, 2, 3]);
});

test('turbo: t = 0.12, v = 1 (reversal needs one box from the close, opens at the prior close)', () => {
    const r = deriveRenko(mk([105, 205, 288]), trad(100, { style: 'turbo' }));
    expectBricks(r, [[100, 200], [188, 288]], [1, 2], 1e-9);
    const r2 = deriveRenko(mk([105, 205, 100]), trad(100, { style: 'turbo' }));
    expectBricks(r2, [[100, 200], [200, 100]], [1, 2]);
});

test('custom: trendOffset 25 %, reversalOffset 50 % (box 4: t = 1, dr = 1.5 boxes)', () => {
    const s = trad(4, { style: 'custom', trendOffset: 25, reversalOffset: 50 });
    const r = deriveRenko(mk([41, 50, 38]), s);
    expectBricks(r, [[40, 44], [43, 47], [46, 50], [48, 44], [45, 41], [42, 38]], [1, 1, 1, 2, 2, 2]);
});

test('unirenko: B = (trend + open) ticks; same bricks as the custom case above (trend 3, open 1, reversal 6, tick 1)', () => {
    const s: RenkoSettings = { boxMethod: 'traditional', source: 'close', style: 'unirenko', uniTrendTicks: 3, uniOpenTicks: 1, uniReversalTicks: 6 };
    const r = deriveRenko(mk([41, 50, 38]), s, { tick: 1 });
    expectBricks(r, [[40, 44], [43, 47], [46, 50], [48, 44], [45, 41], [42, 38]], [1, 1, 1, 2, 2, 2]);
    near(r.boxSize, 4);
    // trend distance = trigger - prior close = 3 ticks; reversal distance = 6 ticks below the prior close (50 -> 44)
    assert.equal(r.bricks[1].close - r.bricks[0].close, 3);
    assert.equal(r.bricks[2].close - r.bricks[3].close, 6);
    // tick scales the distances
    const r2 = deriveRenko(mk([4.1, 5.0, 3.8]), s, { tick: 0.1 });
    expectBricks(r2, [[4.0, 4.4], [4.3, 4.7], [4.6, 5.0], [4.8, 4.4], [4.5, 4.1], [4.2, 3.8]], [1, 1, 1, 2, 2, 2], 1e-6);
    // no tick -> error
    assert.equal(deriveRenko(mk([41, 50]), s).error, 'invalid-box-size');
});

test('log box: percent step in ln space, anchor first (levels 100 * 1.1^k)', () => {
    const s: RenkoSettings = { boxMethod: 'log', percent: 10, source: 'close', anchor: 'first' };
    const r = deriveRenko(mk([100, 121.5, 100]), s);
    expectBricks(r, [[100, 110], [110, 121], [110, 100]], [1, 1, 2]);
});

test('log box aligned: levels are 1.1^k, every brick is exactly 10 % tall', () => {
    const r = deriveRenko(mk([100, 130]), { boxMethod: 'log', percent: 10, source: 'close' });
    assert.equal(r.bricks.length, 3);
    near(r.bricks[0].open, Math.pow(1.1, 48));
    r.bricks.forEach((b) => near(b.close / b.open, 1.1));
    // causal and scale free: scaling all prices scales the bricks, same count
    const r2 = deriveRenko(mk([1000, 1300]), { boxMethod: 'log', percent: 10, source: 'close', anchor: 'first' });
    assert.equal(r2.bricks.length, 2);
    assert.equal(deriveRenko(mk([100]), { boxMethod: 'log', source: 'close' }).error, 'invalid-box-size');
});

test('rolling ATR: each brick uses the ATR known at its source bar (length 2)', () => {
    const bars = mk([[10, 11, 9, 10], [10, 12, 10, 12], [12, 18, 12, 18]]); // TR 2, 2, 6 -> ATR 2, 2, 4
    near(rollingAtr(bars, 2)[2], 4);
    const s: RenkoSettings = { boxMethod: 'atr', atrLength: 2, atrTiming: 'rolling', source: 'close' };
    const r = deriveRenko(bars, s);
    expectBricks(r, [[10, 12], [12, 16]], [1, 2]);
    near(r.boxSize, 4);
    // 'last' freezes ATR 4 for everything: first brick is 8 -> 12
    expectBricks(deriveRenko(bars, { ...s, atrTiming: 'last' }), [[8, 12], [12, 16]], [1, 2]);
    near(frozenAtr(bars, 2), 4);
    // causal: appending bars never changes earlier bricks
    const more = mk([[10, 11, 9, 10], [10, 12, 10, 12], [12, 18, 12, 18], [18, 30, 17, 29], [29, 29, 5, 6]]);
    const rm = deriveRenko(more, s);
    assert.equal(JSON.stringify(rm.bricks.filter((b) => b.srcIndex <= 2)), JSON.stringify(r.bricks));
});

test('rolling ATR: rounding to the tick applies per bar', () => {
    const bars = mk([[10, 11, 9, 10], [10, 12, 10, 12], [12, 18, 12, 18]]);
    const r = deriveRenko(bars, { boxMethod: 'atr', atrLength: 2, atrTiming: 'rolling', source: 'close', rounding: 'tick' }, { tick: 3 });
    // ATR 2,2,4 -> multiples of 3: 3, 3, 3 (4 rounds to 3); start c = floor(10/3) = 3 (9); 12 -> brick 9->12; 18: c=12 -> 15, 18
    expectBricks(r, [[9, 12], [12, 15], [15, 18]], [1, 2, 2]);
});

test('HL ordering: trend rule (prev up: highs first; prev down: lows first) vs legacy candle rule', () => {
    // up: bars close >= open: legacy low first -> no reversal; trend rule high first -> brick 12->13 then low 11 reverses
    const up = mk([10.2, 12.5, [12.0, 13.0, 11.0, 12.0]]);
    expectBricks(deriveRenko(up, trad(1, { source: 'hl' })), [[10, 11], [11, 12], [12, 13]], [1, 1, 2]);
    expectBricks(deriveRenko(up, trad(1, { source: 'hl', hlOrder: 'trend' })), [[10, 11], [11, 12], [12, 13], [12, 11]], [1, 1, 2, 2]);
    // down: bar close < open: legacy high first (no reversal), trend rule lows first
    const dn = mk([12.8, 9.5, [10.0, 11.0, 9.0, 9.5]]);
    expectBricks(deriveRenko(dn, trad(1, { source: 'hl' })), [[12, 11], [11, 10], [10, 9]], [1, 1, 2]);
    expectBricks(deriveRenko(dn, trad(1, { source: 'hl', hlOrder: 'trend' })), [[12, 11], [11, 10], [10, 9], [10, 11]], [1, 1, 2, 2]);
});

test('anchor: aligned grid vs first price', () => {
    const bars = mk([10.5, 11.5, 12.6]);
    expectBricks(deriveRenko(bars, trad(1)), [[10, 11], [11, 12]], [1, 2]);
    expectBricks(deriveRenko(bars, trad(1, { anchor: 'aligned' })), [[10, 11], [11, 12]], [1, 2]);
    expectBricks(deriveRenko(bars, trad(1, { anchor: 'first' })), [[10.5, 11.5], [11.5, 12.5]], [1, 2]);
});

test('wicks: counter = counter-side wick on trend bricks only, reversal bricks get none; full keeps both', () => {
    const bars = mk([10.2, 12.5, [12.2, 12.9, 10.0, 10.5], [10.5, 10.8, 8.9, 9.0]]);
    const base = trad(1, { source: 'hl' });
    const full = deriveRenko(bars, { ...base, wickMode: 'full' });
    const counter = deriveRenko(bars, { ...base, wickMode: 'counter' });
    const off = deriveRenko(bars, { ...base, wickMode: 'off' });
    // bricks: [10,11] [11,12] (src 1) | reversal [11,10] (src 2) | trend [10,9] (src 3)
    assert.deepEqual(oc(full), [[10, 11], [11, 12], [11, 10], [10, 9]]);
    assert.equal(full.bricks[2].wickHigh, 12.9);
    assert.equal(full.bricks[2].high, 12.9);
    assert.equal(counter.bricks[2].wickHigh, undefined);
    assert.equal(counter.bricks[2].high, 11);
    assert.equal(counter.bricks[3].wickHigh, 10.8); // trend brick: wick kept
    assert.equal(full.bricks[3].wickHigh, 10.8);
    assert.ok(off.bricks.every((b) => b.wickHigh === undefined && b.wickLow === undefined));
    // legacy boolean maps onto the mode
    assert.deepEqual(oc(deriveRenko(bars, { ...base, wicks: true })), oc(full));
    assert.equal(JSON.stringify(deriveRenko(bars, { ...base, wicks: true }).bricks), JSON.stringify(full.bricks));
    assert.equal(effectiveWickMode({ boxMethod: 'atr', source: 'close', wicks: true }), 'full');
    assert.equal(effectiveWickMode({ boxMethod: 'atr', source: 'close', wicks: true, wickMode: 'off' }), 'off');
});

test('real open: realOpen = first source price of the brick; full wicks then cover both sides', () => {
    const bars = mk([10.2, 10.6, 11.4, 12.2]);
    const r = deriveRenko(bars, trad(1, { openMode: 'real' }));
    assert.deepEqual(oc(r), [[10, 11], [11, 12]]);
    assert.deepEqual(r.bricks.map((b) => b.realOpen), [10.2, 11.4]);
    assert.equal(deriveRenko(bars, trad(1)).bricks[0].realOpen, undefined);
    const w = deriveRenko(bars, trad(1, { openMode: 'real', wickMode: 'full' }));
    assert.equal(w.bricks[0].wickHigh, 11.4); // real high of the brick period
    assert.equal(w.bricks[0].high, 11.4);
    assert.equal(w.bricks[0].wickLow, 10);
    assert.deepEqual(oc(w), [[10, 11], [11, 12]]); // body stays the Renko body
});

// ---- helpers / box rounding ----
test('nice ladder, tick rounding, auto box', () => {
    near(niceStep(3.9), 5); near(niceStep(1.7), 2); near(niceStep(0.0031), 0.0025); near(niceStep(7.5), 10); near(niceStep(2.4), 2.5);
    near(roundToTick(4.974, 0.25), 5); near(roundToTick(0.1, 0.25), 0.25);
    near(autoRenkoBox(4000, 0.01), 20); near(autoRenkoBox(5200, 0.01), 25); near(autoRenkoBox(1.0873, 0.0001), 0.005);
    near(autoRenkoBox(30, 0.01), 0.2); near(autoRenkoBox(100), 0.5);
    assert.ok(Number.isNaN(autoRenkoBox(0)));
});

test('ATR / percentage rounding: tick and nice', () => {
    const bars = mk([[10, 11, 9, 10], [10, 12, 10, 12], [12, 18, 12, 18]]); // ATR(2) last = 4
    const atr = (extra: Partial<RenkoSettings>) => resolveRenkoBox(bars, { boxMethod: 'atr', atrLength: 2, source: 'close', ...extra }, { tick: 0.3 });
    near(atr({}), 4); // no rounding key = legacy: untouched
    near(atr({ rounding: 'tick' }), 3.9); // 13 ticks of 0.3
    near(atr({ rounding: 'nice' }), 5.1); // ladder: 4 -> 5 (ratio 1.25 vs 1.6 for 2.5), then tick 0.3 -> 17 ticks
});

// ---- settings normalisation ----
test('old saved settings normalise to exactly the legacy shape (no variant keys added)', () => {
    assert.deepEqual(normalizeRenkoSettings({ boxMethod: 'traditional', boxSize: 4, atrLength: 1 }),
        { boxMethod: 'traditional', boxSize: 4, atrLength: 2, source: 'close', reversal: 2, wicks: false });
    assert.deepEqual(normalizeRenkoSettings({ boxMethod: 'percentage', percent: 0.5, source: 'hl', reversal: 3, wicks: true }),
        { boxMethod: 'percentage', atrLength: 14, percent: 0.5, source: 'hl', reversal: 3, wicks: true });
    assert.deepEqual(normalizeRenkoSettings({}), { boxMethod: 'atr', atrLength: 14, source: 'close', reversal: 2, wicks: false });
    assert.deepEqual(normalizeRenkoSettings({ boxMethod: 'atr', atrLength: 14, source: 'close', reversal: 2, wicks: false, junk: 1 }),
        { boxMethod: 'atr', atrLength: 14, source: 'close', reversal: 2, wicks: false });
    // signatures of old settings are unchanged (Evo run keys)
    assert.equal(derivedChartSignature('renko', { boxMethod: 'atr', atrLength: 14 }), 'renko:atr/14/close/2/0');
    assert.equal(derivedChartSignature('renko', { boxMethod: 'traditional', boxSize: 2, wicks: true, source: 'hl', reversal: 3 }), 'renko:traditional/2/hl/3/1');
    assert.equal(derivedChartSignature('renko', { boxMethod: 'percentage', percent: 1 }), 'renko:percentage/1/close/2/0');
});

test('new chart defaults: Traditional, auto nice box (boxSize unset), tick rounding, classic', () => {
    for (const raw of [undefined, null, 5, 'x', []]) assert.deepEqual(normalizeRenkoSettings(raw), defaultRenkoSettings());
    const d = defaultRenkoSettings();
    assert.equal(d.boxMethod, 'traditional');
    assert.equal(d.boxSize, undefined);
    assert.equal(d.style, 'classic');
    assert.equal(d.rounding, 'tick');
    assert.equal(d.atrTiming, 'last');
    assert.equal(d.anchor, 'aligned');
    assert.equal(d.openMode, 'renko');
    assert.equal(d.wickMode, 'off');
    assert.deepEqual(normalizeRenkoSettings(d), d); // idempotent
});

test('new keys: validated and clamped; invalid ones are dropped', () => {
    const n = normalizeRenkoSettings({ boxMethod: 'log', percent: 0.5, style: 'custom', trendOffset: 150, reversalOffset: -4, uniTrendTicks: 0, uniReversalTicks: 7.6,
        uniOpenTicks: -2, atrTiming: 'rolling', rounding: 'nice', anchor: 'first', wickMode: 'counter', openMode: 'real', hlOrder: 'trend' });
    assert.equal(n.boxMethod, 'log');
    assert.equal(n.style, 'custom');
    assert.equal(n.trendOffset, 99);
    assert.equal(n.reversalOffset, 0);
    assert.equal(n.uniTrendTicks, 1);
    assert.equal(n.uniReversalTicks, 8);
    assert.equal(n.uniOpenTicks, 0);
    assert.equal(n.atrTiming, 'rolling');
    assert.equal(n.rounding, 'nice');
    assert.equal(n.anchor, 'first');
    assert.equal(n.wickMode, 'counter');
    assert.equal(n.wicks, true);
    assert.equal(n.openMode, 'real');
    assert.equal(n.hlOrder, 'trend');
    const bad = normalizeRenkoSettings({ boxMethod: 'atr', style: 'nope', atrTiming: 1, rounding: 'x', anchor: 2, wickMode: 'y', openMode: {}, hlOrder: null, trendOffset: NaN });
    for (const k of ['style', 'atrTiming', 'rounding', 'anchor', 'wickMode', 'openMode', 'hlOrder', 'trendOffset']) assert.equal((bad as any)[k], undefined, k);
    assert.equal(normalizeRenkoSettings({ wickMode: 'off', wicks: true }).wicks, false); // wickMode wins
    assert.notEqual(derivedChartSignature('renko', { boxMethod: 'atr', atrLength: 14, style: 'median' }), 'renko:atr/14/close/2/0');
    assert.notEqual(derivedChartSignature('renko', { boxMethod: 'atr', atrLength: 14, atrTiming: 'rolling' }), 'renko:atr/14/close/2/0');
    assert.ok(!derivedChartSignature('renko', n).includes('|'));
});

// ---- series: auto box + replay prefix ----
const MS0 = 1_700_000_000_000;
const r2 = (x: number) => Math.round(x * 100) / 100;
function bars2dp(n: number, seed: number): BarData[] {
    let s = seed; const r = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
    let p = 250; const out: BarData[] = [];
    for (let i = 0; i < n; i++) {
        const amp = 0.5 + 2.5 * Math.abs(Math.sin(i / 23));
        const o = r2(p); p += (r() - 0.48) * 2 * amp; const c = r2(p);
        out.push({ time: (MS0 + i * 60_000) as any, open: o, high: r2(Math.max(o, c) + r() * amp * 0.5), low: r2(Math.min(o, c) - r() * amp * 0.5), close: c, volume: 1 + Math.floor(r() * 50) });
    }
    return out;
}
const bars = bars2dp(420, 7);
function series(renko: unknown, data: BarData[]): DerivedBarSeries {
    const s = new DerivedBarSeries('renko', {}, renko);
    s.setContext('AAA|1', 0);
    s.setData(data.slice());
    return s;
}

test('series: new chart (no settings) uses the auto nice box, frozen: appends keep it', () => {
    const s = series(undefined, bars.slice(0, 300));
    assert.equal(s.pricePrecision, 2);
    const expected = autoRenkoBox(bars[299].close, 0.01);
    near(s.boxSize, expected);
    assert.ok(s.displayData.length > 5);
    s.setData(bars.slice(0, 400));
    near(s.boxSize, expected);
    assert.equal(s.error, undefined);
});

const VARIANTS: Array<[string, RenkoSettings]> = [
    ['classic fixed', { boxMethod: 'traditional', boxSize: 1.5, source: 'close' }],
    ['classic hl rev3 wicks', { boxMethod: 'traditional', boxSize: 1.2, source: 'hl', reversal: 3, wicks: true }],
    ['median', { boxMethod: 'traditional', boxSize: 1.5, source: 'close', style: 'median' }],
    ['geometric hl trend-order', { boxMethod: 'traditional', boxSize: 2, source: 'hl', style: 'geometric', hlOrder: 'trend' }],
    ['turbo', { boxMethod: 'traditional', boxSize: 2, source: 'close', style: 'turbo' }],
    ['custom', { boxMethod: 'traditional', boxSize: 2, source: 'hl', style: 'custom', trendOffset: 30, reversalOffset: 60, wickMode: 'counter' }],
    ['unirenko', { boxMethod: 'traditional', source: 'close', style: 'unirenko', uniTrendTicks: 150, uniOpenTicks: 50, uniReversalTicks: 320 }],
    ['log', { boxMethod: 'log', percent: 0.6, source: 'close' }],
    ['log first anchor hl', { boxMethod: 'log', percent: 0.5, source: 'hl', anchor: 'first', wickMode: 'full' }],
    ['atr last', { boxMethod: 'atr', atrLength: 14, source: 'close' }],
    ['atr last rounded nice', { boxMethod: 'atr', atrLength: 10, source: 'hl', rounding: 'nice' }],
    ['atr rolling', { boxMethod: 'atr', atrLength: 14, atrTiming: 'rolling', source: 'close' }],
    ['atr rolling hl real open', { boxMethod: 'atr', atrLength: 7, atrTiming: 'rolling', source: 'hl', rounding: 'tick', openMode: 'real', wickMode: 'full', hlOrder: 'trend' }],
    ['percentage', { boxMethod: 'percentage', percent: 0.4, source: 'close' }],
    ['auto traditional', { boxMethod: 'traditional', source: 'close', rounding: 'tick' }],
    ['anchor first', { boxMethod: 'traditional', boxSize: 1.5, source: 'hl', anchor: 'first' }],
];

for (const [name, settings] of VARIANTS) {
    test('replay prefix: ' + name + ' (bricks in replay at cursor c == normal chart bricks with srcIndex <= c)', () => {
        const normal = series(settings, bars);
        assert.equal(normal.error, undefined, 'normal chart error');
        const full = normal.displayData as any[];
        assert.ok(full.length > 20, 'bricks: ' + full.length);
        for (const c of [30, 120, 260, 419]) {
            const rp = new DerivedBarSeries('renko', {}, settings);
            rp.setContext('AAA|1', 0);
            rp.setReplayFreeze(bars, bars.length - 1); // what the replay controller does: the full loaded data
            rp.setData(bars.slice(0, c + 1));
            assert.equal(rp.error, undefined, 'replay error at ' + c);
            if (settings.atrTiming !== 'rolling') near(rp.boxSize, normal.boxSize, 1e-12); // rolling: boxSize is the latest ATR (display only)
            const exp = full.filter((b) => b.srcIndex <= c);
            assert.equal(JSON.stringify(rp.displayData), JSON.stringify(exp), 'prefix at cursor ' + c);
        }
    });
}

console.log(`\n${passed} passed`);

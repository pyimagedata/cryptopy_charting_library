// Tests for DerivedBarSeries (Renko / Line Break main series) and the derived settings. Run: node scripts/run-derived-bar-series-test.mjs
import assert from 'node:assert/strict';
import { DerivedBarSeries } from '../src/series/derived-bar-series';
import { deriveRenko } from '../src/series/derived/renko';
import { BarData } from '../src/model/data';
import {
    normalizeRenkoSettings, normalizeLineBreakSettings, defaultRenkoSettings, roundBoxSize, normalizeDerivedBlob,
    legacyRenkoSettings, renkoBoxKeysEqual, restoreDerivedState, withAutoRenkoBox, splitAutoRenkoBox,
} from '../src/series/derived/derived-settings';
import { normalizeChartStyleState, STYLE_SCHEMA } from '../src/renderers/chart-style-state';
import { createDerivedRenderer, RenkoRenderer, LineBreakRenderer } from '../src/renderers/derived-renderers';
import { isBarColorTarget } from '../src/renderers/chart-style-helpers';

let passed = 0;
function test(name: string, fn: () => void): void {
    try { fn(); passed++; console.log('ok   - ' + name); } catch (e) { console.log('FAIL - ' + name); console.log(e); process.exitCode = 1; }
}

const T0 = 1_700_000_000_000; // ms, far in the past (never forming)
const MIN = 60_000;
function walk(n: number, seed = 3): BarData[] {
    let s = seed; const r = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
    let p = 100; const out: BarData[] = [];
    for (let i = 0; i < n; i++) {
        const o = p; p += (r() - 0.5) * 4; const c = p;
        out.push({ time: (T0 + i * MIN) as any, open: o, high: Math.max(o, c) + r(), low: Math.min(o, c) - r(), close: c, volume: 10 });
    }
    return out;
}

test('Renko: display bars are bricks, isOneToOne false, sourceIndexOf from srcIndex', () => {
    const s = new DerivedBarSeries('renko', {}, { boxMethod: 'traditional', boxSize: 1 });
    const bars = walk(300);
    s.setData(bars);
    assert.equal(s.isOneToOne, false);
    assert.equal(s.data.length, 300);
    assert.ok(s.displayData.length > 20);
    assert.notEqual(s.displayData.length, s.data.length);
    for (let i = 0; i < s.displayData.length; i += 7) {
        const src = s.sourceIndexOf(i);
        assert.ok(src >= 0 && src < 300);
        assert.ok(Math.abs((s.displayData[i].time as number) - (bars[src].time as number)) < 1000, 'brick time = source time + k ms');
        assert.equal(s.firstBrickOfSource(src) <= i, true);
    }
    // times strictly increasing
    for (let i = 1; i < s.displayData.length; i++) assert.ok(s.displayData[i].time > s.displayData[i - 1].time);
});

test('derivedVersion bumps on recompute only; memo skips unchanged data', () => {
    const s = new DerivedBarSeries('renko', {}, { boxMethod: 'traditional', boxSize: 1 });
    s.setData(walk(100));
    const v = s.derivedVersion;
    s.syncDerived(); s.syncDerived();
    assert.equal(s.derivedVersion, v);
    const d = s.data as BarData[];
    d[d.length - 1] = { ...d[d.length - 1], close: d[d.length - 1].close + 5, high: d[d.length - 1].high + 5 };
    s.syncDerived();
    assert.ok(s.derivedVersion > v);
});

test('ATR box is frozen across ticks and appends, re-frozen on settings / context / new first time', () => {
    const s = new DerivedBarSeries('renko', {}, { boxMethod: 'atr', atrLength: 14 });
    const bars = walk(400);
    s.setData(bars);
    const box = s.boxSize;
    assert.ok(box > 0);
    const d = s.data as BarData[];
    // volatile tick + appended bars: the ATR of the data would change, the box must not
    d[d.length - 1] = { ...d[d.length - 1], high: d[d.length - 1].high + 50, close: d[d.length - 1].close + 30 };
    for (let i = 0; i < 20; i++) d.push({ ...d[d.length - 1], time: (d[d.length - 1].time as number) + MIN, open: 100 + i * 9, high: 200 + i * 9, low: 50, close: 100 + i * 9 });
    s.syncDerived();
    assert.equal(s.boxSize, box);
    // prepend keeps the box
    s.beginPrepend();
    s.setData([{ ...bars[0], time: (T0 - 100 * MIN) as any, high: 400, low: 1 }, ...d]);
    assert.equal(s.boxSize, box);
    // a new dataset (different first time) re-freezes
    s.setData(walk(400, 9).map((b) => ({ ...b, time: ((b.time as number) + 7 * 86400000) as any, high: b.high + 3 })));
    assert.notEqual(s.boxSize, box);
    // settings change re-freezes
    const b2 = s.boxSize;
    s.applyDerivedSettings({ boxMethod: 'atr', atrLength: 5 });
    assert.notEqual(s.boxSize, b2);
    // context change re-freezes (data changed meanwhile so the new frozen value differs)
    s.setContext('X|1m', MIN);
    const b3 = s.boxSize;
    const dd = s.data as BarData[];
    for (let i = 0; i < 30; i++) dd[dd.length - 1 - i] = { ...dd[dd.length - 1 - i], high: dd[dd.length - 1 - i].high + 40 };
    s.syncDerived();
    assert.equal(s.boxSize, b3, 'same context: still frozen');
    s.setContext('Y|1m', MIN);
    assert.notEqual(s.boxSize, b3, 'new context: re-frozen');
});

test('percentage box is frozen on the last close at freeze time', () => {
    const s = new DerivedBarSeries('renko', {}, { boxMethod: 'percentage', percent: 1 });
    const bars = walk(200);
    s.setData(bars);
    const box = s.boxSize;
    assert.ok(Math.abs(box - bars[199].close * 0.01) < 1e-9);
    const d = s.data as BarData[];
    d.push({ ...d[199], time: (d[199].time as number) + MIN, close: 500, high: 500, open: 500, low: 500 });
    s.syncDerived();
    assert.equal(s.boxSize, box);
});

test('forming flag: provisional bricks only when the last source bar is still forming', () => {
    const s = new DerivedBarSeries('line-break', {}, undefined, { lines: 3 });
    const now = Date.now();
    const tf = 5 * MIN;
    const bars: BarData[] = [];
    let p = 100;
    for (let i = 0; i < 30; i++) { p += i % 2 ? -0.5 : 1.5; bars.push({ time: (now - (30 - i) * tf + 1000) as any, open: p, high: p, low: p, close: p, volume: 1 }); }
    // last bar started within the current timeframe window
    bars[bars.length - 1] = { ...bars[bars.length - 1], time: (now - 1000) as any, close: 120, high: 120, open: 120, low: 120 };
    s.setContext('A|B|5m', tf);
    s.setData(bars);
    const last = s.displayData[s.displayData.length - 1] as any;
    assert.equal(last.srcIndex, 29);
    assert.equal(!!last.provisional, true);
    assert.equal(!!(s.displayData[0] as any).provisional, false);
    const s2 = new DerivedBarSeries('line-break', {}, undefined, { lines: 3 });
    s2.setContext('A|B|5m', tf);
    s2.setData(bars.map((b) => ({ ...b, time: ((b.time as number) - 10 * tf) as any })));
    assert.equal(!!(s2.displayData[s2.displayData.length - 1] as any).provisional, false);
});

test('Line Break series: lines, no box size', () => {
    const s = new DerivedBarSeries('line-break', {}, undefined, { lines: 3 });
    s.setData(walk(300));
    assert.ok(s.displayData.length > 10);
    assert.equal(s.lineBreakSettings.lines, 3);
    assert.equal(s.isOneToOne, false);
    assert.equal(s.sourceIndexOf(0), (s.displayData[0] as any).srcIndex);
});

test('invalid box size gives no bricks and an error, price range uses brick high/low', () => {
    const s = new DerivedBarSeries('renko', {}, { boxMethod: 'atr', atrLength: 14 });
    s.setData(walk(1));
    assert.equal(s.displayData.length, 0);
    assert.equal(s.error, 'invalid-box-size');
    const t = new DerivedBarSeries('renko', {}, { boxMethod: 'traditional', boxSize: 2 });
    t.setData(walk(200));
    const r = t.getPriceRange(0, t.displayData.length - 1)!;
    const hs = t.displayData.map((b) => b.high), ls = t.displayData.map((b) => b.low);
    assert.equal(r.max, Math.max(...hs));
    assert.equal(r.min, Math.min(...ls));
});

test('settings normalisation (renko)', () => {
    assert.deepEqual(normalizeRenkoSettings(undefined), defaultRenkoSettings());
    assert.equal(defaultRenkoSettings().boxMethod, 'traditional'); // new charts: Traditional, auto nice box
    const n = normalizeRenkoSettings({ boxMethod: 'bogus', boxSize: -3, atrLength: 1, percent: 99, source: 'x', reversal: 50, wicks: 'yes' });
    assert.equal(n.boxMethod, 'atr');
    assert.equal(n.boxSize, undefined);
    assert.equal(n.atrLength, 2);
    assert.equal(n.percent, 50);
    assert.equal(n.source, 'close');
    assert.equal(n.reversal, 10);
    assert.equal(n.wicks, false);
    assert.equal(normalizeRenkoSettings({ atrLength: 999 }).atrLength, 200);
    assert.equal(normalizeRenkoSettings({ percent: 0.001 }).percent, 0.01);
    assert.equal(normalizeRenkoSettings({ reversal: 0 }).reversal, 1);
    assert.equal(normalizeRenkoSettings({ boxMethod: 'traditional', boxSize: 2.5 }).boxSize, 2.5);
    assert.equal(normalizeRenkoSettings({ boxMethod: 'percentage', percent: NaN }).percent, undefined);
    assert.equal(normalizeRenkoSettings({ source: 'hl', wicks: true }).wicks, true);
});

test('settings normalisation (line break) and persisted state', () => {
    assert.equal(normalizeLineBreakSettings({}).lines, 3);
    assert.equal(normalizeLineBreakSettings({ lines: 0 }).lines, 1);
    assert.equal(normalizeLineBreakSettings({ lines: 99 }).lines, 10);
    assert.equal(normalizeLineBreakSettings({ lines: 'x' }).lines, 3);
    const st = normalizeChartStyleState({ type: 'renko', derived: { renko: { boxMethod: 'traditional', boxSize: 4, atrLength: 1 }, lineBreak: { lines: 5 }, other: { a: 1 } } });
    assert.equal(st.type, 'renko');
    const d = st.derived as any;
    assert.equal(d.renko.boxSize, 4);
    assert.equal(d.renko.atrLength, 2);
    assert.equal(d.lineBreak.lines, 5);
    assert.deepEqual(d.other, { a: 1 });
    assert.equal(normalizeChartStyleState({ type: 'line-break' }).type, 'line-break');
    assert.deepEqual(normalizeDerivedBlob({ x: 1 }), { x: 1 });
    // JSON round trip is stable
    assert.deepEqual(normalizeChartStyleState(JSON.parse(JSON.stringify(st))), st);
    assert.ok(STYLE_SCHEMA['renko'].upColor && STYLE_SCHEMA['line-break'].borderVisible);
});

test('roundBoxSize', () => {
    assert.equal(roundBoxSize(1.2345, 2), 1.23);
    assert.equal(roundBoxSize(0.00042, 5), 0.00042);
    assert.equal(roundBoxSize(12.3456, null), 12);
    assert.ok(Number.isNaN(roundBoxSize(NaN, 2)));
    assert.equal(roundBoxSize(0.001, 2), 0.00100 === 0 ? 0 : Number((0.001).toPrecision(2))); // rounds to 0 at 2 dp: falls back to 2 significant digits
});

test('renderers: barColor interface and kind', () => {
    const r = new DerivedBarSeries('renko');
    const l = new DerivedBarSeries('line-break');
    assert.ok(createDerivedRenderer(r) instanceof RenkoRenderer);
    assert.ok(createDerivedRenderer(l) instanceof LineBreakRenderer);
    assert.ok(isBarColorTarget(createDerivedRenderer(r)));
    assert.ok(isBarColorTarget(createDerivedRenderer(l)));
});

test('renderer draws provisional bricks at reduced alpha and restores it', () => {
    const s = new DerivedBarSeries('renko', {}, { boxMethod: 'traditional', boxSize: 1 });
    const alphas: number[] = [];
    const ctx: any = { globalAlpha: 1, fillStyle: '', fillRect() { alphas.push(ctx.globalAlpha); } };
    const bar = (provisional: boolean, x: number) => ({ index: 0, x, data: { time: 1, open: 10, high: 11, low: 10, close: 11, srcIndex: 0, srcTime: 1, dir: 1, provisional }, openY: 20, closeY: 10, highY: 10, lowY: 20 });
    createDerivedRenderer(s).draw({ context: ctx, horizontalPixelRatio: 1, verticalPixelRatio: 1 }, [bar(false, 10), bar(true, 30)] as any, '#000', 12);
    assert.ok(alphas.includes(1) && alphas.some((a) => a < 1));
    assert.equal(ctx.globalAlpha, 1);
});

test('variant keys: round trip through the chart style state, only valid keys survive', () => {
    const renko = {
        boxMethod: 'log', percent: 0.5, source: 'hl', reversal: 3, style: 'custom', trendOffset: 25, reversalOffset: 40,
        uniTrendTicks: 12, uniReversalTicks: 24, uniOpenTicks: 2, atrTiming: 'rolling', rounding: 'nice', anchor: 'first',
        wickMode: 'counter', openMode: 'real', hlOrder: 'candle', bogus: 1,
    };
    const st = normalizeChartStyleState({ type: 'renko', derived: { renko } });
    const r = (st.derived as any).renko;
    assert.equal(r.bogus, undefined);
    const { bogus: _b, ...expected } = renko;
    assert.deepEqual(r, { ...expected, atrLength: 14, wicks: true }); // legacy base keys fill in; wicks follows wickMode !== 'off'
    assert.deepEqual(normalizeChartStyleState(JSON.parse(JSON.stringify(st))), st);
    const bad = normalizeRenkoSettings({ boxMethod: 'atr', style: 'nope', trendOffset: 500, atrTiming: 'x', openMode: 3, uniTrendTicks: 'a' });
    assert.equal(bad.style, undefined);
    assert.equal(bad.trendOffset, 99);
    assert.equal(bad.atrTiming, undefined);
    assert.equal(bad.openMode, undefined);
    assert.equal(bad.uniTrendTicks, undefined);
});

test('variant keys: a patch on a legacy blob adds only that key (nothing else leaks in)', () => {
    const legacy = legacyRenkoSettings();
    const patched = normalizeRenkoSettings({ ...legacy, rounding: 'nice' });
    assert.deepEqual(patched, { ...legacy, rounding: 'nice' });
    const cleared = normalizeRenkoSettings({ ...defaultRenkoSettings(), boxSize: undefined });
    assert.equal('boxSize' in cleared, false); // an emptied box field = auto
});

test('old layout: Renko without a saved renko object restores as legacy ATR 14', () => {
    const d = restoreDerivedState('renko', undefined) as any;
    assert.deepEqual(d.renko, legacyRenkoSettings());
    assert.equal(d.renko.boxMethod, 'atr');
    assert.equal(d.renko.style, undefined);
    const keep = restoreDerivedState('renko', { lineBreak: { lines: 4 } }) as any;
    assert.deepEqual(keep.lineBreak, { lines: 4 });
    assert.deepEqual(keep.renko, legacyRenkoSettings());
    const saved = { renko: { boxMethod: 'traditional', boxSize: 2 } };
    assert.equal(restoreDerivedState('renko', saved), saved);             // a saved object is untouched
    assert.equal(restoreDerivedState('candles', undefined), undefined);   // other chart types: nothing added
    // and the series built from it behaves like the old layout: ATR box, no variant keys in the signature
    const s = new DerivedBarSeries('renko', {}, d.renko);
    assert.equal(s.signature, 'renko:atr/14/close/2/0');
    assert.equal(new DerivedBarSeries('renko').renkoSettings.boxMethod, 'traditional'); // a new chart gets the new default
});

test('auto box persistence: stored with its context key, once per context, user box untouched', () => {
    const KA = 'BTCUSDT|binance|1h';
    const KB = 'ETHUSDT|binance|1h';
    const s = new DerivedBarSeries('renko', {}, defaultRenkoSettings());
    s.setContext(KA, 3_600_000);
    s.setData(walk(300));
    assert.ok(s.boxSize > 0);
    assert.equal(s.contextKey, KA);
    const first = withAutoRenkoBox(undefined, s.renkoSettings, s.boxSize, s.contextKey) as any;
    assert.equal(first.renko.boxSize, s.boxSize);
    assert.equal(first.renko.boxMethod, 'traditional');
    assert.equal(first.autoBoxKey, KA);
    // same context: not written again, a different resolved box does not replace it
    assert.equal(withAutoRenkoBox(first, s.renkoSettings, s.boxSize * 2, KA), null);
    // another symbol / timeframe: re-derived box + key replace the stored auto box
    const other = withAutoRenkoBox(first, s.renkoSettings, 42, KB) as any;
    assert.equal(other.renko.boxSize, 42);
    assert.equal(other.autoBoxKey, KB);
    // a user-typed box (boxSize without autoBoxKey) stays, in any context
    const user = { renko: { ...defaultRenkoSettings(), boxSize: 7 } };
    assert.equal(withAutoRenkoBox(user, s.renkoSettings, 3, KA), null);
    assert.equal(withAutoRenkoBox(user, s.renkoSettings, 3, KB), null);
    // a series that already has an explicit box is not touched; not for ATR, UniRenko, invalid box or key
    assert.equal(withAutoRenkoBox(first, { ...s.renkoSettings, boxSize: 5 }, 3, KB), null);
    assert.equal(withAutoRenkoBox(undefined, legacyRenkoSettings(), 3, KA), null);
    assert.equal(withAutoRenkoBox(undefined, { ...defaultRenkoSettings(), style: 'unirenko' }, 3, KA), null);
    assert.equal(withAutoRenkoBox(undefined, defaultRenkoSettings(), NaN, KA), null);
    assert.equal(withAutoRenkoBox(undefined, defaultRenkoSettings(), 3, ''), null);
    assert.deepEqual((withAutoRenkoBox({ lineBreak: { lines: 2 } }, defaultRenkoSettings(), 3, KA) as any).lineBreak, { lines: 2 });
    // restore: the stored auto box seeds a fresh auto series
    const sp = splitAutoRenkoBox(first);
    assert.equal((sp.renko as any).boxSize, undefined);
    assert.deepEqual(sp.seed, { box: s.boxSize, key: KA });
    assert.equal(splitAutoRenkoBox(user).seed, null);                       // user box: kept in the settings
    assert.equal((splitAutoRenkoBox(user).renko as any).boxSize, 7);
    const data = walk(300);
    const same = new DerivedBarSeries('renko', {}, sp.renko);
    same.setContext(KA, 3_600_000);
    same.seedAutoBox(sp.seed!.box, sp.seed!.key);
    same.setData(data);
    assert.equal(same.boxSize, s.boxSize);                                  // same context: same box, same bricks
    assert.equal(same.displayData.length, s.displayData.length);
    assert.equal(same.renkoSettings.boxSize, undefined);                    // still auto (dialog shows the resolved box)
    // another symbol: the seed is ignored, the box is derived again from the new data
    const scaled = data.map((b) => ({ ...b, open: b.open * 10, high: b.high * 10, low: b.low * 10, close: b.close * 10 }));
    const diff = new DerivedBarSeries('renko', {}, sp.renko);
    diff.setContext(KB, 3_600_000);
    diff.seedAutoBox(sp.seed!.box, sp.seed!.key);
    diff.setData(scaled);
    assert.notEqual(diff.boxSize, s.boxSize);
    assert.ok(Math.abs(diff.boxSize / s.boxSize - 10) < 3);
    // a symbol change on a live seeded series re-derives too
    same.setContext(KB, 3_600_000);
    same.setData(scaled);
    assert.equal(same.boxSize, diff.boxSize);
    // new settings drop the seed
    same.setContext(KA, 3_600_000);
    same.setData(data);
    same.applyDerivedSettings({ ...defaultRenkoSettings() });
    assert.ok(same.boxSize > 0);
});

test('UniRenko without a price tick: invalid-box-size error, empty bricks', () => {
    const s = new DerivedBarSeries('renko', {}, { ...defaultRenkoSettings(), style: 'unirenko' });
    const r2 = (x: number) => Math.round(x * 100) / 100;
    s.setData(walk(300).map((b) => ({ ...b, open: r2(b.open), high: r2(b.high), low: r2(b.low), close: r2(b.close) })));
    assert.equal(s.pricePrecision, 2);
    assert.ok(s.displayData.length > 0, 'with data the tick is known');
    const fresh = new DerivedBarSeries('renko', {}, { ...defaultRenkoSettings(), style: 'unirenko' });
    fresh.setData([]);
    assert.equal(fresh.pricePrecision, null);
    assert.equal(fresh.error, 'invalid-box-size');
    s.setData([]);
    s.setContext('other|ctx|1h', 3_600_000);
    s.setData([]);
    assert.equal(s.pricePrecision, null);
    assert.equal(s.error, 'invalid-box-size');
    assert.equal(s.displayData.length, 0);
});

test('real open: realOpenY reaches the renderer and the body runs from it to the close', () => {
    const s = new DerivedBarSeries('renko', {}, { ...defaultRenkoSettings(), boxSize: 1, openMode: 'real' });
    s.setData(walk(200));
    const reals = s.displayData.filter((b) => typeof (b as any).realOpen === 'number');
    assert.ok(reals.length > 10);
    const coords = s.calculateCoordinates({ indexToCoordinate: (i: number) => i * 10 } as any, { priceToCoordinate: (p: number) => 1000 - p * 10 } as any, 0, 5);
    assert.equal(coords[1].realOpenY, 1000 - (s.displayData[1] as any).realOpen * 10);
    // renderer: bar 1 open 10 -> brick close 11, real open 10.5; px: y = 1000 - 10 p
    const rects: Array<[number, number, number, number]> = [];
    const ctx: any = { globalAlpha: 1, fillStyle: '', fillRect(x: number, y: number, w: number, h: number) { rects.push([x, y, w, h]); } };
    const mk = (extra: object) => ({ index: 0, x: 50, data: { time: 1, open: 10, high: 11, low: 10, close: 11, srcIndex: 0, srcTime: 1, dir: 1 }, openY: 900, closeY: 890, highY: 890, lowY: 900, ...extra });
    const draw = (series: DerivedBarSeries, bar: object) => { rects.length = 0; createDerivedRenderer(series).draw({ context: ctx, horizontalPixelRatio: 1, verticalPixelRatio: 1 }, [bar] as any, '#000', 12); return rects.filter((r) => r[2] > 3)[0]; };
    const body = draw(s, mk({ realOpenY: 895 })); // real open between open and close
    assert.equal(body[1], 890);
    assert.equal(body[3], 5);
    const bodyDown = draw(s, mk({ realOpenY: 880, highY: 880 })); // real open above the close, inside the wick range
    assert.equal(bodyDown[1], 880);
    assert.equal(bodyDown[3], 10);
    const clamped = draw(s, mk({ realOpenY: 850 })); // real open beyond the brick's [low, high]: clamped to the high (autoscale range)
    assert.equal(clamped[1], 890);
    assert.equal(clamped[3], 1);                              // clamped onto the close: minimal body, nothing above the scaled range
    const plain = new DerivedBarSeries('renko', {}, { ...defaultRenkoSettings(), boxSize: 1 }); // openMode 'renko': realOpenY ignored
    const b2 = draw(plain, mk({ realOpenY: 880 }));
    assert.equal(b2[1], 890);
    assert.equal(b2[3], 10);
});

const scaleBars = (bars: BarData[], f: number): BarData[] => bars.map((b) => ({ ...b, open: b.open * f, high: b.high * f, low: b.low * f, close: b.close * f }));

test('seeding the persisted auto box does not recompute; the stored box survives re-freezes of the same context', () => {
    const K = 'BTCUSDT|binance|1h';
    const data = walk(300);
    const s = new DerivedBarSeries('renko', {}, defaultRenkoSettings());
    s.setContext(K, 3_600_000);
    s.setData(data);
    const box = s.boxSize;
    const v = s.derivedVersion;
    s.seedAutoBox(box, K);
    assert.equal(s.derivedVersion, v);                       // the live series already holds this box: no rebuild
    // a later re-freeze (replay start / stop) in the same context reuses the stored box, not the current price
    s.setReplayFreeze(scaleBars(data, 10), 299);
    assert.equal(s.boxSize, box);
    s.setReplayFreeze(null);
    s.setData(scaleBars(data, 10).map((b, i) => ({ ...b, time: (T0 + (i + 5000) * MIN) as any }))); // new dataset: frozen box dropped
    assert.equal(s.boxSize, box);                            // seed of this context still applies
    s.setContext('ETHUSDT|binance|1h', 3_600_000);
    assert.notEqual(s.boxSize, box);                         // another context: derived again
});

test('dialog edits: box-neutral keys keep the frozen box, box-relevant keys re-freeze', () => {
    const data = walk(300);
    const s = new DerivedBarSeries('renko', {}, defaultRenkoSettings());
    s.setData(data);
    const box = s.boxSize;
    s.setData(scaleBars(data, 10));                           // same first time: the box stays frozen while the price moved
    assert.equal(s.boxSize, box);
    s.applyDerivedSettings({ ...defaultRenkoSettings(), wickMode: 'full', openMode: 'real', reversal: 3, anchor: 'first' });
    assert.equal(s.boxSize, box);                            // wicks / open / reversal / anchor: same box
    s.applyDerivedSettings({ ...defaultRenkoSettings(), wickMode: 'full', openMode: 'real', reversal: 3, anchor: 'first' });
    assert.equal(s.boxSize, box);                            // unchanged settings: same
    s.applyDerivedSettings({ ...defaultRenkoSettings(), rounding: 'nice' });
    assert.notEqual(s.boxSize, box);                         // rounding is box-relevant: re-frozen from the current price
    assert.equal(renkoBoxKeysEqual(defaultRenkoSettings(), { ...defaultRenkoSettings(), wickMode: 'full', hlOrder: 'candle' }), true);
    assert.equal(renkoBoxKeysEqual(defaultRenkoSettings(), { ...defaultRenkoSettings(), boxSize: 3 }), false);
});

test('replay pins the normal chart box at replay start (ATR last, auto); later bars never change it', () => {
    for (const settings of [defaultRenkoSettings(), { ...legacyRenkoSettings() }]) {
        const data = walk(400);
        const s = new DerivedBarSeries('renko', {}, settings);
        s.setContext('X|y|1h', 3_600_000);
        s.setData(data);
        const normal = s.boxSize;
        const grown = [...data, ...scaleBars(walk(200, 9), 5).map((b, i) => ({ ...b, time: (T0 + (400 + i) * MIN) as any }))];
        s.setReplayFreeze(data, 399);                         // replay start
        s.setData(data.slice(0, 120));
        assert.equal(s.boxSize, normal);
        s.setReplayFreeze(grown, grown.length - 1);           // buffer grew (live bar ingested) + a full present
        s.setData(data.slice(0, 150));
        assert.equal(s.boxSize, normal, 'pinned, not recomputed from the grown buffer');
        s.setReplayFreeze(grown, 200);                        // start moved
        assert.equal(s.boxSize, normal);
        s.setReplayFreeze(null);                              // stop: normal derivation again
        s.setData(data);
        assert.equal(s.boxSize, normal);
    }
});

test('UniRenko tick: frozen per context, a later bar with more decimals does not change it; host override wins', () => {
    const r2 = (x: number) => Math.round(x * 100) / 100;
    const two = walk(200).map((b) => ({ ...b, open: r2(b.open), high: r2(b.high), low: r2(b.low), close: r2(b.close) }));
    const uni = { ...defaultRenkoSettings(), style: 'unirenko', uniTrendTicks: 50, uniReversalTicks: 100, uniOpenTicks: 0 };
    const s = new DerivedBarSeries('renko', {}, uni);
    s.setContext('A|x|1h', 3_600_000);
    s.setData(two);
    assert.equal(s.pricePrecision, 2);
    assert.ok(Math.abs(s.boxSize - 0.5) < 1e-9);             // 50 ticks of 0.01
    const withNoise = [...two, { ...two[199], time: (T0 + 200 * MIN) as any, close: 100.123456, high: 100.123456 }];
    s.setData(withNoise);
    assert.equal(s.pricePrecision, 6);
    assert.ok(Math.abs(s.boxSize - 0.5) < 1e-9, 'tick stays 0.01 inside the context');
    s.setContext('B|x|1h', 3_600_000);                        // a new context re-estimates
    s.setData(withNoise);
    assert.ok(Math.abs(s.boxSize - 50e-6) < 1e-9);
    s.setPrecisionOverride(3);                                // host precision wins
    assert.ok(Math.abs(s.boxSize - 0.05) < 1e-9);
});

test('Renko: invalid (NaN) first price is skipped, valid data unchanged', () => {
    const data = walk(200);
    const st = { ...defaultRenkoSettings(), boxSize: 1 };
    const ref = deriveRenko(data, st, {});
    const bad: BarData = { time: (T0 - MIN) as any, open: NaN, high: NaN, low: NaN, close: NaN, volume: 1 };
    const withBad = deriveRenko([bad, ...data], st, {});
    assert.ok(ref.bricks.length > 10);
    assert.equal(withBad.error, undefined);
    assert.deepEqual(withBad.bricks.map((b) => [b.open, b.close]), ref.bricks.map((b) => [b.open, b.close]));
    const hl = deriveRenko([bad, ...data], { ...st, source: 'hl' }, {});
    assert.ok(hl.bricks.length > 10);
});

test('normalizeDerivedBlob: a junk renko value restores as legacy', () => {
    assert.deepEqual((normalizeDerivedBlob({ renko: 'x' }) as any).renko, legacyRenkoSettings());
    assert.deepEqual((normalizeDerivedBlob({ renko: null }) as any).renko, legacyRenkoSettings());
});

console.log(`${passed} passed`);

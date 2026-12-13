// Tests for DerivedBarSeries (Renko / Line Break main series) and the derived settings. Run: node scripts/run-derived-bar-series-test.mjs
import assert from 'node:assert/strict';
import { DerivedBarSeries } from '../src/series/derived-bar-series';
import { BarData } from '../src/model/data';
import {
    normalizeRenkoSettings, normalizeLineBreakSettings, defaultRenkoSettings, roundBoxSize, normalizeDerivedBlob,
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
    const s = new DerivedBarSeries('renko', {}, { boxMethod: 'traditional' });
    s.setData(walk(50));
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

console.log(`${passed} passed`);

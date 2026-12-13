// Tests for the display-data layer (Series.displayData / syncDerived / sourceIndexOf). Run: node scripts/run-display-data-test.mjs
import assert from 'node:assert/strict';
import { HeikenAshiSeries } from '../src/series/heiken-ashi-series';
import { CandlestickSeries } from '../src/model/candlestick-series';
import { LineSeries } from '../src/model/line-series';
import { BarData } from '../src/model/data';

let passed = 0;
function test(name: string, fn: () => void): void {
    try { fn(); passed++; console.log('ok   - ' + name); } catch (e) { console.log('FAIL - ' + name); console.log(e); process.exitCode = 1; }
}

const bar = (t: number, o: number, h: number, l: number, c: number): BarData => ({ time: t as any, open: o, high: h, low: l, close: c, volume: 1 });
const raw = () => [bar(1, 10, 12, 9, 11), bar(2, 11, 13, 10, 12), bar(3, 12, 14, 11, 13)];
const mkHa = () => new HeikenAshiSeries({} as any);
/** Reference: full HA computation */
function refHa(d: BarData[]): BarData[] {
    const out: BarData[] = [];
    d.forEach((b, i) => {
        const c = (b.open + b.high + b.low + b.close) / 4;
        const o = i === 0 ? (b.open + b.close) / 2 : (out[i - 1].open + out[i - 1].close) / 2;
        out.push({ time: b.time, open: o, high: i === 0 ? b.high : Math.max(b.high, o, c), low: i === 0 ? b.low : Math.min(b.low, o, c), close: c, volume: b.volume });
    });
    return out;
}

test('normal series: displayData is the raw data, sourceIndexOf identity, syncDerived no-op', () => {
    const s = new CandlestickSeries();
    s.setData(raw());
    assert.equal(s.displayData, s.data);
    assert.equal(s.sourceIndexOf(2), 2);
    s.syncDerived();
    assert.equal(s.displayData.length, 3);
    const l = new LineSeries();
    l.setData([{ time: 1 as any, value: 1 }]);
    assert.equal(l.displayData, l.data);
});

test('HA setData matches the reference', () => {
    const s = mkHa();
    s.setData(raw());
    assert.deepEqual(s.displayData, refHa(raw()));
    assert.equal(s.sourceIndexOf(1), 1);
});

test('HA syncDerived after in-place mutation updates the last bar', () => {
    const s = mkHa();
    s.setData(raw());
    const d = s.data as BarData[];
    d[2] = bar(3, 12, 20, 11, 19);
    s.syncDerived();
    assert.deepEqual(s.displayData, refHa(d));
});

test('HA syncDerived after in-place push appends new bars', () => {
    const s = mkHa();
    s.setData(raw());
    const d = s.data as BarData[];
    d.push(bar(4, 13, 15, 12, 14), bar(5, 14, 16, 13, 12));
    s.syncDerived();
    assert.equal(s.displayData.length, 5);
    assert.deepEqual(s.displayData, refHa(d));
});

test('HA memo: no recompute when nothing changed, recompute when the last bar changes', () => {
    const s = mkHa();
    s.setData(raw());
    const first = s.displayData[2];
    s.syncDerived();
    assert.equal(s.displayData[2], first, 'same object: untouched');
    (s.data as BarData[])[2] = bar(3, 12, 14, 11, 13.5);
    s.syncDerived();
    assert.notEqual(s.displayData[2], first);
    const again = s.displayData[2];
    s.syncDerived();
    assert.equal(s.displayData[2], again);
});

test('HA invalidateDerived(from) + truncation (replay tail)', () => {
    const s = mkHa();
    s.setData(raw());
    const d = s.data as BarData[];
    d.length = 1;
    d.push(bar(2, 11, 15, 10, 14));
    s.invalidateDerived(1);
    s.syncDerived();
    assert.deepEqual(s.displayData, refHa(d));
    d.length = 0;
    s.syncDerived();
    assert.equal(s.displayData.length, 0);
});

test('HA displayData getter syncs lazily (no explicit syncDerived)', () => {
    const s = mkHa();
    s.setData(raw());
    (s.data as BarData[]).push(bar(4, 13, 15, 12, 14));
    assert.equal(s.displayData.length, 4);
});

test('HA getPriceRange uses HA bars', () => {
    const s = mkHa();
    s.setData(raw());
    const r = s.getPriceRange(0, 2)!;
    const ha = refHa(raw());
    assert.equal(r.max, Math.max(...ha.map(b => b.high)));
    assert.equal(r.min, Math.min(...ha.map(b => b.low)));
});

test('HA mid-bar revision (same length, same last bar) recomputes after invalidateDerived(i)', () => {
    const s = mkHa();
    s.setData(raw());
    const before = s.displayData[2].open;
    (s.data as BarData[])[1] = bar(2, 11, 30, 5, 6); // revised mid bar; last bar untouched
    s.syncDerived();
    assert.equal(s.displayData[2].open, before, 'memo cannot see a mid-bar change');
    s.invalidateDerived(1);
    s.syncDerived();
    assert.deepEqual(s.displayData, refHa(s.data as BarData[]));
});

test('HA updateData on a middle bar and an insert recompute', () => {
    const s = mkHa();
    s.setData(raw());
    s.updateData(bar(2, 11, 30, 5, 6));
    assert.deepEqual(s.displayData, refHa(s.data as BarData[]));
    s.updateData(bar(2.5, 7, 9, 6, 8)); // sorted insert in the middle
    assert.equal(s.data.length, 4);
    assert.deepEqual(s.displayData, refHa(s.data as BarData[]));
    s.updateData(bar(5, 1, 2, 0.5, 1.5)); // append
    assert.deepEqual(s.displayData, refHa(s.data as BarData[]));
    s.updateData(bar(5, 1, 3, 0.5, 2)); // last-bar replace
    assert.deepEqual(s.displayData, refHa(s.data as BarData[]));
});

test('HA prepend (setData with older bars) recomputes everything', () => {
    const s = mkHa();
    s.setData(raw());
    const merged = [bar(-1, 5, 6, 4, 5.5), bar(0, 5.5, 7, 5, 6), ...raw()];
    s.setData(merged);
    assert.equal(s.displayData.length, 5);
    assert.deepEqual(s.displayData, refHa(merged));
});

test('isOneToOne and derivedVersion', () => {
    assert.equal(new CandlestickSeries().isOneToOne, true);
    const s = mkHa();
    assert.equal(s.isOneToOne, true);
    assert.equal(new CandlestickSeries().derivedVersion, 0);
    s.setData(raw());
    const v = s.derivedVersion;
    assert.equal(s.derivedVersion, v, 'no recompute, no bump');
    s.updateData(bar(3, 12, 14, 11, 13.5));
    assert.ok(s.derivedVersion > v);
});

console.log(`${passed} passed`);

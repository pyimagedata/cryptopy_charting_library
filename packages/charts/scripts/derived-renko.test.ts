// Tests for Renko derivation. Run: node scripts/run-derived-renko-test.mjs
import assert from 'node:assert/strict';
import { deriveRenko, type RenkoSettings } from '../src/series/derived/renko';
import { wilderAtr, frozenAtr } from '../src/series/derived/atr';
import { checkPrefixConsistency } from '../src/series/derived/prefix-check';
import type { BarData } from '../src/model/data';
import fx from './fixtures/derived-renko.json';

let passed = 0;
function test(name: string, fn: () => void): void {
    try { fn(); passed++; console.log('ok   - ' + name); } catch (e) { console.log('FAIL - ' + name); console.log(e); process.exitCode = 1; }
}

const T0 = 1_700_000_000; // seconds
function mk(spec: Array<number | number[]>): BarData[] {
    return spec.map((s, i) => {
        const [o, h, l, c] = typeof s === 'number' ? [s, s, s, s] : s;
        return { time: T0 + 60 * i, open: o, high: h, low: l, close: c, volume: (i + 1) * 10 };
    });
}
function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
function walk(n: number, seed: number, start = 1000, step = 3): BarData[] {
    const r = rng(seed);
    const out: BarData[] = [];
    let p = start;
    for (let i = 0; i < n; i++) {
        const o = p;
        const c = o + (r() - 0.5) * 2 * step;
        const h = Math.max(o, c) + r() * step * 0.5;
        const l = Math.min(o, c) - r() * step * 0.5;
        out.push({ time: T0 + 60 * i, open: o, high: h, low: l, close: c, volume: 1 + Math.floor(r() * 100) });
        p = c;
    }
    return out;
}
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

for (const cs of fx.cases as any[]) {
    test('fixture: ' + cs.name, () => {
        const bars = mk(cs.bars);
        const r = deriveRenko(bars, cs.settings as RenkoSettings, cs.opts ?? {});
        assert.equal(r.error, undefined);
        const got = r.bricks.map((b) => [b.open, b.close, b.srcIndex]);
        assert.equal(got.length, cs.expect.length, JSON.stringify(got));
        cs.expect.forEach((e: number[], i: number) => { near(got[i][0], e[0]); near(got[i][1], e[1]); assert.equal(got[i][2], e[2]); });
        if (cs.box !== undefined) near(r.boxSize, cs.box);
        if (cs.first) assert.deepEqual(Array.from(r.firstBrickOfSrc), cs.first);
        // high/low are max/min of open/close
        for (const b of r.bricks) { assert.equal(b.high, Math.max(b.open, b.close)); assert.equal(b.low, Math.min(b.open, b.close)); }
    });
}

test('wicks: wickHigh/wickLow and high/low include them', () => {
    const w = fx.wicks as any;
    const r = deriveRenko(mk(w.bars), w.settings);
    assert.equal(r.bricks.length, 3);
    r.bricks.forEach((b, i) => {
        assert.equal(b.wickHigh, w.wickHigh[i] ?? undefined);
        assert.equal(b.wickLow, w.wickLow[i] ?? undefined);
        assert.equal(b.high, Math.max(b.open, b.close, b.wickHigh ?? -Infinity));
        assert.equal(b.low, Math.min(b.open, b.close, b.wickLow ?? Infinity));
    });
    const off = deriveRenko(mk(w.bars), { ...w.settings, wicks: false });
    assert.ok(off.bricks.every((b) => b.wickHigh === undefined && b.wickLow === undefined && b.high === Math.max(b.open, b.close)));
});

test('ATR: Wilder values and frozenAtr', () => {
    const a = fx.atr as any;
    const bars = mk(a.bars);
    const v = wilderAtr(bars, a.length);
    a.values.forEach((e: number | null, i: number) => (e === null ? assert.ok(Number.isNaN(v[i])) : near(v[i], e)));
    near(frozenAtr(bars, 2, 2), 2.5);
    near(frozenAtr(bars, 2), 1.75);
    assert.ok(Number.isNaN(frozenAtr(bars, 2, 0)));
});

test('ATR freeze: later bars do not change the box when atrEndIdx is given', () => {
    const bars = mk((fx.atr as any).bars);
    const s: RenkoSettings = { boxMethod: 'atr', atrLength: 2, source: 'close' };
    const more = bars.concat(mk([[13, 40, 1, 20], [20, 50, 2, 30]]).map((b, i) => ({ ...b, time: T0 + 60 * (10 + i) })));
    near(deriveRenko(more, s, { atrEndIdx: 2 }).boxSize, 2.5);
    near(deriveRenko(bars.slice(0, 3), s).boxSize, 2.5);
});

test('box size validation', () => {
    const bars = mk([10, 11, 12]);
    for (const bs of [0, -1, NaN, Infinity]) {
        const r = deriveRenko(bars, { boxMethod: 'traditional', boxSize: bs, source: 'close' });
        assert.equal(r.error, 'invalid-box-size'); assert.equal(r.bricks.length, 0);
    }
    assert.equal(deriveRenko(bars, { boxMethod: 'atr', atrLength: 14, source: 'close' }).error, 'invalid-box-size'); // too few bars
    assert.equal(deriveRenko([], { boxMethod: 'percentage', percent: 1, source: 'close' }).error, 'invalid-box-size');
});

test('tiny box: one source bar with > 1000 bricks is an error', () => {
    const r = deriveRenko(mk([10, 20]), { boxMethod: 'traditional', boxSize: 0.001, source: 'close' });
    assert.equal(r.error, 'box-too-small'); assert.equal(r.bricks.length, 0);
});

test('maxBricks cap sets truncated', () => {
    const bars = mk(Array.from({ length: 50 }, (_, i) => 10 + i));
    const r = deriveRenko(bars, { boxMethod: 'traditional', boxSize: 1, source: 'close' }, { maxBricks: 5 });
    assert.equal(r.bricks.length, 5); assert.equal(r.truncated, true);
    const full = deriveRenko(bars, { boxMethod: 'traditional', boxSize: 1, source: 'close' });
    assert.equal(full.truncated, undefined); assert.equal(full.bricks.length, 49);
    // the NEWEST bricks are kept, firstBrickOfSrc indexes the kept array
    assert.deepEqual(r.bricks.map((b) => b.close), full.bricks.slice(-5).map((b) => b.close));
    assert.equal(r.bricks[4].srcIndex, 49);
    const f = Array.from(r.firstBrickOfSrc);
    f.forEach((v, i) => { if (v >= 0) assert.equal(r.bricks[v].srcIndex, i); });
    assert.equal(f.filter((v) => v >= 0).length, 5);
    assert.equal(f[0], -1);
});

test('replay start inside the first atrLength bars: partial ATR (no NaN), uses only bars <= atrEndIdx', () => {
    const bars = walk(60, 11);
    const s: RenkoSettings = { boxMethod: 'atr', atrLength: 14, source: 'close' };
    const r = deriveRenko(bars.slice(0, 6), s, { atrEndIdx: 5 });
    assert.equal(r.error, undefined);
    assert.ok(r.boxSize > 0);
    // no leak: later bars (even wild ones) cannot change the box
    const wild = bars.map((b, i) => (i > 5 ? { ...b, high: b.high + 500, low: b.low - 500 } : b));
    assert.equal(deriveRenko(wild, s, { atrEndIdx: 5 }).boxSize, deriveRenko(bars, s, { atrEndIdx: 5 }).boxSize);
    // without a replay index the short history still has no ATR
    assert.equal(deriveRenko(bars.slice(0, 6), s).error, 'invalid-box-size');
    // fewer than 2 bars: still an error
    assert.equal(deriveRenko(bars.slice(0, 1), s, { atrEndIdx: 0 }).error, 'invalid-box-size');
});

test('times strictly increasing (ms), srcTime, volume to first brick, provisional', () => {
    const bars = walk(2000, 7);
    for (const source of ['close', 'hl'] as const) {
        const r = deriveRenko(bars, { boxMethod: 'traditional', boxSize: 2, source, reversal: 2 }, { formingLast: true });
        assert.ok(r.bricks.length > 100);
        let vol = 0;
        r.bricks.forEach((b, i) => {
            if (i > 0) assert.ok(b.time > r.bricks[i - 1].time);
            assert.equal(b.srcTime, (T0 + 60 * b.srcIndex) * 1000);
            assert.ok(b.time >= b.srcTime && b.time < b.srcTime + 1000);
            assert.equal(!!b.provisional, b.srcIndex === bars.length - 1);
            vol += b.volume ?? 0;
        });
        r.bricks.forEach((b, i) => { if (r.firstBrickOfSrc[b.srcIndex] !== i) assert.equal(b.volume, 0); });
        // volume of bars that made no brick is carried into the next brick: nothing is dropped up to the last brick's source bar
        const lastSrc = r.bricks[r.bricks.length - 1].srcIndex;
        let expectVol = 0;
        for (let i = 0; i <= lastSrc; i++) expectVol += bars[i].volume!;
        assert.equal(vol, expectVol);
    }
});

test('ms input times are kept in ms', () => {
    const bars = mk([10.5, 13.2]).map((b) => ({ ...b, time: b.time * 1000 }));
    const r = deriveRenko(bars, { boxMethod: 'traditional', boxSize: 1, source: 'close' });
    assert.deepEqual(r.bricks.map((b) => b.time), [bars[1].time, bars[1].time + 1, bars[1].time + 2]);
});

test('firstBrickOfSrc map is consistent', () => {
    const bars = walk(1500, 3);
    const r = deriveRenko(bars, { boxMethod: 'traditional', boxSize: 4, source: 'hl' });
    let prev = -1;
    for (let i = 0; i < bars.length; i++) {
        const f = r.firstBrickOfSrc[i];
        if (f < 0) continue;
        assert.equal(r.bricks[f].srcIndex, i);
        assert.ok(f === 0 || r.bricks[f - 1].srcIndex < i);
        assert.ok(f > prev); prev = f;
    }
});

test('grid stability under prepend of 500 older bars', () => {
    const all = walk(4000, 11);
    for (const source of ['close', 'hl'] as const) for (const reversal of [1, 2, 3]) {
        const s: RenkoSettings = { boxMethod: 'traditional', boxSize: 3, source, reversal };
        const withOld = deriveRenko(all, s).bricks;
        const without = deriveRenko(all.slice(500), s).bricks;
        const K = 50;
        const a = withOld.slice(-K), b = without.slice(-K);
        assert.equal(a.length, K);
        a.forEach((x, i) => { assert.equal(x.open, b[i].open); assert.equal(x.close, b[i].close); assert.equal(x.time, b[i].time); assert.equal(x.srcIndex - 0, b[i].srcIndex + 500); });
    }
});

test('prefix consistency with fixed box size', () => {
    const bars = walk(600, 5);
    for (const source of ['close', 'hl'] as const) for (const wicks of [false, true]) {
        const s: RenkoSettings = { boxMethod: 'traditional', boxSize: 2.5, source, reversal: 2, wicks };
        for (const k of [1, 2, 10, 77, 300, 599, 600]) {
            assert.equal(checkPrefixConsistency((b, o) => deriveRenko(b, s, o), bars, k), null, `k=${k} ${source}`);
        }
    }
});

test('performance: 100k bars', () => {
    const bars = walk(100000, 99, 1000, 3);
    const s: RenkoSettings = { boxMethod: 'traditional', boxSize: 1, source: 'hl', reversal: 2 };
    deriveRenko(bars.slice(0, 5000), s); // warm up
    let best = Infinity, n = 0;
    for (let i = 0; i < 3; i++) {
        const t = performance.now();
        const r = deriveRenko(bars, s, { maxBricks: 1e7 });
        best = Math.min(best, performance.now() - t); n = r.bricks.length;
    }
    console.log(`     perf: 100k bars -> ${n} bricks in ${best.toFixed(1)} ms (best of 3)`);
    assert.ok(best < 100, `too slow: ${best} ms`);
});

console.log(`\n${passed} passed`);

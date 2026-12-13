// Tests for Line Break derivation. Run: node scripts/run-derived-linebreak-test.mjs
import assert from 'node:assert/strict';
import { deriveLineBreak } from '../src/series/derived/line-break';
import { checkPrefixConsistency } from '../src/series/derived/prefix-check';
import type { BarData } from '../src/model/data';
import fx from './fixtures/derived-linebreak.json';

let passed = 0;
function test(name: string, fn: () => void): void {
    try { fn(); passed++; console.log('ok   - ' + name); } catch (e) { console.log('FAIL - ' + name); console.log(e); process.exitCode = 1; }
}

const T0 = 1_700_000_000;
function mk(closes: number[]): BarData[] {
    return closes.map((c, i) => ({ time: T0 + 60 * i, open: c, high: c, low: c, close: c, volume: (i + 1) * 10 }));
}
function walk(n: number, seed: number): BarData[] {
    let s = seed >>> 0;
    const r = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    let p = 1000;
    return Array.from({ length: n }, (_, i) => { p += (r() - 0.5) * 6; return { time: T0 + 60 * i, open: p, high: p + 1, low: p - 1, close: p, volume: 1 + Math.floor(r() * 100) }; });
}

for (const cs of fx.cases as any[]) {
    test('fixture: ' + cs.name, () => {
        const bars = mk(cs.bars);
        const r = deriveLineBreak(bars, { lines: cs.lines });
        const got = r.bricks.map((b) => [b.open, b.close, b.srcIndex, b.dir]);
        assert.deepEqual(got, cs.expect);
        if (cs.first) assert.deepEqual(Array.from(r.firstBrickOfSrc), cs.first);
        for (const b of r.bricks) { assert.equal(b.high, Math.max(b.open, b.close)); assert.equal(b.low, Math.min(b.open, b.close)); }
    });
}

test('time (ms), volume, provisional', () => {
    const bars = mk([10, 11, 12, 13, 12.5, 9.5]);
    const r = deriveLineBreak(bars, { lines: 3 }, { formingLast: true });
    r.bricks.forEach((b, i) => {
        assert.equal(b.time, (T0 + 60 * b.srcIndex) * 1000);
        assert.equal(b.srcTime, b.time);
        assert.equal(!!b.provisional, b.srcIndex === 5);
        if (i > 0) assert.ok(b.time > r.bricks[i - 1].time);
    });
    assert.equal(r.bricks[r.bricks.length - 1].srcIndex, 5);
});

test('volume of bars without a line is carried into the next line', () => {
    const bars = mk([10, 11, 12, 13, 12.5, 9.5]); // volumes 10..60
    const r = deriveLineBreak(bars, { lines: 3 });
    let total = 0;
    r.bricks.forEach((b) => { total += b.volume!; });
    const lastSrc = r.bricks[r.bricks.length - 1].srcIndex;
    let expect = 0;
    for (let i = 0; i <= lastSrc; i++) expect += bars[i].volume!;
    assert.equal(total, expect);
    // bar 4 (12.5) makes no line: its volume lands on the next line (bar 5)
    assert.equal(r.bricks.find((b) => b.srcIndex === 5)!.volume, 50 + 60);
});

test('empty and single bar', () => {
    assert.equal(deriveLineBreak([], { lines: 3 }).bricks.length, 0);
    assert.equal(deriveLineBreak(mk([5]), { lines: 3 }).bricks.length, 0);
});

test('maxBricks cap', () => {
    const r = deriveLineBreak(mk(Array.from({ length: 30 }, (_, i) => i)), { lines: 3 }, { maxBricks: 4 });
    assert.equal(r.bricks.length, 4); assert.equal(r.truncated, true);
    const full = deriveLineBreak(mk(Array.from({ length: 30 }, (_, i) => i)), { lines: 3 });
    assert.deepEqual(r.bricks.map((b) => b.close), full.bricks.slice(-4).map((b) => b.close), 'newest kept');
    assert.equal(r.bricks[3].srcIndex, 29);
    Array.from(r.firstBrickOfSrc).forEach((v, i) => { if (v >= 0) assert.equal(r.bricks[v].srcIndex, i); });
});

test('prefix consistency', () => {
    const bars = walk(800, 21);
    for (const lines of [1, 2, 3, 4]) for (const k of [1, 2, 5, 100, 399, 799, 800]) {
        assert.equal(checkPrefixConsistency((b, o) => deriveLineBreak(b, { lines }, o), bars, k), null, `lines=${lines} k=${k}`);
    }
});

test('stable under prepend (line break depends on last lines only)', () => {
    const all = walk(4000, 33);
    const a = deriveLineBreak(all, { lines: 3 }).bricks.slice(-30);
    const b = deriveLineBreak(all.slice(500), { lines: 3 }).bricks.slice(-30);
    a.forEach((x, i) => { assert.equal(x.open, b[i].open); assert.equal(x.close, b[i].close); assert.equal(x.srcIndex, b[i].srcIndex + 500); });
});

test('performance: 100k bars', () => {
    const bars = walk(100000, 5);
    deriveLineBreak(bars.slice(0, 5000), { lines: 3 });
    let best = Infinity, n = 0;
    for (let i = 0; i < 3; i++) {
        const t = performance.now();
        const r = deriveLineBreak(bars, { lines: 3 }, { maxBricks: 1e7 });
        best = Math.min(best, performance.now() - t); n = r.bricks.length;
    }
    console.log(`     perf: 100k bars -> ${n} lines in ${best.toFixed(1)} ms (best of 3)`);
    assert.ok(best < 100, `too slow: ${best} ms`);
});

console.log(`\n${passed} passed`);

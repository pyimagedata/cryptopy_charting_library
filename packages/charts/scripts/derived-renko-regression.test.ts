// Regression: the generalised Renko engine with classic style + old settings reproduces the ORIGINAL engine byte for byte.
// Run: node scripts/run-derived-renko-regression-test.mjs
import assert from 'node:assert/strict';
import { deriveRenko } from '../src/series/derived/renko';
import { legacyCases } from './fixtures/renko-legacy-cases';
import legacy from './fixtures/derived-renko-legacy.json';

let passed = 0;
function test(name: string, fn: () => void): void {
    try { fn(); passed++; console.log('ok   - ' + name); } catch (e) { console.log('FAIL - ' + name); console.log(e); process.exitCode = 1; }
}

const cases = legacyCases();
assert.equal(cases.length, legacy.length);
cases.forEach((cs, idx) => {
    test('byte-identical to the original engine: ' + cs.name, () => {
        const exp = legacy[idx] as any;
        assert.equal(exp.name, cs.name);
        const r = deriveRenko(cs.bars, cs.settings, cs.opts);
        assert.equal(r.error ?? null, exp.error);
        assert.equal(r.boxSize, exp.boxSize);
        assert.equal(!!r.truncated, exp.truncated);
        assert.deepEqual(Array.from(r.firstBrickOfSrc), exp.first);
        assert.equal(r.bricks.length, exp.bricks.length);
        // exact double equality incl. field set (JSON round trip is lossless for doubles)
        assert.equal(JSON.stringify(r.bricks), JSON.stringify(exp.bricks));
        assert.ok(r.bricks.length > 0, 'fixture must produce bricks');
    });
});

console.log(`\n${passed} passed`);

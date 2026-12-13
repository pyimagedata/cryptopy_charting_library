// RemoteCompute on Renko / Line Break bricks: bars mode (bricks sent to the backend), db mode, blocked mode, and the
// per-indicator mode table. Run from packages/charts:  node scripts/run-remote-compute-bricks-test.mjs
import assert from 'node:assert/strict';
import { RemoteCompute, RemoteIndicators } from '../src/indicators/remote-compute';
import { ZigZagIndicator } from '../src/indicators/zigzag-indicator';
import { ZigZagTrendlineIndicator } from '../src/indicators/zigzag-trendline-indicator';
import { ABCDPatternIndicator } from '../src/indicators/abcd-pattern-indicator';
import { HarmonicPatternIndicator } from '../src/indicators/harmonic-pattern-indicator';
import { ChartPatternsIndicator } from '../src/indicators/chart-patterns-indicator';
import { BobbinIndicator } from '../src/indicators/bobbin-indicator';
import { EqHLIndicatorV2 } from '../src/indicators/eqhl-v2-indicator';
import { FvgInversionIndicator } from '../src/indicators/fvg-inversion-indicator';
import { TdojiOscillatorIndicator } from '../src/indicators/tdoji-oscillator-indicator';
import { TdojiMomIndicator } from '../src/indicators/tdoji-mom-indicator';
import { ThunderbirdxIndicator } from '../src/indicators/thunderbirdx-indicator';
import { TrendlineBreakoutIndicator } from '../src/indicators/trendline-breakout-indicator';
import { SMCIndicator } from '../src/indicators/smc-indicator';
import { FVGIndicator } from '../src/indicators/fvg-indicator';
import { TdojiSRIndicator } from '../src/indicators/tdoji-sr-indicator';
import { DeMarkPivotIndicator } from '../src/indicators/demark-pivot-indicator';
import { JudasSwingIndicator } from '../src/indicators/judas-swing-indicator';
import { SMTDivergenceIndicator } from '../src/indicators/smt-divergence-indicator';
import { LiquidationsIndicator } from '../src/indicators/liquidations-indicator';
import { LiqHeatmapIndicator } from '../src/indicators/liq-heatmap-indicator';
import { NewsIndicator } from '../src/indicators/news-indicator';
import { FundingRateIndicator } from '../src/indicators/funding-rate-indicator';
import { OpenInterestIndicator } from '../src/indicators/open-interest-indicator';
import { LongShortRatioIndicator } from '../src/indicators/long-short-ratio-indicator';

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
    try { await fn(); passed++; console.log('ok   - ' + name); } catch (e) { console.log('FAIL - ' + name); console.log(e); process.exitCode = 1; }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const T0 = 1_700_000_000_000;
const TF = 60_000;
type Brick = { time: number; open: number; high: number; low: number; close: number; volume?: number; srcTime: number; provisional?: boolean };
function bricks(n: number, provisionalLast = false): Brick[] {
    const out: Brick[] = [];
    for (let i = 0; i < n; i++) {
        const o = 100 + i, c = 101 + i;
        out.push({ time: T0 + i * TF, open: o, high: c, low: o, close: c, volume: i % 2 ? undefined : 5, srcTime: T0 + i * TF });
    }
    if (provisionalLast && n > 0) out[n - 1].provisional = true;
    return out;
}

type Call = { id: string; tf: string; params: any; options: any };
let calls: Call[] = [];
function install(delayMs = 0): void {
    calls = [];
    RemoteIndicators.defaultProvider = async (id, _s, _e, tf, params, options) => {
        calls.push({ id, tf, params, options });
        if (delayMs) await sleep(delayMs);
        return { n: calls.length };
    };
}
const SIG = 'renko:atr/14/close/2/0';
function mk(mode?: 'bars' | 'db' | 'blocked') {
    const results: unknown[] = [];
    const rc = new RemoteCompute<any>('zigzag', (raw) => results.push(raw), mode);
    return { rc, results };
}
const ctxBricks = (extra: object = {}) => ({ symbol: 'AAA', timeframe: '1m', chartSig: SIG, tfMs: TF, ...extra });
const done = () => {};
const WAIT = 600; // debounce 500

await test('bars mode: bricks sent as [ms,o,h,l,c,v||0] with chartSig', async () => {
    RemoteIndicators.supportsBars = true; install();
    const { rc } = mk('bars');
    rc.setContext(ctxBricks());
    rc.request({ period: 5 }, done, bricks(10));
    await sleep(WAIT);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.chartSig, SIG);
    assert.equal(calls[0].options.bars.length, 10);
    assert.deepEqual(calls[0].options.bars[0], [T0, 100, 101, 100, 101, 5]);
    assert.deepEqual(calls[0].options.bars[1], [T0 + TF, 101, 102, 101, 102, 0]);
    rc.destroy();
});

await test('no bars sent when supportsBars is false or chartSig is empty', async () => {
    RemoteIndicators.supportsBars = false; install();
    const a = mk('bars');
    a.rc.setContext(ctxBricks());
    a.rc.request({}, done, bricks(10));
    await sleep(WAIT);
    assert.equal(calls.length, 0, 'unsupported host: nothing sent');
    RemoteIndicators.supportsBars = true;
    const b = mk('bars');
    b.rc.setContext({ symbol: 'AAA', timeframe: '1m', chartSig: '', tfMs: TF });
    b.rc.request({}, done, bricks(10));
    await sleep(WAIT);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.bars, undefined, 'time chart: no bars');
    a.rc.destroy(); b.rc.destroy();
});

await test('provisional bricks are excluded', async () => {
    RemoteIndicators.supportsBars = true; install();
    const { rc } = mk('bars');
    rc.setContext(ctxBricks());
    rc.request({}, done, bricks(10, true));
    await sleep(WAIT);
    assert.equal(calls[0].options.bars.length, 9);
    assert.equal(calls[0].options.bars[8][0], T0 + 8 * TF);
    rc.destroy();
});

await test('only the newest 5000 closed bricks are sent', async () => {
    RemoteIndicators.supportsBars = true; install();
    const { rc } = mk('bars');
    rc.setContext(ctxBricks());
    rc.request({}, done, bricks(5200));
    await sleep(WAIT);
    assert.equal(calls[0].options.bars.length, 5000);
    assert.equal(calls[0].options.bars[0][0], T0 + 200 * TF);
    rc.destroy();
});

await test('replay filter: srcTime + tfMs <= end', async () => {
    RemoteIndicators.supportsBars = true; install();
    const { rc } = mk('bars');
    rc.setContext(ctxBricks({ end: T0 + 5 * TF }));
    rc.request({}, done, bricks(10));
    await sleep(WAIT);
    // bricks 0..4 have srcTime + tf <= end
    assert.equal(calls[0].options.bars.length, 5);
    assert.equal(calls[0].options.end, T0 + 5 * TF);
    rc.destroy();
});

await test('a tick that only changes the provisional brick does not re-request; a new closed brick does', async () => {
    RemoteIndicators.supportsBars = true; install();
    const { rc } = mk('bars');
    rc.setContext(ctxBricks());
    const a = bricks(10, true);
    rc.request({}, done, a);
    await sleep(WAIT);
    assert.equal(calls.length, 1);
    const b = bricks(10, true); b[9].close = 999; b[9].high = 999;
    rc.request({}, done, b);
    await sleep(WAIT);
    assert.equal(calls.length, 1, 'provisional-only tick');
    const c = bricks(11, true); // the old provisional brick closed, one new provisional
    rc.request({}, done, c);
    await sleep(1700);
    assert.equal(calls.length, 2, 'new closed brick re-requests');
    assert.equal(calls[1].options.bars.length, 10);
    rc.destroy();
});

await test('bars mode: no 30 s refresh (same key never re-requests) and >= 1 s between requests', async () => {
    RemoteIndicators.supportsBars = true; install();
    const { rc } = mk('bars');
    rc.setContext(ctxBricks());
    rc.request({}, done, bricks(10));
    await sleep(WAIT);
    const t1 = Date.now();
    rc.request({}, done, bricks(11));
    await sleep(WAIT);
    assert.equal(calls.length, 1, 'second request is held back by the 1 s gap');
    await sleep(700);
    assert.equal(calls.length, 2);
    assert.ok(Date.now() - t1 >= 1000);
    rc.destroy();
});

await test('one request in flight; latest bricks win when it finishes', async () => {
    RemoteIndicators.supportsBars = true; install(1200);
    const { rc, results } = mk('bars');
    rc.setContext(ctxBricks());
    rc.request({}, done, bricks(10));
    await sleep(WAIT);
    assert.equal(calls.length, 1);
    rc.request({}, done, bricks(11));
    rc.request({}, done, bricks(12));
    await sleep(WAIT);
    assert.equal(calls.length, 1, 'still in flight');
    await sleep(2800);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].options.bars.length, 12);
    assert.ok(results.length >= 2);
    rc.destroy();
});

await test('chartSig change clears the result; continuation keeps it; non-continuation clears it', async () => {
    RemoteIndicators.supportsBars = true; install();
    const { rc, results } = mk('bars');
    rc.setContext(ctxBricks());
    rc.request({}, done, bricks(10));
    await sleep(WAIT);
    assert.equal(results.length, 2, 'initial null (first context) + result');
    assert.notEqual(results[1], null);
    rc.setContext(ctxBricks()); // same context: nothing cleared
    assert.equal(results.length, 2);
    rc.request({}, done, bricks(11)); // continuation
    assert.equal(results.length, 2, 'continuation keeps the result');
    // rebuilt series: first brick differs
    const shifted = bricks(11).map((b) => ({ ...b, time: b.time + 7, srcTime: b.srcTime + 7 }));
    rc.request({}, done, shifted);
    assert.equal(results.length, 3);
    assert.equal(results[2], null, 'non-continuation clears');
    await sleep(1700);
    assert.notEqual(results[results.length - 1], null);
    const n = results.length;
    rc.setContext(ctxBricks({ chartSig: 'line-break:3' }));
    assert.equal(results.length, n + 1);
    assert.equal(results[n], null, 'chartSig change clears');
    rc.destroy();
});

await test('non-continuation: previous last closed time not at the same index', async () => {
    RemoteIndicators.supportsBars = true; install();
    const { rc, results } = mk('bars');
    rc.setContext(ctxBricks());
    rc.request({}, done, bricks(10));
    await sleep(WAIT);
    const n = results.length;
    const b = bricks(12); b[9].time += 1; // same first time, brick 9 differs
    rc.request({}, done, b);
    assert.equal(results.length, n + 1);
    assert.equal(results[n], null);
    rc.destroy();
});

await test('db mode on bricks: today\'s path (no bars, 30 s refresh logic, end only)', async () => {
    RemoteIndicators.supportsBars = true; install();
    const { rc } = mk('db');
    rc.setContext(ctxBricks());
    rc.request({ a: 1 }, done, bricks(10));
    await sleep(WAIT);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].options, { end: undefined });
    rc.request({ a: 1 }, done);
    await sleep(WAIT);
    assert.equal(calls.length, 1, 'same key within 30 s');
    rc.destroy();
});

await test('blocked mode on bricks never requests; time chart requests', async () => {
    RemoteIndicators.supportsBars = true; install();
    const a = mk(); // default blocked
    a.rc.setContext(ctxBricks());
    a.rc.request({}, done);
    await sleep(WAIT);
    assert.equal(calls.length, 0);
    const b = mk();
    b.rc.setContext({ symbol: 'AAA', timeframe: '1m' });
    b.rc.request({}, done);
    await sleep(WAIT);
    assert.equal(calls.length, 1);
    a.rc.destroy(); b.rc.destroy();
});

await test('time charts unchanged: provider args identical to before, bars ignored', async () => {
    RemoteIndicators.supportsBars = true; install();
    for (const mode of ['bars', 'db', 'blocked'] as const) {
        calls = [];
        const { rc } = mk(mode);
        rc.setContext({ symbol: 'AAA', exchange: 'X', timeframe: '5m', tfMs: 300_000 });
        rc.request({ period: 7 }, done, bricks(10));
        await sleep(WAIT);
        assert.equal(calls.length, 1, mode);
        assert.equal(calls[0].id, 'zigzag');
        assert.equal(calls[0].tf, '5m');
        assert.deepEqual(calls[0].params, { period: 7 });
        assert.deepEqual(calls[0].options, { end: undefined });
        assert.equal('bars' in calls[0].options, false);
        rc.destroy();
    }
});

await test('time charts: replay end still passed, identical options shape', async () => {
    RemoteIndicators.supportsBars = false; install();
    const { rc } = mk('bars');
    rc.setContext({ symbol: 'AAA', timeframe: '1m', end: T0 });
    rc.request({}, done);
    await sleep(500);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].options, { end: T0 });
    rc.destroy();
});

await test('bars mode: failed POST keeps the result, no lastKey, retries after back-off', async () => {
    RemoteIndicators.supportsBars = true; calls = [];
    let fail = false;
    RemoteIndicators.defaultProvider = async (id, _s, _e, tf, params, options) => {
        calls.push({ id, tf, params, options });
        if (fail) { const e: any = new Error('429'); e.status = 429; throw e; }
        return { n: calls.length };
    };
    const { rc, results } = mk('bars');
    rc.setContext(ctxBricks());
    rc.request({}, done, bricks(10));
    await sleep(WAIT);
    assert.equal(calls.length, 1);
    const n = results.length;
    fail = true;
    rc.request({}, done, bricks(11));
    await sleep(1700);
    assert.equal(calls.length, 2, 'failed attempt');
    assert.equal(results.length, n, 'result untouched (no null)');
    fail = false;
    rc.request({}, done, bricks(11)); // tick inside the 5 s back-off must not retry early
    await sleep(1700);
    assert.equal(calls.length, 2, 'back-off holds');
    await sleep(3000);
    assert.equal(calls.length, 3, 'retried after 5 s');
    assert.equal(results.length, n + 1, 'new result lands');
    rc.destroy();
});

await test('continues(): crossing the 5000 cap keeps the result', async () => {
    RemoteIndicators.supportsBars = true; install();
    const { rc, results } = mk('bars');
    rc.setContext(ctxBricks());
    rc.request({}, done, bricks(4999));
    await sleep(WAIT);
    const n = results.length;
    rc.request({}, done, bricks(5001));
    assert.equal(results.length, n, 'not cleared');
    rc.destroy();
});

await test('replay with unknown timeframe (tfMs 0) sends nothing', async () => {
    RemoteIndicators.supportsBars = true; install();
    const { rc } = mk('bars');
    rc.setContext(ctxBricks({ end: T0 + 100 * TF, tfMs: 0 }));
    rc.request({}, done, bricks(10));
    await sleep(WAIT);
    assert.equal(calls.length, 0);
    rc.destroy();
});

// --- per-indicator mode table ---
const TABLE: Array<[string, () => any, 'bars' | 'db' | 'blocked']> = [
    ['zigzag', () => new ZigZagIndicator(), 'bars'],
    ['zigzag-trendline', () => new ZigZagTrendlineIndicator(), 'bars'],
    ['abcd-pattern', () => new ABCDPatternIndicator(), 'bars'],
    ['harmonic-patterns', () => new HarmonicPatternIndicator(), 'bars'],
    ['chart-patterns', () => new ChartPatternsIndicator(), 'bars'],
    ['bobbin', () => new BobbinIndicator(), 'bars'],
    ['eqhl-v2', () => new EqHLIndicatorV2(), 'bars'],
    ['fvg-inversion', () => new FvgInversionIndicator(), 'bars'],
    ['tdoji oscillator', () => new TdojiOscillatorIndicator(), 'bars'],
    ['tdoji-mom', () => new TdojiMomIndicator(), 'bars'],
    ['thunderbirdx', () => new ThunderbirdxIndicator(), 'bars'],
    ['trendline-breakout', () => new TrendlineBreakoutIndicator(), 'bars'],
    ['smc', () => new SMCIndicator(), 'bars'],
    ['fvg', () => new FVGIndicator(), 'bars'],
    ['tdoji-sr', () => new TdojiSRIndicator(), 'db'],
    ['demark-pivot', () => new DeMarkPivotIndicator(), 'db'],
    ['judas-swing', () => new JudasSwingIndicator(), 'blocked'],
    ['smt-divergence', () => new SMTDivergenceIndicator(), 'blocked'],
    ['liquidations', () => new LiquidationsIndicator(), 'blocked'],
    ['liq-heatmap', () => new LiqHeatmapIndicator(), 'blocked'],
    ['news', () => new NewsIndicator(), 'blocked'],
    ['funding-rate', () => new FundingRateIndicator(), 'blocked'],
    ['open-interest', () => new OpenInterestIndicator(), 'blocked'],
    ['long-short-ratio', () => new LongShortRatioIndicator(), 'blocked'],
];
for (const [name, make, mode] of TABLE) {
    await test(`mode table: ${name} = ${mode}`, () => {
        const ind = make();
        for (const supports of [false, true]) {
            RemoteIndicators.supportsBars = supports;
            const expectBlocked = mode === 'blocked' || (mode === 'bars' && !supports);
            ind.setChartTimeBased(false);
            assert.equal(ind.blockedByChartType, expectBlocked, `${name} supportsBars=${supports}`);
            ind.setChartTimeBased(true);
            assert.equal(ind.blockedByChartType, false);
        }
        const remote = (ind as any)._remote as RemoteCompute<any> | undefined;
        if (remote) assert.equal(remote.brickMode, mode);
    });
}

await test('DeMark on bricks: OBV skipped, legend note', () => {
    RemoteIndicators.supportsBars = true;
    const ind = new DeMarkPivotIndicator({ showObv: true } as any);
    ind.setContext({ symbol: 'AAA', timeframe: '1m', chartSig: SIG, tfMs: TF });
    assert.ok(ind.getLegendInfo().note);
    ind.setContext({ symbol: 'AAA', timeframe: '1m', chartSig: '', tfMs: TF });
    assert.equal(ind.getLegendInfo().note, undefined);
});

RemoteIndicators.supportsBars = false;
RemoteIndicators.defaultProvider = null;
console.log(`${passed} passed`);
process.exit(process.exitCode ?? 0);

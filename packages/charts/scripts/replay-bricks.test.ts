// Replay on Renko / Line Break: prefix consistency, replay-start box, next-brick step, chart signature / Evo / alert keys,
// remote indicators suspended. Run: node scripts/run-replay-bricks-test.mjs
import assert from 'node:assert/strict';
import { DerivedBarSeries } from '../src/series/derived-bar-series';
import { ReplayController, type ReplayChartAdapter } from '../src/replay/replay-controller';
import { deriveRenko } from '../src/series/derived/renko';
import { deriveLineBreak } from '../src/series/derived/line-break';
import { checkPrefixConsistency } from '../src/series/derived/prefix-check';
import { derivedChartSignature } from '../src/series/derived/derived-settings';
import { EvoScriptOverlayIndicator } from '../src/indicators/evo-script-indicator';
import { setEvoScriptRunner } from '../src/indicators/evo-script-core';
import { sentKey } from '../src/alerts/script-alert-logic';
import { LiquidationsIndicator } from '../src/indicators/liquidations-indicator';
import { EMAIndicator } from '../src/indicators/ema-indicator';
import { ZigZagIndicator } from '../src/indicators/zigzag-indicator';
import { JudasSwingIndicator } from '../src/indicators/judas-swing-indicator';
import { RemoteIndicators } from '../src/indicators/remote-compute';
import type { BarData } from '../src/model/data';

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
    try { await fn(); passed++; console.log('ok   - ' + name); } catch (e) { console.log('FAIL - ' + name); console.log(e); process.exitCode = 1; }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const T0 = 1_700_000_000_000; // ms, far in the past
const MIN = 60_000;
/** Rising volatility and price: ATR / percentage box of the first 120 bars differs a lot from the full history. */
function growing(n: number, seed = 5): BarData[] {
    let s = seed; const r = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
    let p = 100; const out: BarData[] = [];
    for (let i = 0; i < n; i++) {
        const amp = 0.5 + (i / n) * 6;
        const o = p; p += (r() - 0.45) * 2 * amp; const c = p;
        out.push({ time: (T0 + i * MIN) as any, open: o, high: Math.max(o, c) + r() * amp * 0.3, low: Math.min(o, c) - r() * amp * 0.3, close: c, volume: 10 });
    }
    return out;
}
const bars = growing(400);
const START = 120; // replay start source index

function makeAdapter(series: DerivedBarSeries): ReplayChartAdapter {
    return {
        getBars: () => series.data,
        getTimeframe: () => '1',
        getSymbol: () => 'AAA',
        getExchange: () => 'X',
        setBars: (b) => series.setData(b.slice()),
        applyTail: (truncateTo, push) => series.setData(series.data.slice(0, truncateTo).concat(push)),
        scrollToRightEdge: () => {},
        setReplayFreeze: (b, i) => series.setReplayFreeze(b, i),
        closedBrickCount: () => series.closedBrickCount,
    };
}
function setup(kind: 'renko' | 'line-break', renko?: unknown, lb?: unknown) {
    const s = new DerivedBarSeries(kind, {}, renko, lb);
    s.setContext('AAA|1', 0); // tf 0: never forming
    s.setData(bars.slice());
    const rc = new ReplayController(makeAdapter(s));
    return { s, rc };
}

await test('fixed box: prefix consistency (Renko wicks/reversal variants, Line Break)', () => {
    const rk = (o: any) => (b: readonly BarData[], op?: any) => deriveRenko(b, { boxMethod: 'traditional', boxSize: 1.5, source: 'close', ...o }, op);
    for (const k of [1, 2, 50, 120, 399, 400]) {
        assert.equal(checkPrefixConsistency(rk({}), bars, k), null, 'renko k=' + k);
        assert.equal(checkPrefixConsistency(rk({ source: 'hl', reversal: 3, wicks: true }), bars, k), null, 'renko hl k=' + k);
        assert.equal(checkPrefixConsistency((b, op) => deriveLineBreak(b, { lines: 3 }, op), bars, k), null, 'lb k=' + k);
    }
});

await test('replay cursor k: displayed bricks equal the full-history bricks of source bars < k (fixed box)', () => {
    const { s, rc } = setup('renko', { boxMethod: 'traditional', boxSize: 1.5 });
    const full = s.displayData.slice();
    assert.ok(rc.start(bars[START].time as number));
    for (let step = 0; step < 3; step++) {
        const shown = s.data.length;
        const exp = full.filter((b: any) => b.srcIndex < shown);
        const got = s.displayData as any[];
        assert.equal(got.length, exp.length, `len at ${shown}`);
        got.forEach((b, i) => { assert.equal(b.close, (exp[i] as any).close); assert.equal(b.srcIndex, (exp[i] as any).srcIndex); });
        assert.equal(shown, START + 1 + step);
        void rc.stepForward(1);
    }
});

await test('ATR (last) box in replay = the normal chart box (all loaded data), fixed while stepping', async () => {
    const { s, rc } = setup('renko', { boxMethod: 'atr', atrLength: 14 });
    const live = s.boxSize;
    assert.ok(live > 0);
    assert.ok(rc.start(bars[START].time as number));
    const atStart = s.boxSize;
    assert.ok(s.replayFrozen);
    assert.equal(atStart, live, `start ${atStart} vs live ${live}`);
    await rc.stepForward(5);
    assert.equal(s.boxSize, live);
    await rc.stepForward(50);
    assert.equal(s.boxSize, live);
    rc.stop();
    assert.equal(s.replayFrozen, false);
    assert.equal(s.boxSize, live);
});

await test('percentage box in replay = the normal chart box (close of the last loaded bar)', async () => {
    const { s, rc } = setup('renko', { boxMethod: 'percentage', percent: 1 });
    const live = s.boxSize;
    assert.ok(rc.start(bars[START].time as number));
    const atStart = s.boxSize;
    assert.equal(atStart, live);
    assert.ok(Math.abs(atStart - bars[bars.length - 1].close * 0.01) / atStart < 1e-9);
    await rc.stepForward(30);
    assert.equal(s.boxSize, live);
});

await test('stepToNextBrick advances until a new closed brick appears', async () => {
    const { s, rc } = setup('renko', { boxMethod: 'traditional', boxSize: 3 });
    assert.ok(rc.start(bars[START].time as number));
    for (let i = 0; i < 4; i++) {
        const before = s.closedBrickCount, srcBefore = s.data.length;
        const n = await rc.stepToNextBrick();
        assert.ok(n >= 1);
        assert.ok(s.closedBrickCount > before, 'new brick');
        assert.equal(s.data.length, srcBefore + n);
    }
});

await test('stepToNextBrick caps at maxBars when no brick forms', async () => {
    const { s, rc } = setup('renko', { boxMethod: 'traditional', boxSize: 1e6 });
    assert.equal(s.displayData.length, 0);
    assert.ok(rc.start(bars[START].time as number));
    const n = await rc.stepToNextBrick(7);
    assert.equal(n, 7);
    assert.equal(s.data.length, START + 1 + 7);
});

await test('derivedChartSignature changes with type and settings', () => {
    const a = derivedChartSignature('renko', { boxMethod: 'atr', atrLength: 14 });
    assert.notEqual(a, derivedChartSignature('renko', { boxMethod: 'atr', atrLength: 20 }));
    assert.notEqual(a, derivedChartSignature('renko', { boxMethod: 'traditional', boxSize: 2 }));
    assert.notEqual(a, derivedChartSignature('renko', { boxMethod: 'atr', atrLength: 14, wicks: true }));
    assert.notEqual(derivedChartSignature('line-break', undefined, { lines: 3 }), derivedChartSignature('line-break', undefined, { lines: 4 }));
    assert.notEqual(a, derivedChartSignature('line-break'));
    assert.ok(!a.includes('|'));
    const s = new DerivedBarSeries('renko', {}, { boxMethod: 'atr', atrLength: 14 });
    assert.equal(s.signature, a);
});

await test('Evo core: setContext with a new chartSig invalidates and re-runs', async () => {
    const runs: any[] = [];
    setEvoScriptRunner((req: any) => {
        runs.push(req);
        const n = req.bars.time?.length ?? 0;
        return { meta: { title: 't', overlay: true }, plots: { p: new Array(n).fill(1) }, plotOpts: {} } as any;
    });
    const ind = new EvoScriptOverlayIndicator({ source: '//@version=6\nindicator("x")\nplot(close)\n', lang: 'evo', inputs: {}, overlay: true } as any);
    const bk = (n: number) => bars.slice(0, n).map((b) => ({ ...b, time: Math.floor((b.time as number) / 1000) }));
    ind.setContext({ symbol: 'AAA', timeframe: '1', chartSig: 'renko:atr/14/close/2/0' });
    ind.setData(bk(100));
    await sleep(500);
    assert.equal(runs.length, 1);
    ind.setContext({ symbol: 'AAA', timeframe: '1', chartSig: 'renko:atr/20/close/2/0' });
    ind.setData(bk(100));
    await sleep(500);
    assert.equal(runs.length, 2, 're-run after chartSig change');
    assert.equal(ind.core.runInfo?.chartSig ?? 'renko:atr/20/close/2/0', 'renko:atr/20/close/2/0');
});

await test('sentKey differs per chartSig', () => {
    assert.notEqual(sentKey('a1', 1000, 'renko:atr/14/close/2/0'), sentKey('a1', 1000, ''));
    assert.notEqual(sentKey('a1', 1000, 'renko:atr/14/close/2/0'), sentKey('a1', 1000, 'line-break:3'));
    assert.equal(sentKey('a1', 1000), sentKey('a1', 1000, ''));
});

await test('blockedByChartType makes shown false without changing visible', () => {
    const ind = new LiquidationsIndicator();
    assert.equal(ind.blockedByChartType, false);
    const wasShown = ind.shown;
    ind.setChartTimeBased(false);
    assert.equal(ind.blockedByChartType, true);
    assert.equal(ind.shown, false);
    assert.equal((ind as any).options.visible, true);
    ind.setChartTimeBased(true);
    assert.equal(ind.blockedByChartType, false);
    assert.equal(ind.shown, wasShown);
    const ema = new EMAIndicator();
    ema.setChartTimeBased(false);
    assert.equal(ema.blockedByChartType, false, 'time-agnostic indicators are not blocked');
});

await test('ZigZag (bars mode) is blocked until the host supports bars; Judas Swing stays blocked', () => {
    try {
        RemoteIndicators.supportsBars = false;
        const zz = new ZigZagIndicator();
        zz.setChartTimeBased(false);
        assert.equal(zz.blockedByChartType, true);
        RemoteIndicators.supportsBars = true;
        const zz2 = new ZigZagIndicator();
        zz2.setChartTimeBased(false);
        assert.equal(zz2.blockedByChartType, false, 'unblocked when supportsBars');
        const judas = new JudasSwingIndicator();
        judas.setChartTimeBased(false);
        assert.equal(judas.blockedByChartType, true, 'Judas stays blocked');
    } finally { RemoteIndicators.supportsBars = false; }
});

await test('replay start inside the first atrLength bars: same box as the normal chart, chart not blank', async () => {
    const { s, rc } = setup('renko', { boxMethod: 'atr', atrLength: 14 });
    const live = s.boxSize;
    assert.ok(rc.start(bars[5].time as number));
    assert.equal(s.error, undefined);
    assert.equal(s.boxSize, live);
    await rc.stepForward(3);
    assert.equal(s.boxSize, live, 'stays fixed while stepping');
    // the series API still supports limiting the box to bars[0..endIdx]: later bars do not leak into it
    const wild = new DerivedBarSeries('renko', {}, { boxMethod: 'atr', atrLength: 14 });
    wild.setContext('AAA|1', 0);
    wild.setReplayFreeze(bars.map((b, i) => (i > 5 ? { ...b, high: b.high + 900, low: b.low - 900 } : b)), 5);
    wild.setData(bars.slice(0, 6));
    const plain = new DerivedBarSeries('renko', {}, { boxMethod: 'atr', atrLength: 14 });
    plain.setContext('AAA|1', 0);
    plain.setReplayFreeze(bars, 5);
    plain.setData(bars.slice(0, 6));
    assert.ok(wild.boxSize > 0);
    assert.equal(wild.boxSize, plain.boxSize);
    rc.stop();
    // a single loaded bar cannot give an ATR: error, not a crash
    const one = new DerivedBarSeries('renko', {}, { boxMethod: 'atr', atrLength: 14 });
    one.setContext('AAA|1', 0);
    one.setData(bars.slice(0, 1));
    assert.equal(one.error, 'invalid-box-size');
});

await test('Evo core: a forming -> final flip of the last brick counts as a new bar and runs (also via the close timer)', async () => {
    const runs: any[] = [];
    setEvoScriptRunner((req: any) => {
        runs.push(req);
        const n = req.bars.time?.length ?? 0;
        return { meta: { title: 't', overlay: true }, plots: { p: new Array(n).fill(1) }, plotOpts: {}, strategy: { settings: { calcOnEveryTick: false }, trades: [], openTrades: [], equity: [], stats: {} } } as any;
    });
    const mkB = (n: number, prov: boolean) => bars.slice(0, n).map((b, i) => ({ ...b, time: Math.floor((b.time as number) / 1000), ...(prov && i === n - 1 ? { provisional: true } : {}) }));
    const ind = new EvoScriptOverlayIndicator({ source: '//@version=6\nstrategy("x")\nplot(close)\n', lang: 'evo', inputs: {}, overlay: true } as any);
    ind.setContext({ symbol: 'AAA', timeframe: '1', chartSig: 'renko:atr/14/close/2/0' });
    ind.setData(mkB(100, true));
    await sleep(500);
    assert.equal(runs.length, 1);
    ind.setData(mkB(100, false)); // same bars, last brick became final
    await sleep(600);
    assert.equal(runs.length, 2, 'flip re-runs');
    // close timer: the cached bars still say provisional; the provider returns the re-derived (final) bars
    const live = mkB(100, true).map((b, i, a) => (i === a.length - 1 ? { ...b, time: Math.floor(Date.now() / 1000) - 59 } : b));
    ind.setData(live);
    await sleep(500);
    const before = runs.length;
    (ind.core as any).barsProvider = () => live.map((b, i, a) => (i === a.length - 1 ? { ...b, provisional: undefined } : b)) as any;
    await sleep(3500); // delay = ~1 s left of the bar + 1.5 s grace
    assert.ok(runs.length > before, 'close timer re-synced and ran: ' + before + ' -> ' + runs.length);
});

console.log(`\n${passed} passed`);
process.exit(process.exitCode ?? 0); // evo core / indicator timers keep the loop alive

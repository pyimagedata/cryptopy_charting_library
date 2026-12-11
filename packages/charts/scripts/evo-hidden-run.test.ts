// Evo Script: a hidden script must not run unless it hosts an alert, is a strategy, or has not run once yet.
//   node scripts/run-evo-hidden-run-test.mjs
import assert from 'node:assert/strict';
import { EvoScriptOverlayIndicator } from '../src/indicators/evo-script-indicator';
import { setEvoScriptRunner } from '../src/indicators/evo-script-core';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bars = Array.from({ length: 20 }, (_, i) => ({ time: 1_700_000_000 + i * 3600, open: 1, high: 2, low: 0.5, close: 1.5, volume: 1 }));

let runs: any[] = [];
let strategy = false;
let notReadyLeft = 0;
const mk = (t0: number) => bars.map((b, i) => ({ ...b, time: t0 + i * 3600, close: b.close + (t0 % 7) }));
setEvoScriptRunner((req: any) => {
    runs.push(req);
    if (notReadyLeft > 0) { notReadyLeft--; return { error: { message: 'engine not ready' } }; }
    const n = req.bars.time?.length ?? bars.length;
    const out: any = { meta: { title: 't', overlay: true }, plots: { p: new Array(n).fill(1) }, plotOpts: {} };
    if (strategy) out.strategy = { trades: [], openTrades: [], equity: [], stats: {} };
    return out;
});

function make(): EvoScriptOverlayIndicator {
    const ind = new EvoScriptOverlayIndicator({ source: '//x', lang: 'evo', inputs: { len: 5 }, overlay: true } as any);
    ind.setContext({ symbol: 'AAA', timeframe: '60' });
    return ind;
}

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>): Promise<void> {
    runs = []; strategy = false; notReadyLeft = 0;
    try { await fn(); passed++; console.log('  ok   ' + name); }
    catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + (e as Error).message); }
}

await test('hidden after first run: input change / rerun / tick / context do not run; show runs once with new input', async () => {
    const ind = make();
    ind.setData(bars);
    await sleep(500);
    assert.equal(runs.length, 1, 'first run');
    ind.setVisible(false);
    ind.setSettingValue('len', 9);
    ind.core.setInput('len', 9);
    ind.recalculate();
    ind.setData(bars.map((b, i) => (i === 19 ? { ...b, close: 3 } : b)));
    ind.setContext({ symbol: 'BBB', timeframe: '60' });
    ind.setData(bars);
    await sleep(1500);
    assert.equal(runs.length, 1, `ran ${runs.length - 1}x while hidden`);
    ind.setVisible(true);
    await sleep(700);
    assert.equal(runs.length, 2, 'exactly one run after show');
    assert.equal(runs[1].inputs.len, 9, 'new input used');
    assert.equal(runs[1].chart.symbol, 'BBB');
});

await test('hidden strategy keeps running', async () => {
    strategy = true;
    const ind = make();
    ind.setData(bars);
    await sleep(500);
    ind.setVisible(false);
    ind.core.setInput('len', 7);
    await sleep(500);
    assert.equal(runs.length, 2);
    assert.equal(runs[1].inputs.len, 7);
});

await test('alert host keeps running; becoming a host while hidden catches up', async () => {
    const ind = make();
    ind.setData(bars);
    await sleep(500);
    ind.setVisible(false);
    ind.core.setInput('len', 8);
    await sleep(500);
    assert.equal(runs.length, 1);
    ind.core.hostsAlert = true;
    ind.core.onHostsAlert?.();
    await sleep(700);
    assert.equal(runs.length, 2, 'catch-up on becoming an alert host');
    assert.equal(runs[1].inputs.len, 8);
    ind.core.setInput('len', 4);
    await sleep(500);
    assert.equal(runs.length, 3, 'alert host runs while hidden');
});

await test('never-run hidden script still does its first run', async () => {
    const ind = make();
    ind.setVisible(false);
    ind.setData(bars);
    await sleep(500);
    assert.equal(runs.length, 1);
});

await test('hidden strategy keeps running after a symbol change (output invalidated)', async () => {
    strategy = true;
    const ind = make();
    ind.setData(mk(1_700_000_000));
    await sleep(500);
    ind.setVisible(false);
    ind.setContext({ symbol: 'BBB', timeframe: '60' });
    ind.setData(mk(1_600_000_000));
    await sleep(800);
    assert.equal(runs.length, 2, 'strategy must run on the new symbol while hidden');
});

await test('first run survives an "engine not ready" retry while hidden', async () => {
    strategy = true;
    notReadyLeft = 1;
    const ind = make();
    ind.setVisible(false);
    ind.setData(bars);
    await sleep(1500);
    assert.ok(ind.core.output, 'first run completed after the retry');
});

await test('owed run is not lost when a hidden host is read (data getter) before show', async () => {
    const ind = make();
    ind.setData(bars);
    await sleep(500);
    ind.setVisible(false);
    ind.core.setInput('len', 9);
    void ind.data;
    await sleep(500);
    assert.equal(runs.length, 1);
    ind.setVisible(true);
    await sleep(800);
    assert.equal(runs.length, 2, 'run after show');
    assert.equal(runs[1].inputs.len, 9);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

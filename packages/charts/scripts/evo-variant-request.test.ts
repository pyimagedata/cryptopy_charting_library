// Evo Script: library snapshot API (EvoScriptCore.buildRunRequest / ChartWidget.getEvoScriptRunRequest).
//   node scripts/run-evo-variant-request-test.mjs
import assert from 'node:assert/strict';
import { EvoScriptOverlayIndicator } from '../src/indicators/evo-script-indicator';
import { setEvoScriptRunner } from '../src/indicators/evo-script-core';
import { ChartWidget } from '../src/gui/chart-widget';
import { sanitizeEvoStrategyOverrides } from '../src/index';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bars = Array.from({ length: 20 }, (_, i) => ({ time: 1_700_000_000 + i * 3600, open: 1, high: 2, low: 0.5, close: 1.5 + i, volume: i === 3 ? (undefined as any) : 1 }));

let runs: any[] = [];
setEvoScriptRunner((req: any) => {
    runs.push(req);
    const n = req.bars.time.length;
    return { meta: { title: 't', overlay: true }, plots: { p: new Array(n).fill(1) }, plotOpts: {} };
});

function make(over?: any): EvoScriptOverlayIndicator {
    const ind = new EvoScriptOverlayIndicator({ source: '//x', lang: 'evo', inputs: { len: 5, k: 1 }, overlay: true, ...(over ? { strategyOverrides: over } : {}) } as any);
    ind.setContext({ symbol: 'AAA', exchange: 'BIN', timeframe: '60' } as any);
    return ind;
}
const widgetCall = (ind: any, id: string, patch?: any) =>
    (ChartWidget.prototype as any).getEvoScriptRunRequest.call({ _evoInd: (i: string) => (i === ind.core.id ? ind : null) }, id, patch);

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>): Promise<void> {
    runs = [];
    try { await fn(); passed++; console.log('  ok   ' + name); }
    catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + (e as Error).message); }
}

await test('snapshot: no runner call, no state change; null without data / unknown id', async () => {
    const ind = make();
    assert.equal(ind.core.buildRunRequest(), null, 'no bars');
    assert.equal(widgetCall(ind, ind.core.id), null, 'no data');
    ind.setData(bars);
    await sleep(500);
    assert.equal(runs.length, 1);
    const before = { rc: ind.core.runCount, st: ind.core.status, out: ind.core.output, lb: ind.core.lastBars, inputs: JSON.stringify(ind.core.settings.inputs) };
    const r = widgetCall(ind, ind.core.id, { inputs: { len: 9 }, strategyOverrides: { initialCapital: 5 } });
    assert.ok(r);
    await sleep(300);
    assert.equal(runs.length, 1, 'runner untouched');
    assert.equal(ind.core.runCount, before.rc);
    assert.equal(ind.core.status, before.st);
    assert.equal(ind.core.output, before.out);
    assert.equal(ind.core.lastBars, before.lb);
    assert.equal(JSON.stringify(ind.core.settings.inputs), before.inputs, 'settings untouched');
    assert.equal(widgetCall(ind, 'nope'), null);
});

await test('widget request: key, merged inputs, sanitized overrides, no varip, snapshot, bars == core columns', async () => {
    const ind = make({ initialCapital: 1000 });
    ind.setData(bars);
    await sleep(500);
    const id = ind.core.id;
    const r = widgetCall(ind, id, { inputs: { len: 9 }, strategyOverrides: { commissionValue: 0.1, bogus_key: 1, pyramiding: 'x' } });
    assert.equal(r.key, 'batch:' + id);
    assert.deepEqual(r.inputs, { len: 9, k: 1 });
    assert.deepEqual(r.strategyOverrides, { ...sanitizeEvoStrategyOverrides({ initialCapital: 1000, commissionValue: 0.1, bogus_key: 1, pyramiding: 'x' }) });
    assert.equal(r.strategyOverrides.bogus_key, undefined);
    assert.equal(r.strategyOverrides.initialCapital, 1000);
    assert.deepEqual(Object.keys(r.realtime), ['forming']);
    assert.deepEqual(r.snapshot, { len: 20, firstTime: bars[0].time, lastTime: bars[19].time });
    const c = ind.core.buildRunRequest()!;
    assert.deepEqual(r.bars, c.bars);
    assert.equal(r.bars.volume[3], 0, 'missing volume -> 0 like core');
    assert.deepEqual(ind.core.settings.inputs, { len: 5, k: 1 });
    assert.equal(c.key, runs[0].key, 'core key unchanged');
    const noPatch = widgetCall(ind, id);
    assert.deepEqual(noPatch.strategyOverrides, { initialCapital: 1000 });
});

await test('_runOnce request identical to the pre-refactor shape (first run, then with varip)', async () => {
    const ind = make({ initialCapital: 1000 });
    ind.setData(bars);
    await sleep(500);
    const r = runs[0];
    const exp: any = {
        source: '//x', lang: 'evo', key: (ind.core as any)._runKeyId, inputs: { len: 5, k: 1 }, bars: r.bars,
        chart: { symbol: 'AAA', exchange: 'BIN', timeframe: '60', tickerid: 'BIN:AAA' },
        realtime: { forming: r.realtime.forming },
        strategyOverrides: { initialCapital: 1000 },
    };
    if (r.chartColors) exp.chartColors = r.chartColors;
    assert.deepEqual(r, exp);
    assert.deepEqual(Object.keys(r), Object.keys(exp));
    assert.equal(r.bars.time.length, 20);
    assert.equal(r.bars.volume[3], 0);
    // varip carried from previous output
    ind.core.output && ((ind.core.output as any).varip = { a: 1 });
    ind.core.rerun();
    await sleep(500);
    assert.equal(runs.length, 2);
    assert.deepEqual(runs[1].realtime, { forming: runs[1].realtime.forming, varip: { a: 1 } });
});

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

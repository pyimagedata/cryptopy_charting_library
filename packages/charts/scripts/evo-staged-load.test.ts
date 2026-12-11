// Evo strategy: staged history load (first page + prepend) publishes one result and never an empty state;
// forming-bar ticks re-run a strategy only with calc_on_every_tick.
//   node scripts/run-evo-staged-load-test.mjs
import assert from 'node:assert/strict';
import { EvoScriptOverlayIndicator } from '../src/indicators/evo-script-indicator';
import { setEvoScriptRunner, evoScriptEvents } from '../src/indicators/evo-script-core';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const H = 3600;
const mk = (n: number, endSec: number, close = 1.5) => Array.from({ length: n }, (_, i) => ({ time: endSec - (n - 1 - i) * H, open: 1, high: 2, low: 0.5, close, volume: 1 }));

let runs: any[] = [];
let tickCalc = false;
let isStrategy = true;
let errorNext: string | null = null;
setEvoScriptRunner((req: any) => {
    runs.push(req);
    if (errorNext) { const m = errorNext; errorNext = null; return { error: { message: m.replace('!', '') } }; }
    const n = req.bars.time?.length ?? 0;
    const out: any = { meta: { title: 't', overlay: true }, plots: { p: new Array(n).fill(1) }, plotOpts: {} };
    if (isStrategy) out.strategy = { settings: { calcOnEveryTick: tickCalc }, trades: [], openTrades: [], equity: [], stats: {} };
    return out;
});

let states: any[] = [];
evoScriptEvents.subscribe((s: any) => states.push({ kind: s.kind, status: s.status, strategy: !!s.strategy, stale: s.stale, bars: s.lastBars }));

function make(hold: { on: boolean }): EvoScriptOverlayIndicator {
    const ind = new EvoScriptOverlayIndicator({ source: '//@version=6\nstrategy("x")\n', lang: 'evo', inputs: {}, overlay: true } as any);
    ind.setContext({ symbol: 'AAA', timeframe: '60' });
    ind.core.runHold = () => hold.on;
    return ind;
}

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>): Promise<void> {
    runs = []; states = []; tickCalc = false; isStrategy = true; errorNext = null;
    try { await fn(); passed++; console.log('  ok   ' + name); }
    catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + (e as Error).message); }
}

const END = 1_700_000_000;

await test('fresh strategy: first page + prepend while held -> exactly one published result (full history)', async () => {
    const hold = { on: true };
    const ind = make(hold);
    ind.setData(mk(1000, END));
    await sleep(500);
    assert.equal(runs.length, 0, 'no run for the provisional page');
    assert.equal(states.filter((s) => s.status === 'ok').length, 0);
    ind.setData(mk(10000, END)); // prepend: first bar changes
    await sleep(500);
    assert.equal(runs.length, 0, 'still held');
    hold.on = false;
    ind.core.notifyHoldReleased();
    await sleep(500);
    assert.equal(runs.length, 1, 'one run');
    assert.equal(runs[0].bars.time.length, 10000);
    assert.equal(states.filter((s) => s.status === 'ok').length, 1, 'one published result');
    assert.equal(ind.getEvoState().kind, 'strategy');
});

await test('existing strategy result: reload keeps kind strategy + previous result (stale) until the new run lands', async () => {
    const hold = { on: false };
    const ind = make(hold);
    ind.setData(mk(1000, END));
    await sleep(500);
    assert.equal(runs.length, 1);
    states = [];
    hold.on = true;
    ind.setData(mk(1000, END - 5000 * H)); // other time grid: incompatible -> output invalidated
    await sleep(400);
    const st = ind.getEvoState();
    assert.equal(st.kind, 'strategy');
    assert.ok(st.strategy, 'previous strategy result still exposed');
    assert.equal((st as any).stale, true);
    assert.equal(st.status, 'running');
    ind.setData(mk(10000, END - 5000 * H));
    hold.on = false;
    ind.core.notifyHoldReleased();
    await sleep(500);
    assert.equal(runs.length, 2, 'one extra run');
    assert.ok(states.every((s) => s.kind === 'strategy' && s.strategy), 'never an indicator / empty state: ' + JSON.stringify(states));
    assert.equal(states.filter((s) => s.status === 'ok').length, 1);
    assert.equal((ind.getEvoState() as any).stale, false);
});

await test('hold times out (fallback) instead of blocking forever', async () => {
    const hold = { on: true };
    const ind = make(hold);
    const real = Date.now;
    ind.setData(mk(1000, END));
    await sleep(300);
    assert.equal(runs.length, 0);
    let skew = 0;
    Date.now = () => real() + skew;
    try {
        skew = 16000;
        ind.setData(mk(10000, END));
        await sleep(600);
    } finally { Date.now = real; }
    assert.equal(runs.length, 1, 'forced open after the timeout');
});

await test('indicators are never held', async () => {
    isStrategy = false;
    const hold = { on: true };
    const ind = new EvoScriptOverlayIndicator({ source: '//@version=6\nindicator("x")\nplot(close)\n', lang: 'evo', inputs: {}, overlay: true } as any);
    ind.setContext({ symbol: 'AAA', timeframe: '60' });
    ind.core.runHold = () => hold.on;
    ind.setData(mk(1000, END));
    await sleep(500);
    assert.equal(runs.length, 1);
});

// only the forming (last) bar's close differs between ticks
const nowBar = (n: number, close: number) => mk(n, Math.floor(Date.now() / 1000 / H) * H).map((b, i, a) => (i === a.length - 1 ? { ...b, close } : b));

await test('forming-bar tick: strategy without calc_on_every_tick does not re-run', async () => {
    tickCalc = false;
    const ind = make({ on: false });
    ind.setData(nowBar(30, 1.5));
    await sleep(500);
    assert.equal(runs.length, 1);
    ind.setData(nowBar(30, 1.7));
    await sleep(1800);
    assert.equal(runs.length, 1, 'no tick run');
});

await test('forming-bar tick: calc_on_every_tick=true strategy re-runs', async () => {
    tickCalc = true;
    const ind = make({ on: false });
    ind.setData(nowBar(30, 1.5));
    await sleep(500);
    assert.equal(runs.length, 1);
    ind.setData(nowBar(30, 1.7));
    await sleep(1800);
    assert.equal(runs.length, 2, 'tick run');
});


await test('hold timeout stays open until the host flag goes false (no re-hold every 15 s)', async () => {
    const hold = { on: true };
    const ind = make(hold);
    const real = Date.now;
    ind.setData(mk(1000, END));
    await sleep(300);
    Date.now = () => real() + 16000;
    try { ind.setData(mk(1001, END + H)); await sleep(500); } finally { Date.now = real; }
    assert.equal(runs.length, 1, 'forced open once');
    ind.setData(mk(1002, END + 2 * H)); // flag still true, clock back to real: must not re-hold
    await sleep(500);
    assert.equal(runs.length, 2, 'not re-held');
});

await test('engine-not-ready retry keeps a stale strategy as running (not idle)', async () => {
    const hold = { on: false };
    const ind = make(hold);
    ind.setData(mk(1000, END));
    await sleep(500);
    errorNext = 'engine not ready!';
    ind.setData(mk(1000, END - 5000 * H));
    await sleep(500); // first (failing) attempt done, retry pending after 500 ms
    const st = ind.getEvoState() as any;
    assert.equal(st.status, 'running');
    assert.equal(st.stale, true);
    assert.equal(st.kind, 'strategy');
    await sleep(900);
    assert.equal(ind.getEvoState().status, 'ok');
    assert.equal((ind.getEvoState() as any).stale, false);
});

await test('empty source: owed run is void, stale cleared, status not stuck on running', async () => {
    const ind = make({ on: false });
    ind.setData(mk(1000, END));
    await sleep(500);
    ind.setData(mk(1000, END - 5000 * H)); // invalidated -> stale, run scheduled
    ind.core.settings.source = '   ';
    await sleep(500);
    const st = ind.getEvoState() as any;
    assert.equal(st.stale, false);
    assert.notEqual(st.status, 'running');
});

await test('sticky strategy flag resets when the source no longer is a strategy (and the run errors)', async () => {
    const ind = make({ on: false });
    ind.setData(mk(1000, END));
    await sleep(500);
    assert.equal(ind.getEvoState().kind, 'strategy');
    errorNext = 'boom';
    ind.core.update({ source: '//@version=6\nindicator("x")\nplot(close)\n' }, 0);
    await sleep(500);
    const st = ind.getEvoState() as any;
    assert.equal(st.status, 'error');
    assert.equal(st.kind, 'indicator');
    assert.equal(st.stale, false);
});

// forming bar whose end is ~3 s away (own() = runs of this 30-bar script; timers of earlier tests' cores may still fire)
const own = () => runs.filter((r) => r.bars.time.length === 30);
const closingBar = (): ReturnType<typeof mk> => mk(30, Math.floor(Date.now() / 1000) + 3 - H);

await test('bar close without a new bar: bar-close strategy gets one final run', async () => {
    tickCalc = false;
    const ind = make({ on: false });
    ind.setData(closingBar());
    await sleep(500);
    assert.equal(own().length, 1);
    assert.equal(own()[0].realtime.forming, true);
    await sleep(5000);
    assert.equal(own().length, 2, 'final run after the bar end');
    assert.equal(own()[1].realtime.forming, false);
    await sleep(1500);
    assert.equal(own().length, 2, 'only one');
});

await test('bar close: calc_on_every_tick strategy is not given the extra run', async () => {
    tickCalc = true;
    const ind = make({ on: false });
    ind.setData(closingBar());
    await sleep(6500);
    assert.equal(own().length, 1);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

// Equivalence test: the native Bias Entry Zones indicator vs the ORIGINAL Evo Script run through the Evo engine
// (scripts/fixtures/bez-golden.json, made by bez-golden-gen.ts from fixtures/bias_entry_zones.pine).
// Compared on identical deterministic synthetic series: box / label / line objects (coordinates, colours, styles, texts),
// the six cloud plot series (bit-exact hashes), the edge colours, per-bar candle colours (bias) and the info panel table.
//   node scripts/run-bias-entry-zones-test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BiasEntryZonesIndicator } from '../src/indicators/bias-entry-zones-indicator';
import { setLanguage } from '../src/helpers/translations';
import { CASES, summarize, hashSeries, makeSeries, type BezSummary } from './bez-golden-lib';

const golden: Record<string, BezSummary> = JSON.parse(readFileSync(join(process.env.BEZ_FIXTURES as string, 'bez-golden.json'), 'utf8'));
setLanguage('tr'); // the script's texts are Turkish

let passed = 0, failed = 0;
const counts = { bars: 0, boxes: 0, labels: 0, lines: 0, tableCells: 0, plotBars: 0, colourRuns: 0, cases: 0, wins: 0, losses: 0 };
function test(name: string, fn: () => void): void {
    try { fn(); passed++; console.log('  ok   ' + name); }
    catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + (e as Error).message.split('\n').slice(0, 14).join('\n       ')); }
}

function runNative(c: typeof CASES[number]): BezSummary & { ind: any } {
    const ind = new BiasEntryZonesIndicator(c.params as any);
    ind.setContext({ symbol: c.ticker, timeframe: '15' });
    ind.setMintick(c.mintick);
    if (c.cap) ind.maxObjects = c.cap;
    ind.setData(c.bars as any);
    const a: any = ind;
    const res = a._res, out = a._out;
    const bc = ind.getBarColorOverride();
    const s = summarize(
        c.bars.length,
        { boxes: out.boxes, labels: out.labels, lines: out.lines, tables: ind.getEvoTables() },
        [res.edge, res.e1, res.e2, res.e3, res.hi, res.lo], out.plots[0].title,
        (i) => out.colorTable[out.plots[0].colors[i]],
        bc ? (i) => bc.table[bc.colors[i]] : null,
    );
    return Object.assign(s, { ind });
}

function diffAt(a: unknown[], b: unknown[]): string {
    if (a.length !== b.length) return `length ${a.length} != ${b.length}`;
    for (let i = 0; i < a.length; i++) if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) return `first difference at #${i}:\n  native ${JSON.stringify(a[i])}\n  script ${JSON.stringify(b[i])}`;
    return 'equal';
}

for (const c of CASES) {
    test(`${c.name}: ${c.bars.length} bars identical to the script`, () => {
        const g = golden[c.name];
        assert.ok(g, 'golden missing');
        const s = runNative(c);
        assert.equal(s.n, g.n);
        assert.deepEqual(s.boxes, g.boxes, 'boxes: ' + diffAt(s.boxes, g.boxes));
        assert.deepEqual(s.labels, g.labels, 'labels: ' + diffAt(s.labels, g.labels));
        assert.deepEqual(s.lines, g.lines, 'lines: ' + diffAt(s.lines, g.lines));
        assert.deepEqual(s.tables, g.tables, 'panel: ' + JSON.stringify(s.tables) + '\n  vs ' + JSON.stringify(g.tables));
        assert.deepEqual(s.plots, g.plots, 'cloud plots (edge, 1/3, 2/3, close, hi, lo)');
        assert.equal(s.plotTitle, g.plotTitle);
        assert.deepEqual(s.edgeColors, g.edgeColors, 'edge colours');
        assert.deepEqual(s.barColors, g.barColors, 'bar colours');
        counts.cases++; counts.bars += g.n;
        counts.boxes += g.boxes.length; counts.labels += g.labels.length; counts.lines += g.lines.length;
        counts.tableCells += g.tables.reduce((x: number, t: any) => x + t.cells.length, 0);
        counts.plotBars += g.plots.reduce((x, p) => x + p.finite, 0);
        counts.colourRuns += g.edgeColors.length + (g.barColors?.length ?? 0);
        const tb: any = g.tables[0];
        const st = tb?.cells.find((x: any) => x.row === 5 && x.col === 1)?.text as string | undefined;
        const m = st && /^(\d+) ✓ \/ (\d+) ✕/.exec(st);
        if (m) { counts.wins += +m[1]; counts.losses += +m[2]; }
    });
}

test('hidden indicator: lazy calc gives the same result once shown', () => {
    const c = CASES[0];
    const ind: any = new BiasEntryZonesIndicator({});
    ind.setContext({ symbol: c.ticker, timeframe: '15' });
    ind.setMintick(c.mintick);
    ind.setVisible(false);
    ind.setData(c.bars as any);
    assert.equal(ind._res, null, 'no compute while hidden');
    assert.equal(ind.getBarColorOverride(), null);
    ind.setVisible(true);
    assert.equal(ind._res.n, c.bars.length);
    assert.deepEqual(ind._res.boxes, golden[c.name].boxes);
    assert.equal(hashSeries(ind._res.edge), golden[c.name].plots[0].hash);
});

test('forming bar: re-running the last bar with new values equals a fresh full run (Pine realtime)', () => {
    const c = CASES[1];
    const bars = c.bars.map((b) => ({ ...b }));
    const ind: any = new BiasEntryZonesIndicator({});
    ind.setContext({ symbol: c.ticker, timeframe: '15' });
    ind.setMintick(c.mintick);
    ind.setData(bars as any);
    // the last bar ticks several times (high / low / close change), then closes; each recompute must equal a run on a clean copy
    for (const bump of [0.3, -0.6, 1.1, -0.2]) {
        const last = bars[bars.length - 1];
        last.close = Number((last.close + bump * 10).toFixed(2));
        last.high = Math.max(last.high, last.close);
        last.low = Math.min(last.low, last.close);
        ind.setData(bars as any);
        const fresh: any = new BiasEntryZonesIndicator({});
        fresh.setContext({ symbol: c.ticker, timeframe: '15' });
        fresh.setMintick(c.mintick);
        fresh.setData(bars.map((b) => ({ ...b })) as any);
        assert.deepEqual(ind._res.boxes, fresh._res.boxes);
        assert.deepEqual(ind._res.labels, fresh._res.labels);
        assert.deepEqual(ind.getEvoTables(), fresh.getEvoTables());
    }
});

test('settings: every script input is exposed with the script defaults, groups and ranges', () => {
    const ind: any = new BiasEntryZonesIndicator({});
    const cfg = ind.getSettingsConfig();
    const inputs = cfg.tabs.find((t: any) => t.id === 'inputs');
    const rows = inputs.sections.flatMap((s: any) => s.rows);
    assert.equal(rows.length, 20);
    assert.deepEqual(inputs.sections.map((s: any) => s.title), ['Momentum / Bias', 'Giriş bölgesi', 'Max kâr', 'Trend bulutu', 'Görünüm']);
    const byKey: Record<string, any> = Object.fromEntries(rows.map((r: any) => [r.key, r]));
    const defaults: Record<string, number | boolean> = {
        rsiLen: 14, emaLen: 9, wmaLen: 45, strongUp: 70, strongDn: 30, pivLen: 5, fibA: 0.5, fibB: 0.618, minDepth: 0.236, maxPend: 30, maxTrack: 200,
        showMax: true, pipSize: 0.1, minShow: 0, showCloud: true, c1Len: 50, c2Len: 100, c3Len: 200, colorBars: true, showPanel: true,
    };
    for (const [k, v] of Object.entries(defaults)) { assert.ok(byKey[k], k); assert.equal(ind.getSettingValue(k), v, k); }
    assert.deepEqual([byKey.rsiLen.min, byKey.emaLen.min, byKey.wmaLen.min, byKey.pivLen.min, byKey.maxPend.min, byKey.maxTrack.min, byKey.pipSize.min, byKey.minShow.min, byKey.c1Len.min], [2, 1, 1, 1, 1, 10, 0.00001, 0, 1]);
    assert.deepEqual([byKey.fibA.min, byKey.fibA.max, byKey.fibB.max, byKey.minDepth.max, byKey.fibA.step], [0, 1, 1, 1, 0.01]);
    ind.setData(makeSeries(5, 400, 2000, 0.09, 2) as any);
    assert.equal(ind.setSettingValue('maxPend', 3.7), true);
    assert.equal(ind.getSettingValue('maxPend'), 4);
    assert.equal(ind.setSettingValue('rsiLen', 1), true);
    assert.equal(ind.getSettingValue('rsiLen'), 2); // minval 2
});

test('draw smoke: cloud fills + boxes / lines / labels render without errors; host hooks answer', () => {
    const c = CASES[0];
    const ind: any = new BiasEntryZonesIndicator({});
    ind.setContext({ symbol: c.ticker, timeframe: '15' });
    ind.setData(c.bars as any);
    const calls: string[] = [];
    const ctx: any = new Proxy({}, {
        get(_t, p: string) { if (p === 'measureText') return () => ({ width: 10 }); return (..._a: any[]) => { calls.push(p); }; },
        set() { return true; },
    });
    const ts: any = { barSpacing: 8, visibleRange: () => ({ from: 0, to: c.bars.length - 1 }), coordinateToIndex: (x: number) => x / 8, indexToCoordinate: (i: number) => i * 8 };
    const ps: any = { priceToCoordinate: (p: number) => 4000 - p, precision: () => 2 };
    const warns: unknown[] = [];
    const w = console.warn; console.warn = (...a: unknown[]) => { warns.push(a); };
    try { ind.drawOverlay(ctx, ts, ps, 1, 1, undefined, { mediaSize: { width: 800, height: 400 } }); } finally { console.warn = w; }
    assert.deepEqual(warns, []);
    assert.ok(calls.filter((x) => x === 'fill').length > 20, 'cloud fills drawn');
    assert.ok(calls.includes('fillRect') && calls.includes('strokeRect'), 'zone boxes drawn');
    assert.ok(calls.includes('fillText'), 'labels drawn');
    const bc = ind.getBarColorOverride();
    assert.equal(bc.colors.length, c.bars.length);
    assert.ok(ind.getAutoscaleExtra(0, 500), 'autoscale extra');
    assert.equal(ind.getLegendInfo().title, 'BEZ');
    assert.equal(ind.getEvoTables().length, 1);
    assert.equal(ind.getEvoTables()[0], ind.getEvoTables()[0], 'table object is cached between frames');
    ind.setVisible(false);
    assert.equal(ind.getEvoTables().length, 0);
    assert.equal(ind.getBarColorOverride(), null);
});

test('chart price precision drives the panel price format (format.mintick)', () => {
    const c = CASES[4]; // EURUSD, 5 decimals
    const ind: any = new BiasEntryZonesIndicator({});
    ind.setContext({ symbol: c.ticker, timeframe: '15' });
    ind.setData(c.bars as any);
    const ctx: any = new Proxy({}, { get(_t, p: string) { return p === 'measureText' ? () => ({ width: 10 }) : () => {}; }, set() { return true; } });
    const ts: any = { barSpacing: 8, visibleRange: () => ({ from: 0, to: 100 }), coordinateToIndex: (x: number) => x / 8, indexToCoordinate: (i: number) => i * 8 };
    const ps: any = { priceToCoordinate: (p: number) => 4000 - p, precision: () => 5 };
    ind.drawOverlay(ctx, ts, ps, 1, 1, undefined, { mediaSize: { width: 800, height: 400 } });
    assert.deepEqual(ind.getEvoTables(), golden[c.name].tables);
});

test('serialised options restore an identical indicator', () => {
    const c = CASES[2];
    const a: any = new BiasEntryZonesIndicator(c.params as any);
    const b: any = new BiasEntryZonesIndicator({ ...a.options });
    for (const ind of [a, b]) { ind.setContext({ symbol: c.ticker, timeframe: '15' }); ind.setMintick(c.mintick); ind.setData(c.bars as any); }
    assert.equal(hashSeries(a._res.e2), hashSeries(b._res.e2));
    assert.deepEqual(a._res.labels, b._res.labels);
});

console.log(`\ncompared across ${counts.cases} script runs: ${counts.bars} bars, ${counts.boxes} boxes, ${counts.labels} labels, ${counts.lines} lines, ` +
    `${counts.tableCells} panel cells, ${counts.plotBars} finite cloud-plot values (6 plots, bit-exact hashes), ${counts.colourRuns} colour runs, ` +
    `trades ${counts.wins} wins / ${counts.losses} losses`);
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

// Regenerates scripts/fixtures/bez-golden.json: the ORIGINAL Evo Script (fixtures/bias_entry_zones.pine) run through the Evo engine
// on the synthetic series of bez-golden-lib.ts. Needs the evoscript checkout (not part of this repo):
//   cd <evoscript> && node_modules/.bin/tsx <charting_library>/packages/charts/scripts/bez-golden-gen.ts
// Env: EVOSCRIPT_DIR (default ../../AI_CHARTS/evoscript next to the other projects).
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { normalizeEvoOutput } from '../src/indicators/evo-script-core';
import { CASES, summarize, type BezSummary } from './bez-golden-lib';

const here = dirname(fileURLToPath(import.meta.url));
const EVO = process.env.EVOSCRIPT_DIR || '/Users/mac/Desktop/MY_PROJECTS/AI_CHARTS/evoscript';
const { runFast, compilePine } = await import(pathToFileURL(join(EVO, 'src/index.ts')).href);

const TITLES: Record<string, string> = {
    rsiLen: 'RSI uzunluğu', emaLen: 'RSI EMA (hızlı)', wmaLen: 'RSI WMA (yavaş)', strongUp: 'Güçlü momentum – boğa (RSI ≥)', strongDn: 'Güçlü momentum – ayı (RSI ≤)',
    pivLen: 'Swing pivot uzunluğu', fibA: 'Bölge yakın kenar (retracement)', fibB: 'Bölge uzak kenar (retracement)', minDepth: 'Onay için min. geri çekilme',
    maxPend: 'Dolmamış emir ömrü (bar)', maxTrack: 'Sonuç penceresi (bar)', showMax: 'Max + göster', pipSize: 'Altın pip değeri',
    minShow: 'Bunun altındaki Max + gizle (pip / %)', showCloud: 'Trend bulutunu göster', c1Len: 'MA 1', c2Len: 'MA 2', c3Len: 'MA 3',
    colorBars: "Mumları bias'a göre renklendir", showPanel: 'Bilgi paneli',
};

const src = readFileSync(join(here, 'fixtures/bias_entry_zones.pine'), 'utf8');
const golden: Record<string, BezSummary> = {};
for (const c of CASES) {
    let code = src;
    if (c.cap) code = code.replace('max_boxes_count = 500, max_labels_count = 500, max_lines_count = 500', `max_boxes_count = ${c.cap}, max_labels_count = ${c.cap}, max_lines_count = ${c.cap}`);
    const compiled = compilePine(code);
    const env = { symbol: c.ticker, mintick: c.mintick, timeframe: '15' };
    const probe: any = runFast(compiled, c.bars.slice(0, 5), {}, {}, env);
    const idByTitle = new Map<string, string>((probe.inputs as any[]).map((d) => [d.title, d.id]));
    const inputs: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(c.params)) {
        const id = idByTitle.get(TITLES[k]);
        if (!id) throw new Error(`no input titled ${TITLES[k]}`);
        inputs[id] = v;
    }
    const raw: any = runFast(compiled, c.bars, inputs, {}, env);
    const out = normalizeEvoOutput(raw);
    const n = c.bars.length;
    const plots = out.plots.map((p) => p.values);
    if (plots.length !== 6) throw new Error(`expected 6 plots, got ${plots.length}`);
    const edge = out.plots[0];
    const bcIdx = out.barColors;
    const allNa = bcIdx ? Array.from(bcIdx).every((x) => x === 0xFFFF) : true;
    golden[c.name] = summarize(
        n, out, plots, edge.title,
        (i) => (edge.colors ? (edge.colors[i] === 0xFFFF ? null : out.colorTable[edge.colors[i]]) : edge.color),
        bcIdx && !allNa ? (i) => (bcIdx[i] === 0xFFFF ? null : out.colorTable[bcIdx[i]]) : null,
    );
    console.log(c.name, 'boxes', out.boxes.length, 'labels', out.labels.length, 'lines', out.lines.length, 'table cells', out.tables[0]?.cells.length ?? 0);
}
writeFileSync(join(here, 'fixtures/bez-golden.json'), JSON.stringify(golden, null, 1));
console.log('written');

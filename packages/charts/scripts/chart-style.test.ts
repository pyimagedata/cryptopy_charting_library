// Tests for the time-based chart types (helpers + StyledSeries). Run: node scripts/run-chart-style-test.mjs
import assert from 'node:assert/strict';
import {
    CHART_TYPE_GROUPS, CHART_STYLE_IDS, allChartTypeIds, autoscaleModeFor, isChartStyleId,
    colorByPrevClose, colorByOpenClose, hollowCandleStyle, stepPoints, splitAtBase, baseLevelPrice,
    markerRadius, tickLength, snapLine, isBarColorTarget,
} from '../src/renderers/chart-style-helpers';
import {
    STYLE_SCHEMA, STYLE_ROWS, normalizeChartStyleState, sanitizeStyleOptions, toHexColor, colorAlpha, hexWithAlpha, isValidColor, defaultChartStyleState,
} from '../src/renderers/chart-style-state';
import { LineSeries } from '../src/model/line-series';
import { AreaSeries } from '../src/model/area-series';
import { StyledSeries } from '../src/series/styled-series';
import { BarsRenderer, ColumnsRenderer, HollowCandlesRenderer, HighLowRenderer, StepLineRenderer, createStyleRenderer } from '../src/renderers/chart-style-renderers';
import { CandlestickRenderer } from '../src/renderers/candlestick-renderer';
import { CandlestickSeries } from '../src/model/candlestick-series';
import { TRANSLATIONS } from '../src/helpers/translations';

let passed = 0;
function test(name: string, fn: () => void): void {
    try { fn(); passed++; console.log('ok   - ' + name); } catch (e) { console.log('FAIL - ' + name); console.log(e); process.exitCode = 1; }
}

const C = { up: 'U', down: 'D' };

test('hollow candles: hollow only when close > open, colour by previous close', () => {
    assert.deepEqual(hollowCandleStyle(10, 12, 11, C), { color: 'U', hollow: true });   // close > open, above prev close
    assert.deepEqual(hollowCandleStyle(10, 12, 13, C), { color: 'D', hollow: true });   // close > open but below prev close
    assert.deepEqual(hollowCandleStyle(12, 10, 9, C), { color: 'U', hollow: false });   // close < open, above prev close
    assert.deepEqual(hollowCandleStyle(12, 10, 11, C), { color: 'D', hollow: false });
    assert.equal(hollowCandleStyle(10, 10, 10, C).hollow, false);                        // doji is filled
    assert.equal(hollowCandleStyle(10, 12, null, C).color, 'U');                         // first bar: compares with open
    assert.equal(hollowCandleStyle(12, 10, null, C).color, 'D');
});

test('columns colour: close vs previous close (equal = up)', () => {
    assert.equal(colorByPrevClose(5, 4, 9, C), 'U');
    assert.equal(colorByPrevClose(5, 6, 1, C), 'D');
    assert.equal(colorByPrevClose(5, 5, 1, C), 'U');
    assert.equal(colorByPrevClose(5, null, 6, C), 'D');
    assert.equal(colorByOpenClose(5, 6, C), 'U');
    assert.equal(colorByOpenClose(6, 5, C), 'D');
});

test('step line geometry: horizontal at previous y, then vertical', () => {
    assert.deepEqual(stepPoints([]), []);
    assert.deepEqual(stepPoints([{ x: 1, y: 10 }]), [{ x: 1, y: 10 }]);
    assert.deepEqual(stepPoints([{ x: 0, y: 10 }, { x: 5, y: 20 }, { x: 10, y: 5 }]), [
        { x: 0, y: 10 }, { x: 5, y: 10 }, { x: 5, y: 20 }, { x: 10, y: 20 }, { x: 10, y: 5 },
    ]);
});

test('snapLine puts odd widths on pixel centres and even widths on pixel edges', () => {
    assert.equal(snapLine(10.2, 1), 10.5);
    assert.equal(snapLine(10.8, 1), 10.5);
    assert.equal(snapLine(10.2, 2), 10);
});

test('baseline base level: percentage of the price scale range (independent of the drawn closes)', () => {
    assert.equal(baseLevelPrice(100, 300, 50), 200);
    assert.equal(baseLevelPrice(100, 300, 0), 100);
    assert.equal(baseLevelPrice(100, 300, 100), 300);
    assert.equal(baseLevelPrice(100, 300, 250), 300);   // clamped
    assert.equal(baseLevelPrice(100, 300, 30), 160);
});

test('baseline base level coordinate follows the price scale, not the bars', () => {
    const s = new StyledSeries('baseline', { baseLevelPct: 30 });
    s.setData([{ time: 1, open: 1, high: 2, low: 0, close: 1 }, { time: 2, open: 1, high: 2, low: 0, close: 2 }, { time: 3, open: 1, high: 2, low: 0, close: 1 }]);
    const scale: any = { priceRange: { min: 100, max: 300 }, priceToCoordinate: (p: number) => 1000 - p };
    const ts: any = { indexToCoordinate: (i: number) => i * 10 };
    s.calculateCoordinates(ts, scale, 0, 2);
    assert.equal(s.baseLevelCoordinate, 1000 - 160);
    scale.priceRange = { min: 0, max: 100 };            // panned: new range, level follows the axis
    s.calculateCoordinates(ts, scale, 0, 2);
    assert.equal(s.baseLevelCoordinate, 1000 - 30);
});

test('baseline split at the base level interpolates crossings and keeps sides', () => {
    // y smaller = higher price = above the base. base at y=100
    const segs = splitAtBase([{ x: 0, y: 50 }, { x: 10, y: 150 }, { x: 20, y: 150 }, { x: 30, y: 50 }], 100);
    assert.deepEqual(segs.map(s => s.side), ['top', 'bottom', 'top']);
    assert.deepEqual(segs[0].pts, [{ x: 0, y: 50 }, { x: 5, y: 100 }]);
    assert.deepEqual(segs[1].pts, [{ x: 5, y: 100 }, { x: 10, y: 150 }, { x: 20, y: 150 }, { x: 25, y: 100 }]);
    assert.deepEqual(segs[2].pts, [{ x: 25, y: 100 }, { x: 30, y: 50 }]);
    // no crossing: a single segment
    const one = splitAtBase([{ x: 0, y: 10 }, { x: 5, y: 20 }], 100);
    assert.equal(one.length, 1);
    assert.equal(one[0].side, 'top');
    assert.equal(splitAtBase([], 1).length, 0);
});

test('markers hide when bars are tightly packed', () => {
    assert.equal(markerRadius(3), 0);
    assert.equal(markerRadius(6.9), 0);
    assert.ok(markerRadius(7) >= 2);
    assert.ok(markerRadius(60) <= 4);
    assert.equal(tickLength(2, 1), 0);
    assert.ok(tickLength(10, 1) >= 1);
});

test('autoscale choice per chart type', () => {
    for (const t of ['line', 'area', 'line-markers', 'step-line', 'baseline', 'columns'] as const) assert.equal(autoscaleModeFor(t), 'close', t);
    for (const t of ['bars', 'candles', 'hollow-candles', 'heiken-ashi', 'high-low', 'hlc-area'] as const) assert.equal(autoscaleModeFor(t), 'ohlc', t);
});

const bars = [
    { time: 1, open: 10, high: 30, low: 5, close: 12 },
    { time: 2, open: 12, high: 40, low: 1, close: 20 },
    { time: 3, open: 20, high: 22, low: 15, close: 16 },
];

test('StyledSeries.getPriceRange follows the autoscale mode', () => {
    const range = (style: any) => { const s = new StyledSeries(style); s.setData(bars); return s.getPriceRange(0, 2); };
    assert.deepEqual(range('step-line'), { min: 12, max: 20 });
    assert.deepEqual(range('baseline'), { min: 12, max: 20 });
    assert.deepEqual(range('columns'), { min: 12, max: 20 });
    assert.deepEqual(range('line-markers'), { min: 12, max: 20 });
    assert.deepEqual(range('bars'), { min: 1, max: 40 });
    assert.deepEqual(range('high-low'), { min: 1, max: 40 });
    assert.deepEqual(range('hlc-area'), { min: 1, max: 40 });
    assert.equal(new StyledSeries('columns').getPriceRange(0, 5), null);
});

test('StyledSeries keeps the data 1:1 with the source bars', () => {
    const s = new StyledSeries('bars', { hlcOnly: true });
    s.setData(bars);
    assert.equal(s.data.length, bars.length);
    assert.equal(s.styledOptions.hlcOnly, true);
    assert.equal(s.style, 'bars');
});

test('ChartType list: unique ids, menu order, every style id has a renderer', () => {
    const all = allChartTypeIds();
    assert.deepEqual(all, [
        'bars', 'candles', 'hollow-candles', 'heiken-ashi',
        'line', 'line-markers', 'step-line',
        'area', 'hlc-area', 'baseline',
        'columns', 'high-low',
        'renko', 'line-break',
    ]);
    assert.equal(new Set(all).size, all.length);
    assert.equal(CHART_TYPE_GROUPS.length, 5);
    for (const id of CHART_STYLE_IDS) {
        assert.ok(all.includes(id), id);
        assert.ok(isChartStyleId(id));
        assert.ok(createStyleRenderer(new StyledSeries(id)));
    }
    assert.equal(CHART_STYLE_IDS.length + 4 + 2, all.length); // + candles/line/area/heiken-ashi + renko/line-break
    for (const id of ['candles', 'line', 'area', 'heiken-ashi', 'renko', 'line-break']) assert.ok(!isChartStyleId(id));
});

test('barColor override is exposed through the renderer interface', () => {
    for (const style of ['bars', 'hollow-candles', 'columns', 'high-low'] as const) {
        assert.ok(isBarColorTarget(createStyleRenderer(new StyledSeries(style))), style);
    }
    assert.ok(isBarColorTarget(new CandlestickRenderer(new CandlestickSeries())));
    assert.ok(!isBarColorTarget(createStyleRenderer(new StyledSeries('step-line'))));
    assert.ok(!isBarColorTarget(null));
    assert.ok(BarsRenderer && ColumnsRenderer && HollowCandlesRenderer && HighLowRenderer && StepLineRenderer);
});

test('barColor override reaches the canvas fill colour', () => {
    const fills: string[] = [];
    const ctx: any = { set fillStyle(v: string) { fills.push(v); }, fillRect() { }, beginPath() { }, stroke() { }, moveTo() { }, lineTo() { } };
    const scope: any = { context: ctx, mediaSize: { width: 100, height: 100 }, bitmapSize: { width: 100, height: 100 }, horizontalPixelRatio: 1, verticalPixelRatio: 1 };
    for (const style of ['bars', 'hollow-candles', 'columns', 'high-low'] as const) {
        const s = new StyledSeries(style);
        s.setData(bars);
        const r: any = createStyleRenderer(s);
        r.barColor = (i: number) => (i === 1 ? '#abcdef' : null);
        fills.length = 0;
        const cb = bars.map((b, i) => ({ index: i, x: 10 + i * 10, data: b, openY: 50, highY: 10, lowY: 90, closeY: 40 }));
        r.draw(scope, cb, '#000', 8);
        assert.ok(fills.includes('#abcdef'), style);
        assert.ok(fills.some(f => f !== '#abcdef'), style);
    }
});

test('every new chart type label has a Turkish translation', () => {
    const tr: Record<string, string> = TRANSLATIONS.tr;
    const expected: Record<string, string> = {
        'Bars': 'Barlar', 'Hollow candles': 'İçi boş mumlar', 'Columns': 'Sütunlar', 'High-Low': 'Yüksek-Düşük',
        'Baseline': 'Taban çizgisi', 'Step line': 'Basamaklı çizgi', 'Line with markers': 'İşaretli çizgi', 'HLC area': 'HLC alanı',
    };
    for (const [k, v] of Object.entries(expected)) assert.equal(tr[k], v, k);
});

test('line and area autoscale by close (LineSeries / AreaSeries override)', () => {
    for (const S of [LineSeries, AreaSeries] as const) {
        const ser: any = new S();
        ser.setData(bars);
        assert.deepEqual(ser.getPriceRange(0, 2), { min: 12, max: 20 });
        assert.equal(new (S as any)().getPriceRange(0, 2), null);
    }
    const lineVals: any = new LineSeries();
    lineVals.setData([{ time: 1, value: 3 }, { time: 2, value: 9 }]);
    assert.deepEqual(lineVals.getPriceRange(0, 1), { min: 3, max: 9 });
});

test('chart style state: defaults and unknown input', () => {
    assert.deepEqual(defaultChartStyleState(), { type: 'candles', styles: {} });
    for (const bad of [null, undefined, 5, 'x', [], { type: 'nope' }, { type: 7 }]) {
        assert.deepEqual(normalizeChartStyleState(bad), { type: 'candles', styles: {} });
    }
    assert.equal(normalizeChartStyleState({ type: 'baseline' }).type, 'baseline');
    assert.equal(normalizeChartStyleState(null, 'bars').type, 'bars');   // fallback (old layouts: legacy chartType)
    assert.equal(normalizeChartStyleState(null, 'garbage').type, 'candles');
});

test('chart style state: round trip keeps valid options and drops unknown keys / bad values', () => {
    const input = {
        type: 'baseline',
        styles: {
            baseline: { baseLevelPct: 30, topLineColor: '#112233', topFillColor: 'rgba(1, 2, 3, 0.3)', evil: 'x', bottomLineColor: 'javascript:alert(1)', lineWidth: 99 },
            bars: { hlcOnly: true, upColor: 'red', downColor: '#abc' },
            candles: { upColor: '#010203', wickVisible: false, borderVisible: 'yes' },
            'heiken-ashi': { upColor: '#0f0' },
            bogus: { upColor: '#fff' },
            columns: 'nope',
        },
        derived: { kagi: { box: 5 } },
    };
    const n = normalizeChartStyleState(input);
    assert.equal(n.type, 'baseline');
    assert.deepEqual(n.styles.baseline, { baseLevelPct: 30, topLineColor: '#112233', topFillColor: 'rgba(1, 2, 3, 0.3)', lineWidth: 6 });
    assert.deepEqual(n.styles.bars, { hlcOnly: true, downColor: '#abc' });
    assert.deepEqual(n.styles.candles, { upColor: '#010203', wickVisible: false });
    assert.deepEqual(n.styles['heiken-ashi'], { upColor: '#0f0' });
    assert.equal((n.styles as any).bogus, undefined);
    assert.equal(n.styles.columns, undefined);
    assert.deepEqual(n.derived, { kagi: { box: 5 } }); // unknown (later) derived members are carried through
    // JSON round trip is stable
    assert.deepEqual(normalizeChartStyleState(JSON.parse(JSON.stringify(n))), n);
});

test('oversized derived blob is dropped', () => {
    const big = { derived: { x: 'a'.repeat(9000) } };
    assert.equal(normalizeChartStyleState(big).derived, undefined);
    assert.deepEqual(normalizeChartStyleState({ derived: { x: 'a'.repeat(100) } }).derived, { x: 'a'.repeat(100) });
});

test('baseLevelPct is clamped to 0..100 and must be a finite number', () => {
    assert.equal(sanitizeStyleOptions('baseline', { baseLevelPct: 150 }).baseLevelPct, 100);
    assert.equal(sanitizeStyleOptions('baseline', { baseLevelPct: -5 }).baseLevelPct, 0);
    assert.equal(sanitizeStyleOptions('baseline', { baseLevelPct: NaN }).baseLevelPct, undefined);
    assert.equal(sanitizeStyleOptions('baseline', { baseLevelPct: '30' }).baseLevelPct, undefined);
});

test('style schema covers every chart type and every settings row key is allowed', () => {
    for (const id of allChartTypeIds()) assert.ok(STYLE_SCHEMA[id], id);
    for (const [id, rows] of Object.entries(STYLE_ROWS)) {
        const keys = Object.keys((STYLE_SCHEMA as any)[id]);
        for (const r of rows!) {
            const used = r.kind === 'updown' ? [r.up, r.down] : [r.key];
            for (const k of used) assert.ok(keys.includes(k), `${id}.${k}`);
        }
    }
    // every StyledSeries option that a row edits is a real StyledSeries option
    for (const id of CHART_STYLE_IDS) {
        const o = new StyledSeries(id).styledOptions as any;
        for (const k of Object.keys(STYLE_SCHEMA[id])) assert.ok(k in o, `${id}.${k}`);
    }
});

test('colour helpers', () => {
    assert.ok(isValidColor('#abc') && isValidColor('rgba(1, 2, 3, 0.5)') && !isValidColor('red') && !isValidColor('url(x)'));
    assert.equal(toHexColor('#ABC'), '#aabbcc');
    assert.equal(toHexColor('rgba(38, 166, 154, 0.25)'), '#26a69a');
    assert.equal(toHexColor('nope'), null);
    assert.equal(colorAlpha('rgba(38, 166, 154, 0.25)'), 0.25);
    assert.equal(colorAlpha('#26a69a'), 1);
    assert.equal(hexWithAlpha('#26a69a', 0.25), 'rgba(38, 166, 154, 0.25)');
});

console.log(`${passed} passed`);

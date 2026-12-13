// Regression: a hidden indicator (eye off / hidden by "visibility on intervals") must not run calculate().
//   node scripts/run-indicator-hidden-calc-test.mjs
import assert from 'node:assert/strict';
import type { BarData } from '../src/model/types';
import { Indicator, OverlayIndicator } from '../src/indicators/indicator';
import { AutoFibIndicator } from '../src/indicators/auto-fib-indicator';
import { ABCDPatternIndicator } from '../src/indicators/abcd-pattern-indicator';
import { CandlestickPatternsIndicator } from '../src/indicators/candlestick-patterns-indicator';
import { BBIndicator } from '../src/indicators/bb-indicator';
import { AlphaTrendIndicator } from '../src/indicators/alpha-trend-indicator';
import { EMAIndicator } from '../src/indicators/ema-indicator';
import { BobbinIndicator } from '../src/indicators/bobbin-indicator';
import { ChartPatternsIndicator } from '../src/indicators/chart-patterns-indicator';
import { DeMarkPivotIndicator } from '../src/indicators/demark-pivot-indicator';
import { DivergenceIndicator } from '../src/indicators/divergence-indicator';
import { EqHLIndicatorV2 } from '../src/indicators/eqhl-v2-indicator';
import { FixedRangeVolumeProfileIndicator } from '../src/indicators/fixed-range-volume-profile-indicator';
import { FvgInversionIndicator } from '../src/indicators/fvg-inversion-indicator';
import { HarmonicPatternIndicator } from '../src/indicators/harmonic-pattern-indicator';
import { FVGIndicator } from '../src/indicators/fvg-indicator';
import { IchimokuIndicator } from '../src/indicators/ichimoku-indicator';
import { HalfTrendIndicator } from '../src/indicators/halftrend-indicator';
import { JudasSwingIndicator } from '../src/indicators/judas-swing-indicator';
import { MACDIndicator } from '../src/indicators/macd-indicator';
import { RSIIndicator } from '../src/indicators/rsi-indicator';
import { ParabolicSARIndicator } from '../src/indicators/parabolic-sar-indicator';
import { MostIndicator } from '../src/indicators/most-indicator';
import { SMCIndicator } from '../src/indicators/smc-indicator';
import { SessionVolumeProfileIndicator } from '../src/indicators/session-volume-profile-indicator';
import { PivotPointsIndicator } from '../src/indicators/pivot-points-indicator';
import { SMAIndicator } from '../src/indicators/sma-indicator';
import { StochRSIIndicator } from '../src/indicators/stoch-rsi-indicator';
import { StochIndicator } from '../src/indicators/stoch-indicator';
import { SMTDivergenceIndicator } from '../src/indicators/smt-divergence-indicator';
import { SuperTrendIndicator } from '../src/indicators/supertrend-indicator';
import { TdojiSRIndicator } from '../src/indicators/tdoji-sr-indicator';
import { VolumeIndicator } from '../src/indicators/volume-indicator';
import { ZigZagIndicator } from '../src/indicators/zigzag-indicator';
import { TrendlineBreakoutIndicator } from '../src/indicators/trendline-breakout-indicator';
import { ZigZagTrendlineIndicator } from '../src/indicators/zigzag-trendline-indicator';
import { SessionsIndicator } from '../src/indicators/sessions-indicator';
import { PrevLevelsIndicator } from '../src/indicators/prev-levels-indicator';
import { AdrLevelsIndicator } from '../src/indicators/adr-levels-indicator';
import { VisibleRangeVolumeProfileIndicator } from '../src/indicators/visible-range-volume-profile-indicator';

const CLASSES: Array<[string, new () => Indicator]> = [
    ['AutoFib', AutoFibIndicator], ['ABCD', ABCDPatternIndicator], ['CandlestickPatterns', CandlestickPatternsIndicator],
    ['BB', BBIndicator], ['AlphaTrend', AlphaTrendIndicator], ['EMA', EMAIndicator], ['Bobbin', BobbinIndicator],
    ['ChartPatterns', ChartPatternsIndicator], ['DeMarkPivot', DeMarkPivotIndicator], ['Divergence', DivergenceIndicator],
    ['EqHLv2', EqHLIndicatorV2], ['FixedRangeVP', FixedRangeVolumeProfileIndicator], ['FvgInversion', FvgInversionIndicator],
    ['Harmonic', HarmonicPatternIndicator], ['FVG', FVGIndicator], ['Ichimoku', IchimokuIndicator], ['HalfTrend', HalfTrendIndicator],
    ['JudasSwing', JudasSwingIndicator], ['MACD', MACDIndicator], ['RSI', RSIIndicator], ['ParabolicSAR', ParabolicSARIndicator],
    ['MOST', MostIndicator], ['SMC', SMCIndicator], ['SessionVP', SessionVolumeProfileIndicator], ['PivotPoints', PivotPointsIndicator],
    ['SMA', SMAIndicator], ['StochRSI', StochRSIIndicator], ['Stoch', StochIndicator], ['SMTDivergence', SMTDivergenceIndicator],
    ['SuperTrend', SuperTrendIndicator], ['TdojiSR', TdojiSRIndicator], ['Volume', VolumeIndicator], ['ZigZag', ZigZagIndicator],
    ['TrendlineBreakout', TrendlineBreakoutIndicator], ['Sessions', SessionsIndicator], ['PrevLevels', PrevLevelsIndicator],
    ['ADR', AdrLevelsIndicator], ['VisibleRangeVP', VisibleRangeVolumeProfileIndicator], ['ZigZagTrendline', ZigZagTrendlineIndicator],
];

function bars(n: number, seed = 1): BarData[] {
    const out: BarData[] = [];
    let p = 100, s = seed;
    const rnd = () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
    for (let i = 0; i < n; i++) {
        const o = p, c = o + (rnd() - 0.5) * 4 + Math.sin(i / 15) * 0.8;
        out.push({ time: 1_700_000_000 + i * 3600, open: o, high: Math.max(o, c) + rnd() * 1.5, low: Math.min(o, c) - rnd() * 1.5, close: c, volume: 100 + rnd() * 50 } as BarData);
        p = c;
    }
    return out;
}

function counted(ind: Indicator): { hidden: number; total: number } {
    const c = { hidden: 0, total: 0 };
    const orig = ind.calculate.bind(ind);
    ind.calculate = (d: BarData[]) => { c.total++; if (!ind.shown) c.hidden++; orig(d); };
    return c;
}

/** Everything a chart does to an indicator while it is hidden (no data reads: those compute on demand by design) */
function hiddenActivity(ind: Indicator, base: BarData[]): void {
    ind.setData(base);
    const tick = base.slice();
    for (let k = 0; k < 3; k++) {
        const last = tick[tick.length - 1];
        tick[tick.length - 1] = { ...last, close: last.close + 0.3 * (k + 1), high: last.high + 0.5 };
        ind.setData(tick);
    }
    ind.setData([...tick, { ...tick[tick.length - 1], time: tick[tick.length - 1].time + 3600 }]);
    ind.getRange({ from: 10, to: 100 });
    ind.getLegendInfo(null);
    ind.getLegendInfo(50);
    ind.getDescription(20);
    ind.supportsPrecision();
    ind.applyOptions({});
    ind.setCommonSetting('precision', 2);
    // settings: every numeric / boolean option and the known select keys, through setSettingValue
    const SELECTS: Record<string, string> = { dayStart: 'utc', preset: 'killzones', lineStyle: 'dashed', placement: 'left' };
    for (const [k, v] of Object.entries((ind as any)._getAllOptions())) {
        if (k === 'visible' || k === 'precision') continue;
        let nv: unknown;
        if (typeof v === 'number') nv = v + 1;
        else if (typeof v === 'boolean') nv = !v;
        else if (typeof v === 'string' && SELECTS[k]) nv = SELECTS[k];
        else continue;
        try { ind.setSettingValue(k, nv); } catch { /* option not accepted */ }
    }
    // chart context (symbol / timeframe change)
    const sc = (ind as any).setContext;
    if (typeof sc === 'function') {
        sc.call(ind, { symbol: 'AAA', timeframe: '60', exchange: 'X' });
        sc.call(ind, { symbol: 'BBB', timeframe: '15', exchange: 'X' });
        ind.setData(base);
        sc.call(ind, { symbol: 'BBB', timeframe: '60', exchange: 'X' });
    }
    ind.recalculate();
}

let passed = 0, failed = 0;
function test(name: string, fn: () => void): void {
    try { fn(); passed++; console.log('  ok   ' + name); }
    catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + (e as Error).message.split('\n').join('\n       ')); }
}

const base = bars(300);
/** Snapshot of everything the indicator holds (outputs, caches, zones, labels), minus ids / delegates / source bars */
function strip(ind: Indicator): string {
    const seen = new WeakSet<object>();
    const SKIP = new Set(['_dataChanged', '_calcStale', '_calcRunning', '_sourceData', '_timer', '_ensureTimer', '_pollTimer', 'id', '_remote', 'noticeSlot', '_ctx', '_autoKey', '_stale']);
    return JSON.stringify(ind, function (this: any, k, v) {
        if (SKIP.has(k)) return undefined;
        if (typeof v === 'function') return undefined;
        if (v instanceof Map) return [...v.entries()];
        if (v instanceof Set) return [...v];
        if (ArrayBuffer.isView(v)) return Array.from(v as any);
        if (v && typeof v === 'object') { if (seen.has(v)) return '[cycle]'; seen.add(v); }
        return typeof v === 'number' && !Number.isFinite(v) ? String(v) : v;
    });
}

for (const [name, Ctor] of CLASSES) {
    test(`${name}: eye off -> no calculate while hidden, shows correct values afterwards`, () => {
        const ind = new Ctor();
        const c = counted(ind);
        ind.setVisible(false);
        hiddenActivity(ind, base);
        assert.equal(c.hidden, 0, `calculate() ran ${c.hidden}x while hidden`);
        assert.equal(c.total, 0);
        // show again: computes immediately and matches an always-visible reference
        ind.setVisible(true);
        const ref = new Ctor();
        hiddenActivity(ref, base);
        assert.ok(c.total >= 1, 'no compute on show');
        assert.ok(strip(ind).length > 200, 'snapshot too small to mean anything');
        const a = strip(ind), b = strip(ref);
        let d = 0; while (d < a.length && a[d] === b[d]) d++;
        assert.ok(a === b, `stale output after show, first diff @${d}: got ...${a.slice(Math.max(0, d - 60), d + 80)} expected ...${b.slice(Math.max(0, d - 60), d + 80)}`);
    });
}

// A typical draft: overrides setData, calls calculate() itself (also from its setting handler), never uses _recalc
class DraftLike extends OverlayIndicator {
    runs = 0; runsHidden = 0; out: number[] = [];
    constructor() { super({ name: 'DraftLike' }); }
    setData(d: BarData[]): void { (this as any)._sourceData = d; this.calculate(d); this.dataChanged.fire(); }
    setSettingValue(_k: string, _v: any): boolean { const sd = (this as any)._sourceData; if (sd.length) this.calculate(sd); return true; }
    calculate(d: BarData[]): void {
        this.runs++; if (!this.shown) this.runsHidden++;
        this.out = d.map(b => b.close);
        (this as any)._data = d.map(b => ({ time: b.time, value: b.close }));
    }
    getDescription(): string { return 'draft'; }
}

test('draft-like subclass (overrides setData, calls calculate itself): idle while hidden, catches up when shown', () => {
    const d = new DraftLike();
    d.setVisible(false);
    d.setData(base); d.setData(base.slice(0, 250)); d.setSettingValue('x', 1);
    d.calculate(base); // host-style direct call
    assert.equal(d.runs, 0, `calculate body ran ${d.runs}x while hidden`);
    d.setVisible(true);
    assert.equal(d.runs, 1, 'must compute once, immediately, on show');
    assert.equal(d.out.length, 300);
    assert.equal(d.runsHidden, 0);
    // visible again: direct calls run normally
    d.calculate(base.slice(0, 100));
    assert.equal(d.runs, 2);
    // hidden reader (alert / MCP) computes on demand
    d.setVisible(false);
    d.setData(base);
    assert.equal(d.runs, 2);
    assert.equal(d.data.length, 300);
    assert.equal(d.runs, 3);
});

test('hidden by intervals: no calculate, computes on timeframe match', () => {
    const ind = new RSIIndicator();
    const c = counted(ind);
    ind.setTimeframe('60');
    ind.setCommonSetting('intervalsVisibilities', { minutes: false, hours: false });
    assert.equal(ind.shown, false);
    hiddenActivity(ind, base);
    assert.equal(c.hidden, 0);
    ind.setCommonSetting('intervalsVisibilities', undefined);
    assert.equal(ind.shown, true);
    assert.ok(c.total >= 1);
    assert.equal((ind as any)._data.length, 301);
});

test('hidden indicator whose data is read explicitly still computes on demand (alerts)', () => {
    const ind = new RSIIndicator();
    ind.setVisible(false);
    ind.setData(base);
    assert.equal((ind as any)._data.length, 0);
    assert.equal(ind.data.length, 300);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

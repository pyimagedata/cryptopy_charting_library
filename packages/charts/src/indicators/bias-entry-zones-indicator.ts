/**
 * Bias Entry Zones (BEZ): limit entry zone for the first pullback after the trend bias flips. RSI / EMA / WMA momentum,
 * swing-structure filter, zone box with a mid line and an invalidation line, B / S labels, win / loss markers,
 * "Max +" labels, a trend cloud, bias-coloured candles and a top-right info panel.
 *
 * The math lives in bias-entry-zones-math.ts (a bar-by-bar port of the Evo Script source, equivalence-tested against
 * the script engine). Objects are handed to the Evo Script renderer (boxes, lines, labels, plot) and table overlay, so
 * they look exactly like the script does on the chart; the cloud fills (per-bar colours) are drawn here.
 */

import { OverlayIndicator, IndicatorOptions, IndicatorRange } from './indicator';
import { BarData } from '../model/data';
import { TimeScale } from '../model/time-scale';
import { PriceScale } from '../model/price-scale';
import { t, getCurrentLanguage } from '../helpers/translations';
import { IndicatorLegendInfo, legendBarIndex } from './legend-info';
import {
    IndicatorSettingsConfig, createInputsTab, createVisibilityTab,
    checkboxRow, numberRow,
} from '../gui/indicator_settings';
import { EvoOutput, EvoTable, EvoTableCell, normalizeEvoOutput } from './evo-script-core';
import { drawEvoOutput, evoVisibleRange } from './evo-script-render';
import type { AutoscaleExtra } from '../model/chart-model';
import {
    BezParams, BezResult, BezPanelState, DEFAULT_BEZ_PARAMS, computeBiasEntryZones, bezColor, bezMintick, bezFixedPattern,
    BEZ_BULL, BEZ_BEAR, BEZ_NEU,
} from './bias-entry-zones-math';

export interface BiasEntryZonesOptions extends IndicatorOptions, BezParams {}

const DEFAULT_OPTIONS: Partial<BiasEntryZonesOptions> = {
    name: 'Bias Entry Zones',
    visible: true,
    color: BEZ_BULL,
    lineWidth: 1,
    ...DEFAULT_BEZ_PARAMS,
};

const PARAM_KEYS = Object.keys(DEFAULT_BEZ_PARAMS) as Array<keyof BezParams>;
const INT_KEYS = new Set<string>(['rsiLen', 'emaLen', 'wmaLen', 'pivLen', 'maxPend', 'maxTrack', 'c1Len', 'c2Len', 'c3Len']);
const BOOL_KEYS = new Set<string>(['showMax', 'showCloud', 'colorBars', 'showPanel']);
const INT_MIN: Record<string, number> = {
    rsiLen: 2, emaLen: 1, wmaLen: 1, pivLen: 1, maxPend: 1, maxTrack: 10, c1Len: 1, c2Len: 1, c3Len: 1,
};

/** Band fills of the trend cloud: top plot, bottom plot, colour alpha (transparency) while above / below the MAs */
const CLOUD_ALPHA = [70, 83, 93];

export class BiasEntryZonesIndicator extends OverlayIndicator {
    private _cfg: BiasEntryZonesOptions;
    private _res: BezResult | null = null;
    private _out: EvoOutput | null = null;
    private _barColors: { colors: Uint16Array; table: string[]; offset: number } | null = null;
    private _ticker = '';
    /** Explicit tick size (tests / hosts); null = derived from the chart price scale */
    private _mintick: number | null = null;
    private _autoDecimals: number | null = null;
    private _table: EvoTable | null = null;
    private _tableKey = '';
    /** Test hook: cap of live objects per kind (script: 500) */
    maxObjects = 500;

    constructor(options: Partial<BiasEntryZonesOptions> = {}) {
        super({ ...DEFAULT_OPTIONS, ...options });
        this._cfg = { ...DEFAULT_OPTIONS, ...this._options } as BiasEntryZonesOptions;
    }

    protected _getAllOptions(): Record<string, any> {
        return { ...this._cfg };
    }

    /** Symbol of the chart (ticker without the exchange prefix); XAU / GOLD switches "Max +" to pips */
    setContext(ctx: { symbol: string; timeframe: string; exchange?: string; end?: number }): void {
        const s = String(ctx.symbol || '');
        const tk = (s.includes(':') ? s.slice(s.lastIndexOf(':') + 1) : s).toUpperCase();
        if (tk === this._ticker) return;
        const wasGold = this._isGold(this._ticker);
        this._ticker = tk;
        if (wasGold !== this._isGold(tk)) this.recalculate();
    }

    private _isGold(tk: string): boolean { return tk.includes('XAU') || tk.includes('GOLD'); }

    /** Tick size for the price texts of the panel (null = follow the chart price scale) */
    setMintick(mintick: number | null): void {
        this._mintick = mintick !== null && mintick > 0 ? mintick : null;
        this._tableKey = '';
    }

    private get _tick(): number {
        if (this._mintick !== null) return this._mintick;
        return Number(`1e-${this._autoDecimals ?? 2}`);
    }

    getSettingsConfig(): IndicatorSettingsConfig {
        return {
            name: this.name,
            tabs: [
                createInputsTab([
                    {
                        title: t('Momentum / Bias'),
                        rows: [
                            numberRow('rsiLen', t('RSI length'), 2, undefined, 1),
                            numberRow('emaLen', t('RSI EMA (fast)'), 1, undefined, 1),
                            numberRow('wmaLen', t('RSI WMA (slow)'), 1, undefined, 1),
                            numberRow('strongUp', t('Strong momentum - bull (RSI >=)'), undefined, undefined, 1),
                            numberRow('strongDn', t('Strong momentum - bear (RSI <=)'), undefined, undefined, 1),
                            numberRow('pivLen', t('Swing pivot length'), 1, undefined, 1),
                        ],
                    },
                    {
                        title: t('Entry zone'),
                        rows: [
                            numberRow('fibA', t('Zone near edge (retracement)'), 0, 1, 0.01),
                            numberRow('fibB', t('Zone far edge (retracement)'), 0, 1, 0.01),
                            numberRow('minDepth', t('Min. pullback for confirmation'), 0, 1, 0.01),
                            numberRow('maxPend', t('Unfilled order lifetime (bars)'), 1, undefined, 1),
                            numberRow('maxTrack', t('Result window (bars)'), 10, undefined, 1),
                        ],
                    },
                    {
                        title: t('Max profit'),
                        rows: [
                            checkboxRow('showMax', t('Show Max +'), true),
                            numberRow('pipSize', t('Gold pip value'), 0.00001, undefined, 0.01),
                            numberRow('minShow', t('Hide Max + below this (pip / %)'), 0, undefined, 0.1),
                        ],
                    },
                    {
                        title: t('Trend cloud'),
                        rows: [
                            checkboxRow('showCloud', t('Show trend cloud'), true),
                            numberRow('c1Len', 'MA 1', 1, undefined, 1),
                            numberRow('c2Len', 'MA 2', 1, undefined, 1),
                            numberRow('c3Len', 'MA 3', 1, undefined, 1),
                        ],
                    },
                    {
                        title: t('Appearance'),
                        rows: [
                            checkboxRow('colorBars', t('Colour candles by bias'), true),
                            checkboxRow('showPanel', t('Info panel'), true),
                        ],
                    },
                ]),
                createVisibilityTab(),
            ],
        };
    }

    setSettingValue(key: string, value: any): boolean {
        let v = value;
        if (BOOL_KEYS.has(key)) v = !!value;
        else if ((PARAM_KEYS as string[]).includes(key) || key === 'lineWidth') {
            v = Number(value);
            if (!Number.isFinite(v)) return false;
            if (INT_KEYS.has(key)) v = Math.max(INT_MIN[key] ?? 1, Math.round(v));
        }
        (this._cfg as any)[key] = v;
        (this._options as any)[key] = v;
        const needsRecalc = (PARAM_KEYS as string[]).includes(key);
        if (needsRecalc && this._sourceData.length > 0) this.recalculate();
        else this._dataChanged.fire();
        return needsRecalc;
    }

    private _params(): BezParams {
        const p = {} as Record<string, number | boolean>;
        for (const k of PARAM_KEYS) {
            const raw = (this._cfg as any)[k];
            const def = (DEFAULT_BEZ_PARAMS as any)[k];
            if (typeof def === 'boolean') p[k] = raw === undefined ? def : !!raw;
            else {
                let v = Number(raw);
                if (!Number.isFinite(v)) v = def;
                if (INT_KEYS.has(k)) v = Math.max(INT_MIN[k] ?? 1, Math.round(v));
                p[k] = v;
            }
        }
        return p as unknown as BezParams;
    }

    calculate(sourceData: BarData[]): void {
        this._sourceData = sourceData;
        const n = sourceData.length;
        const params = this._params();
        const res = computeBiasEntryZones(sourceData, params, { ticker: this._ticker, maxObjects: this.maxObjects });
        this._res = res;

        // per-bar data (legend / snap): the cloud edge
        const data = new Array(n);
        for (let i = 0; i < n; i++) data[i] = { time: sourceData[i].time, value: res.edge[i] };
        this._data = data;

        // Evo output skeleton: boxes / lines / labels / the edge plot
        const out = normalizeEvoOutput({ meta: { title: 'Bias Entry Zones', shortTitle: 'BEZ', overlay: true, contract: 5 } });
        out.boxes = res.boxes;
        out.lines = res.lines;
        out.labels = res.labels;
        const up = bezColor(BEZ_BULL, 20), dn = bezColor(BEZ_BEAR, 20);
        out.colorTable = [up, dn];
        const idx = new Uint16Array(n);
        for (let i = 0; i < n; i++) idx[i] = res.cUp[i] ? 0 : 1;
        out.plots = [{
            title: t('Cloud edge'), values: res.edge, color: dn, linewidth: 1, style: 'linebr', display: 'all',
            histbase: 0, colors: idx, offset: 0, trackprice: false, join: false,
        }];
        this._out = out;

        // candle colours by bias
        if (params.colorBars) {
            const ci = new Uint16Array(n);
            for (let i = 0; i < n; i++) ci[i] = res.bias[i] === 1 ? 0 : res.bias[i] === -1 ? 1 : 2;
            this._barColors = { colors: ci, table: [BEZ_BULL, BEZ_BEAR, BEZ_NEU], offset: 0 };
        } else {
            this._barColors = null;
        }
        this._table = null;
        this._tableKey = '';
    }

    getRange(): IndicatorRange {
        if (this._sourceData.length === 0) return { min: 0, max: 100 };
        let min = Infinity, max = -Infinity;
        for (const bar of this._sourceData) {
            if (bar.low < min) min = bar.low;
            if (bar.high > max) max = bar.high;
        }
        return min === Infinity ? { min: 0, max: 100 } : { min, max };
    }

    getLegendInfo(index?: number | null): IndicatorLegendInfo {
        const res = this._res;
        const i = legendBarIndex(this._data.length, index);
        const plots = [];
        if (res && i >= 0 && Number.isFinite(res.edge[i])) plots.push({ color: res.cUp[i] ? BEZ_BULL : BEZ_BEAR, value: res.edge[i] });
        return { title: 'BEZ', params: [], plots, precision: this._options.precision };
    }

    getDescription(index?: number): string {
        const res = this._res;
        const n = this._sourceData.length;
        if (!res || n === 0) return 'BEZ';
        const i = (index !== undefined && index >= 0 && index < n) ? index : n - 1;
        const b = res.bias[i];
        return `BEZ | ${b === 1 ? t('Bias bullish') : b === -1 ? t('Bias bearish') : t('Neutral')}`;
    }

    // --- host hooks (duck-typed by the pane widget / chart widget) ---

    /** Candle colour override by bias (null while hidden or switched off) */
    getBarColorOverride(): { colors: Uint16Array; table: string[]; offset: number } | null {
        return this.shown ? this._barColors : null;
    }

    /** Boxes, lines, labels and the cloud edge take part in the main price scale autoscale, like Evo Script overlays */
    getAutoscaleExtra(from: number, to: number): AutoscaleExtra | null {
        if (!this._out) return null;
        const r = evoVisibleRange(this._out, from, to, this._sourceData.length);
        return r ? { min: r.min, max: r.max, padTopPx: r.padTopPx, padBottomPx: r.padBottomPx } : null;
    }

    /** Info panel (top right); one cached object until data / language / tick size change (the table overlay compares identity) */
    getEvoTables(): EvoTable[] {
        if (!this.shown || !this._res || !this._cfg.showPanel || this._sourceData.length === 0) return [];
        const key = `${getCurrentLanguage()}|${this._tick}`;
        if (!this._table || key !== this._tableKey) {
            this._table = this._buildTable(this._res.panel, this._tick);
            this._tableKey = key;
        }
        return [this._table];
    }

    private _buildTable(s: BezPanelState, tick: number): EvoTable {
        const fmt = (v: number) => bezMintick(v, tick);
        const sTxt = ({
            0: t('Waiting for momentum'), 1: t('Forming'), 2: t('Ready (limit)'), 3: t('Confirmed - unfilled'),
            4: t('In trade'), 6: t('Successful - tracking'),
        } as Record<number, string>)[s.zs] ?? t('No zone');
        const hasZone = s.zs >= 1 && s.zs <= 4 && !Number.isNaN(s.zNear);
        const zTxt = hasZone
            ? fmt(Math.min(s.zNear, s.zFar)) + ' – ' + fmt(Math.max(s.zNear, s.zFar)) + '  ★ ' + fmt(s.zMid)
            : '—';
        const iTxt = s.zs !== 5 && !Number.isNaN(s.zOrg) ? fmt(s.zOrg) : '—';
        const tot = s.wins + s.losses;
        const stTxt = `${s.wins} ✓ / ${s.losses} ✕` + (tot > 0 ? `  (${bezFixedPattern((s.wins * 100) / tot, 1)}%)` : '');
        let lastRes = '—';
        const lr = s.lastRes;
        if (lr.kind === 'win') lastRes = '✓ ' + (lr.dir === 1 ? 'Buy' : 'Sell');
        else if (lr.kind === 'loss') lastRes = '✕ ' + (lr.dir === 1 ? 'Buy' : 'Sell') + (lr.reverse ? ` (${t('reverse bias')})` : '');
        else if (lr.kind === 'cancel') lastRes = t('Cancelled (unfilled)');
        const lastMax = s.lastMax || '—';
        const rows: Array<[string, string, string]> = [
            [t('Bias'), s.bias === 1 ? t('Bias bullish') : s.bias === -1 ? t('Bias bearish') : t('Neutral'), s.bias === 1 ? BEZ_BULL : s.bias === -1 ? BEZ_BEAR : BEZ_NEU],
            [t('Zone'), sTxt, '#FFFFFF'],
            [t('Range'), zTxt, '#FFFFFF'],
            [t('Invalidation'), iTxt, '#FFFFFF'],
            [t('Last trade'), lastRes + '  ' + lastMax, '#FFFFFF'],
            [t('Statistics'), stTxt, '#FFFFFF'],
        ];
        const cells: EvoTableCell[] = [];
        rows.forEach(([k, v, vc], i) => {
            cells.push({ col: 0, row: i, text: k, textColor: '#787B86', textHalign: 'left', textSize: 'small' });
            cells.push({ col: 1, row: i, text: v, textColor: vc, textHalign: 'left', textSize: 'small' });
        });
        return {
            position: 'top_right', columns: 2, rows: 6, bgcolor: bezColor('#131722', 10), borderColor: '#363A45', borderWidth: 1,
            frameWidth: 0, forceOverlay: false, cells,
        };
    }

    // --- drawing ---

    drawOverlay(ctx: CanvasRenderingContext2D, timeScale: TimeScale, priceScale: PriceScale, hpr: number, vpr: number, _vr?: unknown, scope?: any, _topInset = 0): void {
        const out = this._out, res = this._res;
        const n = this._sourceData.length;
        if (!out || !res || n === 0) return;
        const width = scope?.mediaSize?.width ?? ctx.canvas.width / hpr;
        const height = scope?.mediaSize?.height ?? ctx.canvas.height / vpr;

        // tick size follows the chart's price precision (panel texts use format.mintick)
        const dec = priceScale.precision();
        if (this._mintick === null && dec !== null && dec !== this._autoDecimals) {
            this._autoDecimals = dec;
            this._tableKey = '';
            queueMicrotask(() => this._dataChanged.fire());
        }

        try {
            if (this._cfg.showCloud) this._drawCloud(ctx, timeScale, priceScale, hpr, vpr, width, height, res);
            drawEvoOutput({
                ctx, timeScale, priceScale, hpr, vpr, width, height, bars: this._sourceData, out,
                runLen: n, pane: false, topInset: 0, dark: this.theme !== 'light',
            });
        } catch (e) {
            console.warn('bias-entry-zones render failed', e);
        }
    }

    /** Three graded fills between the edge and the close plus the grey band while price sits inside the MAs; colour per bar */
    private _drawCloud(ctx: CanvasRenderingContext2D, ts: TimeScale, ps: PriceScale, hpr: number, vpr: number, width: number, height: number, res: BezResult): void {
        const vr = ts.visibleRange();
        if (!vr) return;
        const n = res.n;
        const a = Math.max(0, Math.floor(vr.from as number) - 1);
        const b = Math.min(n - 1, Math.ceil(vr.to as number) + 1);
        if (b <= a) return;
        const X = (i: number) => (ts.indexToCoordinate(i as any) as number) * hpr;
        const Y = (p: number) => (ps.priceToCoordinate(p) as number) * vpr;
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, width * hpr, height * vpr);
        ctx.clip();
        const up = res.cUp;
        const bands: Array<[Float64Array, Float64Array, number]> = [
            [res.edge, res.e1, CLOUD_ALPHA[0]], [res.e1, res.e2, CLOUD_ALPHA[1]], [res.e2, res.e3, CLOUD_ALPHA[2]],
        ];
        const bull = CLOUD_ALPHA.map((al) => bezColor(BEZ_BULL, al));
        const bear = CLOUD_ALPHA.map((al) => bezColor(BEZ_BEAR, al));
        bands.forEach(([top, bot], k) => {
            this._fillBand(ctx, a, b, top, bot, (i) => (up[i] ? bull[k] : bear[k]), X, Y);
        });
        const grey = bezColor(BEZ_NEU, 82);
        this._fillBand(ctx, a, b, res.hi, res.lo, () => grey, X, Y);
        ctx.restore();
    }

    /** Fill between two series over bars [a..b]; the segment i-1 -> i takes the colour of bar i; gaps (na) break the band */
    private _fillBand(
        ctx: CanvasRenderingContext2D, a: number, b: number, top: Float64Array, bot: Float64Array,
        colorAt: (i: number) => string, X: (i: number) => number, Y: (p: number) => number,
    ): void {
        const ok = (i: number) => Number.isFinite(top[i]) && Number.isFinite(bot[i]);
        let runStart = -1; // first bar of the polygon
        let runColor = '';
        const flush = (runEnd: number) => {
            if (runStart < 0 || runEnd <= runStart) { runStart = -1; return; }
            ctx.fillStyle = runColor;
            ctx.beginPath();
            ctx.moveTo(X(runStart), Y(top[runStart]));
            for (let i = runStart + 1; i <= runEnd; i++) ctx.lineTo(X(i), Y(top[i]));
            for (let i = runEnd; i >= runStart; i--) ctx.lineTo(X(i), Y(bot[i]));
            ctx.closePath();
            ctx.fill();
            runStart = -1;
        };
        for (let i = a; i <= b; i++) {
            if (!ok(i)) { flush(i - 1); continue; }
            if (runStart < 0) { runStart = i; runColor = ''; continue; }
            const c = colorAt(i);
            if (runColor === '') runColor = c;
            else if (c !== runColor) {
                flush(i - 1);
                // the colour change starts a new polygon at the previous bar so the segment i-1 -> i keeps bar i's colour
                runStart = i - 1;
                runColor = c;
            }
        }
        flush(b);
    }
}

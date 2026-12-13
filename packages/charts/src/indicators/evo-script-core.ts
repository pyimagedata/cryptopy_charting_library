/**
 * Evo Script core: state, runner registry and run scheduling shared by the overlay and the
 * panel flavours of the `evo-script` indicator. No rendering here (see evo-script-render.ts).
 *
 * The host registers a runner (`setEvoScriptRunner`) that executes script source against OHLCV
 * columns and returns a RunOutput; the core only schedules runs, drops stale results (sequence
 * id) and keeps the latest normalized output.
 */

import { BarData } from '../model/data';
import { Delegate } from '../helpers/delegate';
import { EvoStyleMap, sanitizeEvoStyles, pruneEvoStyles, evoStyleItems, setEvoOverride } from './evo-script-style';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface EvoBarColumns {
    time: Float64Array;
    open: Float64Array;
    high: Float64Array;
    low: Float64Array;
    close: Float64Array;
    volume: Float64Array;
}

export interface EvoRunRequest {
    /** script identity: the host may coalesce a still-queued older run of the same key */
    key?: string;
    source: string;
    lang: 'pine' | 'evo' | 'auto';
    /** { inputId: value } overrides */
    inputs: Record<string, unknown>;
    bars: EvoBarColumns;
    /** Environment of the widget that owns the indicator (not the active widget) */
    chart: { symbol: string; exchange: string; timeframe: string; tickerid: string } | null;
    /** Forming-bar state (contract 2, section 5). `varip` is opaque: copied from the previous output of the same run key. */
    realtime?: { forming: boolean; varip?: unknown };
    /** chart.bg_color / chart.fg_color of the owning chart (hex strings); absent when the host cannot tell */
    chartColors?: { bg: string; fg: string };
    /** Phase 4: strategy() argument overrides (only the whitelisted keys of sanitizeStrategyOverrides); absent when none */
    strategyOverrides?: Record<string, unknown>;
}

export type EvoScriptRunner = (req: EvoRunRequest) => Promise<unknown> | unknown;

export interface EvoScriptError {
    message: string;
    line?: number;
    col?: number;
    kind?: string;
}

export interface EvoScriptSettings {
    source: string;
    lang: 'pine' | 'evo' | 'auto';
    inputs: Record<string, unknown>;
    /** User given legend title ('' = use the script's own title) */
    name: string;
    /** Where it is rendered (updated from the first run's meta.overlay) */
    overlay: boolean;
    /** Phase 4: user overrides of strategy() arguments (Strategy Tester "Properties"); persisted with the indicator */
    strategyOverrides?: Record<string, unknown>;
    /** Style tab overrides by row id (see evo-script-style.ts); render-only, persisted with the indicator */
    styles?: EvoStyleMap;
}

export type EvoScriptStatus = 'idle' | 'running' | 'ok' | 'error';

export interface EvoInputDef {
    id: string;
    title: string;
    type: string;
    default?: unknown;
    value?: unknown;
    min?: number;
    max?: number;
    step?: number;
    group?: string;
    tooltip?: string;
    /** Inputs with the same inline id share one row in the settings dialog */
    inline?: string;
    confirm?: boolean;
    /** "none" / "data_window" inputs are left out of the legend argument list */
    display?: string;
    options?: Array<string | { value: string; label?: string }>;
}

// Normalized output ---------------------------------------------------------

export interface EvoPlot {
    title: string;
    values: Float64Array;
    color: string;
    linewidth: number;
    style: string;
    display: string;
    histbase: number;
    /** Per-bar colour index into EvoOutput.colorTable (0xFFFF = na: do not draw the bar) */
    colors?: Uint16Array;
    /** Bars the values are shifted by (only with meta.contract >= 2, else 0) */
    offset: number;
    trackprice: boolean;
    precision?: number;
    format?: string;
    showLast?: number;
    join: boolean;
    /** Pine force_overlay: drawn on the main pane even when the script lives in its own pane */
    forceOverlay?: boolean;
}
export interface EvoHLine { price: number; title: string; color: string; linestyle: string; linewidth: number; display: string }
export interface EvoFillRef { kind: 'plot' | 'hline'; ref: string }
export interface EvoFill {
    a: EvoFillRef; b: EvoFillRef; title: string; color?: string;
    topValue?: number; bottomValue?: number; topColor?: string; bottomColor?: string;
    display: string;
}
export interface EvoShape {
    title: string; values: Float64Array; style: string; location: string; color: string;
    textcolor: string; text: string; size: string; char: string; display: string;
    colors?: Uint16Array;
    textColors?: Uint16Array;
    offset: number;
    showLast?: number;
    forceOverlay?: boolean;
}
export interface EvoBgBand { from: number; to: number; color: string; offset: number; title?: string; display?: string }
export interface EvoLabel {
    bar: number; price: number; text: string; style: string; color: string; textcolor: string; size: string;
    yloc: string; textalign: string; tooltip?: string; fontFamily?: string; textFormatting?: string; forceOverlay?: boolean;
}
export interface EvoBox {
    left: number; right: number; top: number; bottom: number; fill?: string; border?: string; text?: string;
    borderWidth: number; borderStyle: string; extend: string; textSize: string; textColor?: string;
    textHalign: string; textValign: string; textWrap: string; fontFamily?: string; textFormatting?: string; forceOverlay?: boolean;
}
export interface EvoLine {
    x1: number; y1: number; x2: number; y2: number; extend: string; color: string; style: string; width: number; forceOverlay?: boolean;
}
export interface EvoPolyPoint { x: number; y: number; time?: number }
export interface EvoPolyline {
    points: EvoPolyPoint[]; xloc: string; curved: boolean; closed: boolean;
    lineColor: string; fillColor?: string; lineStyle: string; lineWidth: number; forceOverlay: boolean;
}
/** line1 / line2 are indices into EvoOutput.lines (already remapped to the normalized array) */
export interface EvoLinefill { line1: number; line2: number; color: string; forceOverlay?: boolean }

export interface EvoTableCell {
    col: number; row: number; text: string;
    width?: number; height?: number;
    textColor?: string; textHalign?: string; textValign?: string; textSize?: string | number;
    bgcolor?: string; tooltip?: string; fontFamily?: string; textWrap?: string; textFormatting?: string;
    merge?: { toCol: number; toRow: number };
}
export interface EvoTable {
    position: string; columns: number; rows: number;
    bgcolor?: string; frameColor?: string; frameWidth: number; borderColor?: string; borderWidth: number;
    forceOverlay: boolean; cells: EvoTableCell[];
}
export interface EvoCandles {
    title: string; kind: 'candle' | 'bar';
    open: Float64Array; high: Float64Array; low: Float64Array; close: Float64Array;
    color?: string; colors?: Uint16Array; wickColor?: string; wickColors?: Uint16Array; borderColor?: string; borderColors?: Uint16Array;
    display: string; offset: number;
}
export interface EvoArrow {
    title: string; values: Float64Array; colorUp: string; colorDown: string; colorsUp?: Uint16Array; colorsDown?: Uint16Array;
    offset: number; minHeight: number; maxHeight: number; display: string;
}
export interface EvoLogEntry { bar: number; level: 'info' | 'warning' | 'error'; message: string }
export interface EvoAlertEvent { bar: number; message: string; freq: string }
/** Log / alert row as handed to the host (bar time in ms) */
export interface EvoLogRow { bar: number; time: number; level: string; message: string; freq?: string }

// Strategy (Phase 4, contract 5) --------------------------------------------

export interface EvoStrategySettings {
    initialCapital: number; currency: string; defaultQtyType: 'fixed' | 'cash' | 'percent_of_equity'; defaultQtyValue: number;
    pyramiding: number; commissionType: 'percent' | 'cash_per_contract' | 'cash_per_order'; commissionValue: number;
    slippage: number; processOrdersOnClose: boolean; closeEntriesRule: 'FIFO' | 'ANY';
    marginLong: number; marginShort: number; calcOnOrderFills: boolean; useBarMagnifier: boolean; fillOrders: string; riskFreeRate: number;
    /** Pine calc_on_every_tick: false (default) = the strategy is evaluated on bar close / new bars only, not on forming-bar ticks */
    calcOnEveryTick: boolean;
}
export interface EvoStrategyTrade {
    id: number; entryId: string; exitId: string; direction: 'long' | 'short'; qty: number;
    entryBar: number; entryTime: number; entryPrice: number; entryComment?: string;
    exitBar: number; exitTime: number; exitPrice: number; exitComment?: string;
    profit: number; profitPercent: number; commission: number; cumProfit: number;
    maxRunup: number; maxRunupPercent: number; maxDrawdown: number; maxDrawdownPercent: number;
}
export interface EvoStrategyOpenTrade {
    id: number; entryId: string; direction: 'long' | 'short'; qty: number;
    entryBar: number; entryTime: number; entryPrice: number; entryComment?: string;
    profit: number; profitPercent: number; commission: number;
}
export interface EvoStrategyFill {
    bar: number; time: number; price: number; qty: number; orderId: string; kind: 'entry' | 'exit' | 'close' | 'order'; comment?: string;
}
export const EVO_METRIC_KEYS = [
    'netProfit', 'netProfitPercent', 'grossProfit', 'grossProfitPercent', 'grossLoss', 'grossLossPercent', 'commissionPaid',
    'totalTrades', 'openTrades', 'winningTrades', 'losingTrades', 'evenTrades', 'percentProfitable', 'avgTrade', 'avgTradePercent',
    'avgWinningTrade', 'avgWinningTradePercent', 'avgLosingTrade', 'avgLosingTradePercent', 'ratioAvgWinLoss',
    'largestWinningTrade', 'largestWinningTradePercent', 'largestLosingTrade', 'largestLosingTradePercent',
    'avgBarsInTrade', 'avgBarsInWinningTrade', 'avgBarsInLosingTrade', 'maxContractsHeld',
] as const;
/** Every key is present; NaN = not available */
export type EvoStrategyMetrics = Record<typeof EVO_METRIC_KEYS[number], number>;
export interface EvoStrategySummary {
    all: EvoStrategyMetrics; long: EvoStrategyMetrics; short: EvoStrategyMetrics;
    maxDrawdown: number; maxDrawdownPercent: number; maxRunup: number; maxRunupPercent: number;
    buyHoldReturn: number; buyHoldReturnPercent: number; sharpe: number | null; sortino: number | null; profitFactor: number | null;
    marginCalls: number; openPL: number;
}
export interface EvoStrategy {
    settings: EvoStrategySettings;
    trades: EvoStrategyTrade[];
    openTrades: EvoStrategyOpenTrade[];
    fills: EvoStrategyFill[];
    equity: Float64Array; drawdown: Float64Array; buyHold: Float64Array; positionSize: Float64Array;
    summary: EvoStrategySummary;
    /** Present only when a backtest date range is set: bounds (null = unbounded) and the effective bar indices (-1/-1 = no bar in range) */
    range?: { from: number | null; to: number | null; startBar: number; endBar: number };
    truncated: boolean;
}

export interface EvoOutput {
    meta: { title: string; shortTitle: string; overlay: boolean; precision?: number; format?: string; contract?: number; lastBarForming?: boolean; kind?: 'indicator' | 'strategy' };
    /** Phase 4: present for strategy() scripts (safe copy: prototype-less objects, capped lists and strings) */
    strategy?: EvoStrategy;
    /** Unique resolved colours referenced by the per-bar colour arrays */
    colorTable: string[];
    /** Opaque realtime state, handed back to the next run */
    varip?: unknown;
    inputs: EvoInputDef[];
    plots: EvoPlot[];
    hlines: EvoHLine[];
    fills: EvoFill[];
    shapes: EvoShape[];
    bgcolors: EvoBgBand[];
    labels: EvoLabel[];
    boxes: EvoBox[];
    lines: EvoLine[];
    polylines: EvoPolyline[];
    linefills: EvoLinefill[];
    tables: EvoTable[];
    /** Per-bar candle colour overrides (index into colorTable, 0xFFFF = none), applied to the main series */
    barColors?: Uint16Array;
    barColorOffset: number;
    /** barcolor() display option ('none' = script hides it; the Style tab can switch it on) */
    barColorDisplay?: string;
    candles: EvoCandles[];
    arrows: EvoArrow[];
    logs: EvoLogEntry[];
    alertEvents: EvoAlertEvent[];
    /** alertcondition() flags: title -> one flag per bar of the run (script alerts) */
    alertFlags: Record<string, Uint8Array>;
    /** alertcondition() messages by title */
    alertMessages: Record<string, string>;
    /** alertcondition() titles in declaration order (alertFlags keys would put integer-like titles first) */
    alertOrder: string[];
    warnings: Array<{ message: string; line?: number; column?: number }>;
}

/** What the script alert evaluator needs to know about the last successful run (times in unix seconds). */
export interface EvoRunInfo {
    /** Identity of the run (script, inputs, symbol, timeframe): a change means "other data" */
    key: string;
    /** Alert symbol id ("EXCHANGE:CODE") and chart timeframe of the owning widget when the run started */
    symbol: string;
    timeframe: string;
    /** Bar replay was active when the run started */
    replay: boolean;
    /** Chart-type signature of the run ('' = time-based candles / bars; 'renko:...' / 'line-break:...' = the bars are bricks) */
    chartSig: string;
    len: number;
    firstTime: number;
    lastTime: number;
    prevTime: number | null;
    lastClose: number;
    prevClose: number | null;
    /** The last bar was still forming (not closed) when the run started */
    forming: boolean;
    /** The previous bar is a provisional (still forming) brick: its close is not final yet */
    prevProvisional: boolean;
    /** Bar length in seconds when known */
    barSec: number | null;
}

export interface EvoScriptState {
    id: string;
    name: string;
    source: string;
    lang: string;
    inputs: Record<string, unknown>;
    status: EvoScriptStatus;
    error: EvoScriptError | null;
    overlay: boolean;
    inputDefs: EvoInputDef[];
    warnings: EvoOutput['warnings'];
    meta: EvoOutput['meta'] | null;
    ms: number | null;
    runCount: number;
    lastBars: number;
    lastRunMs: number | null;
    /** log.* calls of the last run (bar time in ms) */
    logs: EvoLogRow[];
    /** alert() calls of the last run */
    alertEvents: EvoLogRow[];
    /** Chart time zone ('' = unknown) for date-time inputs and log times */
    timezone: string;
    /** Phase 4: 'strategy' when the last output has a strategy block */
    kind: 'indicator' | 'strategy';
    /** Strategy block of the last output (null for indicators / failed runs) */
    strategy: EvoStrategy | null;
    /** True while `strategy` / meta are the PREVIOUS run's result, kept visible until the re-run for new data finishes (status stays 'running') */
    stale: boolean;
    /** Last close of the bars the current output was computed for (null without output); lets callers detect forming-bar drift */
    runLastClose: number | null;
    /** Persisted strategy() overrides */
    strategyOverrides: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Runner registry
// ---------------------------------------------------------------------------

let _coreInstances = 0;
let _runner: EvoScriptRunner | null = null;
const _cores = new Set<EvoScriptCore>();
/** Fires for any core state change (status / result / error); widgets filter by id */
export const evoScriptEvents = new Delegate<EvoScriptState>();
/** Fires after every successful run of any script core (script alerts evaluate here) */
export const evoScriptRunEvents = new Delegate<EvoScriptCore>();

/** Fires when the set of live cores or one core's chart context (symbol / timeframe / owner) changed */
export const evoScriptCoreEvents = new Delegate<void>();
export function notifyEvoScriptCoresChanged(): void {
    try { evoScriptCoreEvents.fire(); } catch (e) { console.warn('evo-script core listener failed', e); }
}

/** Live script cores (one per Evo Script indicator on any chart) */
export function evoScriptCores(): EvoScriptCore[] {
    return [..._cores];
}

export function setEvoScriptRunner(fn: EvoScriptRunner | null): void {
    _runner = typeof fn === 'function' ? fn : null;
    if (_runner) for (const c of [..._cores]) c.runnerAvailable();
}

export function getEvoScriptRunner(): EvoScriptRunner | null {
    return _runner;
}

// ---------------------------------------------------------------------------
// Normalization (accepts the engine shape and the contract shape)
// ---------------------------------------------------------------------------

const asNumArray = (v: unknown): Float64Array => {
    if (v instanceof Float64Array) return v;
    const src = (v ?? []) as ArrayLike<unknown>;
    const out = new Float64Array(src.length);
    for (let i = 0; i < src.length; i++) {
        const x = src[i];
        out[i] = typeof x === 'number' ? x : (x === true ? 1 : NaN);
    }
    return out;
};
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const opt = (o: any, ...keys: string[]): unknown => {
    for (const k of keys) {
        if (o && o[k] !== undefined && o[k] !== null) return o[k];
        if (o?.opts && o.opts[k] !== undefined && o.opts[k] !== null) return o.opts[k];
    }
    return undefined;
};
const optStr = (o: any, d: string, ...keys: string[]): string => {
    const v = opt(o, ...keys);
    return typeof v === 'string' && v !== 'na' ? v : d;
};

const asColorIdx = (v: unknown): Uint16Array | undefined => {
    if (!v || typeof (v as any).length !== 'number') return undefined;
    if (v instanceof Uint16Array) return v;
    const src = v as ArrayLike<unknown>;
    const o = new Uint16Array(src.length);
    for (let i = 0; i < src.length; i++) {
        const x = src[i];
        o[i] = typeof x === 'number' && Number.isFinite(x) && x >= 0 && x < 0xFFFF ? x : 0xFFFF;
    }
    return o;
};
const optNum = (o: any, ...keys: string[]): number | undefined => {
    const v = opt(o, ...keys);
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
};

const DEFAULT_PLOT_COLORS = ['#2962ff', '#ff6d00', '#26a69a', '#e91e63', '#9c27b0', '#fdd835', '#00bcd4', '#8bc34a'];

function normFillRef(x: any, kind?: string): EvoFillRef {
    if (x && typeof x === 'object') return { kind: x.kind === 'hline' ? 'hline' : 'plot', ref: String(x.ref ?? x.title ?? '') };
    return { kind: kind === 'hline' ? 'hline' : 'plot', ref: String(x ?? '') };
}

/** Own-key-only copy of a keyed map into a prototype-less object (keys such as __proto__ / constructor stay plain data) */
function safeMap(m: unknown): Record<string, any> {
    const o: Record<string, any> = Object.create(null);
    if (m && typeof m === 'object' && !Array.isArray(m)) {
        for (const k of Object.keys(m as object)) {
            Object.defineProperty(o, k, { value: (m as any)[k], enumerable: true, writable: true, configurable: true });
        }
    }
    return o;
}
/** Keys of `map` in declaration order: the engine's order list when given (unknown keys skipped), then any key it did not list */
function orderedKeys(map: Record<string, any>, order: unknown): string[] {
    const keys = Object.keys(map);
    if (!Array.isArray(order)) return keys;
    const seen = new Set<string>();
    const res: string[] = [];
    for (const k of order) if (typeof k === 'string' && k in map && !seen.has(k)) { seen.add(k); res.push(k); }
    for (const k of keys) if (!seen.has(k)) res.push(k);
    return res;
}
/** force_overlay flag of a raw object (plain key, snake_case or inside opts) */
const fo = (o: any): boolean | undefined => (opt(o, 'forceOverlay', 'force_overlay') === true ? true : undefined);
const fmtOf = (v: unknown): string | undefined => (typeof v === 'string' && /bold|italic/.test(v) ? v : undefined);

// ---------------------------------------------------------------------------
// Strategy block (Phase 4): safe copy. Objects are prototype-less, only known keys are read, strings and lists are capped.
// ---------------------------------------------------------------------------

const MAX_TRADES = 5000, MAX_FILLS = 5000, MAX_OPEN_TRADES = 200, MAX_BAR_SERIES = 2_000_000;
const MAX_ID = 100, MAX_COMMENT = 200;

const capStr = (v: unknown, max: number): string => (typeof v === 'string' ? (v.length > max ? v.slice(0, max) : v) : '');
const optCap = (v: unknown, max: number): string | undefined => { const s = capStr(v, max); return s === '' ? undefined : s; };
const fin = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const finOrNaN = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
const oneOf = <T extends string>(v: unknown, list: readonly T[], d: T): T => (typeof v === 'string' && (list as readonly string[]).includes(v) ? v as T : d);
const nullNum = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const barSeries = (v: unknown): Float64Array => {
    const a = asNumArray(v);
    return a.length > MAX_BAR_SERIES ? a.subarray(0, MAX_BAR_SERIES) : a;
};

function normMetrics(m: any): EvoStrategyMetrics {
    const o = Object.create(null) as EvoStrategyMetrics;
    for (const k of EVO_METRIC_KEYS) o[k] = finOrNaN(m && typeof m === 'object' ? m[k] : undefined);
    return o;
}

function normStrategySettings(s: any): EvoStrategySettings {
    const o = Object.create(null) as EvoStrategySettings;
    o.initialCapital = fin(s?.initialCapital, 0);
    o.currency = capStr(s?.currency, 12) || 'USD';
    o.defaultQtyType = oneOf(s?.defaultQtyType, ['fixed', 'cash', 'percent_of_equity'] as const, 'fixed');
    o.defaultQtyValue = fin(s?.defaultQtyValue, 1);
    o.pyramiding = Math.max(0, Math.round(fin(s?.pyramiding, 1)));
    o.commissionType = oneOf(s?.commissionType, ['percent', 'cash_per_contract', 'cash_per_order'] as const, 'percent');
    o.commissionValue = fin(s?.commissionValue, 0);
    o.slippage = fin(s?.slippage, 0);
    o.processOrdersOnClose = s?.processOrdersOnClose === true;
    o.closeEntriesRule = s?.closeEntriesRule === 'ANY' ? 'ANY' : 'FIFO';
    o.marginLong = fin(s?.marginLong, 0);
    o.marginShort = fin(s?.marginShort, 0);
    o.calcOnOrderFills = s?.calcOnOrderFills === true;
    o.useBarMagnifier = s?.useBarMagnifier === true;
    o.fillOrders = capStr(s?.fillOrders, 20) || 'standard';
    o.riskFreeRate = fin(s?.riskFreeRate, 0);
    o.calcOnEveryTick = s?.calcOnEveryTick === true;
    return o;
}

export function normalizeStrategy(raw: any): EvoStrategy | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const trades: EvoStrategyTrade[] = [];
    const rt = Array.isArray(raw.trades) ? raw.trades : [];
    for (let i = Math.max(0, rt.length - MAX_TRADES); i < rt.length; i++) {
        const t = rt[i];
        if (!t || typeof t !== 'object') continue;
        const o = Object.create(null) as EvoStrategyTrade;
        o.id = Math.round(fin(t.id, i + 1));
        o.entryId = capStr(t.entryId, MAX_ID); o.exitId = capStr(t.exitId, MAX_ID);
        o.direction = t.direction === 'short' ? 'short' : 'long';
        o.qty = fin(t.qty, 0);
        o.entryBar = Math.round(fin(t.entryBar, -1)); o.entryTime = fin(t.entryTime, NaN); o.entryPrice = fin(t.entryPrice, NaN);
        o.entryComment = optCap(t.entryComment, MAX_COMMENT);
        o.exitBar = Math.round(fin(t.exitBar, -1)); o.exitTime = fin(t.exitTime, NaN); o.exitPrice = fin(t.exitPrice, NaN);
        o.exitComment = optCap(t.exitComment, MAX_COMMENT);
        o.profit = fin(t.profit); o.profitPercent = fin(t.profitPercent); o.commission = fin(t.commission); o.cumProfit = fin(t.cumProfit);
        o.maxRunup = fin(t.maxRunup); o.maxRunupPercent = fin(t.maxRunupPercent);
        o.maxDrawdown = fin(t.maxDrawdown); o.maxDrawdownPercent = fin(t.maxDrawdownPercent);
        trades.push(o);
    }
    const openTrades: EvoStrategyOpenTrade[] = [];
    for (const t of (Array.isArray(raw.openTrades) ? raw.openTrades : []).slice(0, MAX_OPEN_TRADES)) {
        if (!t || typeof t !== 'object') continue;
        const o = Object.create(null) as EvoStrategyOpenTrade;
        o.id = Math.round(fin(t.id, openTrades.length + 1));
        o.entryId = capStr(t.entryId, MAX_ID);
        o.direction = t.direction === 'short' ? 'short' : 'long';
        o.qty = fin(t.qty, 0);
        o.entryBar = Math.round(fin(t.entryBar, -1)); o.entryTime = fin(t.entryTime, NaN); o.entryPrice = fin(t.entryPrice, NaN);
        o.entryComment = optCap(t.entryComment, MAX_COMMENT);
        o.profit = fin(t.profit); o.profitPercent = fin(t.profitPercent); o.commission = fin(t.commission);
        openTrades.push(o);
    }
    const fills: EvoStrategyFill[] = [];
    const rf = Array.isArray(raw.fills) ? raw.fills : [];
    let sorted = true;
    for (let i = Math.max(0, rf.length - MAX_FILLS); i < rf.length; i++) {
        const f = rf[i];
        if (!f || typeof f !== 'object') continue;
        const bar = Math.round(fin(f.bar, NaN)), price = fin(f.price, NaN), qty = fin(f.qty, NaN);
        if (!Number.isFinite(bar) || !Number.isFinite(price) || !Number.isFinite(qty) || qty === 0) continue;
        const o = Object.create(null) as EvoStrategyFill;
        o.bar = bar; o.time = fin(f.time, NaN); o.price = price; o.qty = qty;
        o.orderId = capStr(f.orderId, MAX_ID);
        o.kind = oneOf(f.kind, ['entry', 'exit', 'close', 'order'] as const, 'order');
        o.comment = optCap(f.comment, MAX_COMMENT);
        if (fills.length && fills[fills.length - 1].bar > bar) sorted = false;
        fills.push(o);
    }
    if (!sorted) fills.sort((a, b) => a.bar - b.bar); // stable: the renderer culls by binary search on bar
    const sm = raw.summary && typeof raw.summary === 'object' ? raw.summary : {};
    const summary = Object.create(null) as EvoStrategySummary;
    summary.all = normMetrics(sm.all); summary.long = normMetrics(sm.long); summary.short = normMetrics(sm.short);
    summary.maxDrawdown = finOrNaN(sm.maxDrawdown); summary.maxDrawdownPercent = finOrNaN(sm.maxDrawdownPercent);
    summary.maxRunup = finOrNaN(sm.maxRunup); summary.maxRunupPercent = finOrNaN(sm.maxRunupPercent);
    summary.buyHoldReturn = finOrNaN(sm.buyHoldReturn); summary.buyHoldReturnPercent = finOrNaN(sm.buyHoldReturnPercent);
    summary.sharpe = nullNum(sm.sharpe); summary.sortino = nullNum(sm.sortino); summary.profitFactor = nullNum(sm.profitFactor);
    summary.marginCalls = fin(sm.marginCalls, 0); summary.openPL = fin(sm.openPL, 0);
    const st = Object.create(null) as EvoStrategy;
    st.settings = normStrategySettings(raw.settings);
    st.trades = trades; st.openTrades = openTrades; st.fills = fills;
    st.equity = barSeries(raw.equity); st.drawdown = barSeries(raw.drawdown);
    st.buyHold = barSeries(raw.buyHold); st.positionSize = barSeries(raw.positionSize);
    st.summary = summary;
    if (raw.range && typeof raw.range === 'object') {
        const r = raw.range;
        st.range = { from: nullNum(r.from), to: nullNum(r.to), startBar: Math.round(fin(r.startBar, -1)), endBar: Math.round(fin(r.endBar, -1)) };
    }
    st.truncated = raw.truncated === true;
    return st;
}

const STRATEGY_QTY_TYPES = ['fixed', 'cash', 'percent_of_equity'] as const;
const STRATEGY_COMM_TYPES = ['percent', 'cash_per_contract', 'cash_per_order'] as const;

/** Keeps only the known strategy() override keys with valid values (the runner receives exactly this) */
export function sanitizeStrategyOverrides(v: unknown): Record<string, unknown> {
    const o: Record<string, unknown> = Object.create(null);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return o;
    const src = v as Record<string, unknown>;
    const num0 = (k: string, min: number, max: number, int = false): void => {
        const x = src[k];
        if (typeof x === 'number' && Number.isFinite(x) && x >= min && x <= max) o[k] = int ? Math.round(x) : x;
    };
    num0('initialCapital', 1e-9, 1e15);
    if (typeof src.defaultQtyType === 'string' && (STRATEGY_QTY_TYPES as readonly string[]).includes(src.defaultQtyType)) o.defaultQtyType = src.defaultQtyType;
    num0('defaultQtyValue', 0, 1e15);
    num0('pyramiding', 0, 1000, true);
    if (typeof src.commissionType === 'string' && (STRATEGY_COMM_TYPES as readonly string[]).includes(src.commissionType)) o.commissionType = src.commissionType;
    num0('commissionValue', 0, 1e12);
    num0('slippage', 0, 1e6, true);
    if (typeof src.processOrdersOnClose === 'boolean') o.processOrdersOnClose = src.processOrdersOnClose;
    if (typeof src.calcOnOrderFills === 'boolean') o.calcOnOrderFills = src.calcOnOrderFills;
    if (src.closeEntriesRule === 'FIFO' || src.closeEntriesRule === 'ANY') o.closeEntriesRule = src.closeEntriesRule;
    // backtest date range (epoch ms, host override only). Each bound: finite number >= 0; absent / null = unbounded. Both set with from >= to: both dropped (the engine ignores such a range too)
    {
        const rf = src.rangeFrom, rt = src.rangeTo;
        const from = typeof rf === 'number' && Number.isFinite(rf) && rf >= 0 ? rf : null;
        const to = typeof rt === 'number' && Number.isFinite(rt) && rt >= 0 ? rt : null;
        if (!(from !== null && to !== null && !(from < to))) {
            if (from !== null) o.rangeFrom = from;
            if (to !== null) o.rangeTo = to;
        }
    }
    num0('marginLong', 0, 100000);
    num0('marginShort', 0, 100000);
    num0('riskFreeRate', -100, 1000);
    // the engine floors this one (sanitizeSettings int=true)
    const fl = src.backtestFillLimitsAssumption;
    if (typeof fl === 'number' && Number.isFinite(fl) && fl >= 0 && fl <= 1e6) o.backtestFillLimitsAssumption = Math.floor(fl);
    return o;
}


export function normalizeEvoOutput(raw0: any): EvoOutput {
    const raw: any = raw0 && typeof raw0 === 'object' ? { ...raw0 } : {};
    raw.plots = safeMap(raw.plots); raw.plotOpts = safeMap(raw.plotOpts); raw.plotColors = safeMap(raw.plotColors);
    raw.shapes = safeMap(raw.shapes); raw.shapeOpts = safeMap(raw.shapeOpts);
    raw.shapeColors = safeMap(raw.shapeColors); raw.shapeTextColors = safeMap(raw.shapeTextColors);
    raw.alerts = safeMap(raw.alerts); raw.alertMessages = safeMap(raw.alertMessages);
    const meta = raw?.meta ?? {};
    const out: EvoOutput = {
        meta: {
            title: str(meta.title, 'Evo Script'),
            shortTitle: str(meta.shortTitle ?? meta.shorttitle, ''),
            overlay: meta.overlay === true,
            precision: typeof meta.precision === 'number' ? meta.precision : undefined,
            format: typeof meta.format === 'string' ? meta.format : undefined,
            contract: typeof meta.contract === 'number' ? meta.contract : undefined,
            lastBarForming: meta.lastBarForming === true ? true : undefined,
            kind: meta.kind === 'strategy' ? 'strategy' : (meta.kind === 'indicator' ? 'indicator' : undefined),
        },
        colorTable: Array.isArray(raw?.colorTable) ? raw.colorTable.map((c: unknown) => String(c)) : [],
        varip: raw?.varip,
        inputs: Array.isArray(raw?.inputs) ? raw.inputs.map((d: any): EvoInputDef => ({
            id: String(d.id ?? d.title), title: String(d.title ?? d.id), type: String(d.type ?? 'float'),
            default: d.default, value: d.value !== undefined ? d.value : d.default,
            min: d.min, max: d.max, step: d.step, group: d.group, tooltip: d.tooltip,
            inline: typeof d.inline === 'string' && d.inline ? d.inline : undefined, confirm: d.confirm === true ? true : undefined,
            display: typeof (d.display ?? d.opts?.display) === 'string' ? (d.display ?? d.opts?.display) : undefined,
            options: Array.isArray(d.options) ? d.options : (Array.isArray(d.opts?.options) ? d.opts.options : undefined),
        })) : [],
        plots: [], hlines: [], fills: [], shapes: [], bgcolors: [], labels: [], boxes: [], lines: [], polylines: [], linefills: [],
        tables: [], barColors: undefined, barColorOffset: 0, candles: [], arrows: [], logs: [], alertEvents: [],
        alertFlags: Object.create(null), alertMessages: Object.create(null), alertOrder: [],
        warnings: Array.isArray(raw?.warnings) ? raw.warnings : [],
    };

    const v2 = (out.meta.contract ?? 0) >= 2; // offset is applied by the renderer only for contract >= 2
    const offOf = (o: any): number => (v2 ? Math.max(-500, Math.min(500, Math.round(optNum(o, 'offset') ?? 0))) : 0);
    let pi = 0;
    for (const title of orderedKeys(raw.plots, raw0?.plotOrder)) {
        const vals = raw.plots[title];
        const po = raw?.plotOpts?.[title] ?? {};
        out.plots.push({
            title, values: asNumArray(vals),
            color: optStr(po, DEFAULT_PLOT_COLORS[pi % DEFAULT_PLOT_COLORS.length], 'color'),
            linewidth: num(opt(po, 'linewidth', 'lineWidth'), 1), // Pine varsayilani 1
            style: optStr(po, 'line', 'style').replace(/^style_/, ''),
            display: optStr(po, 'all', 'display'),
            histbase: num(opt(po, 'histbase'), 0),
            colors: asColorIdx(raw?.plotColors?.[title]),
            offset: offOf(po),
            trackprice: opt(po, 'trackprice') === true,
            precision: optNum(po, 'precision'),
            format: optStr(po, '', 'format') || undefined,
            showLast: optNum(po, 'showLast', 'show_last'),
            join: opt(po, 'join') === true,
            forceOverlay: fo(po),
        });
        pi++;
    }
    for (const h of raw?.hlines ?? []) {
        out.hlines.push({
            price: num(h.price, NaN), title: str(h.title),
            color: optStr(h, '#787b86', 'color'), linestyle: optStr(h, 'dashed', 'linestyle').replace(/^style_/, ''),
            linewidth: num(opt(h, 'linewidth'), 1), display: optStr(h, 'all', 'display'),
        });
    }
    for (const f of raw?.fills ?? []) {
        const kinds: string[] = Array.isArray(f.kinds) ? f.kinds : [];
        out.fills.push({
            a: normFillRef(f.a, kinds[0]), b: normFillRef(f.b, kinds[1]), title: str(f.title),
            color: optStr(f, '', 'color') || undefined,
            topValue: typeof opt(f, 'topValue', 'top_value') === 'number' ? opt(f, 'topValue', 'top_value') as number : undefined,
            bottomValue: typeof opt(f, 'bottomValue', 'bottom_value') === 'number' ? opt(f, 'bottomValue', 'bottom_value') as number : undefined,
            topColor: optStr(f, '', 'topColor', 'top_color') || undefined,
            bottomColor: optStr(f, '', 'bottomColor', 'bottom_color') || undefined,
            display: optStr(f, 'all', 'display'),
        });
    }
    for (const title of orderedKeys(raw.shapes, raw0?.shapeOrder)) {
        const vals = raw.shapes[title];
        const so = raw?.shapeOpts?.[title] ?? {};
        out.shapes.push({
            title, values: asNumArray(vals),
            style: optStr(so, 'xcross', 'style').replace(/^shape_/, ''),
            location: optStr(so, 'abovebar', 'location').replace(/^location\./, ''),
            color: optStr(so, '#2962ff', 'color'), textcolor: optStr(so, '', 'textcolor'),
            text: optStr(so, '', 'text'), size: optStr(so, 'small', 'size').replace(/^size\./, ''),
            char: optStr(so, '', 'char'), display: optStr(so, 'all', 'display'),
            colors: asColorIdx(raw?.shapeColors?.[title]),
            textColors: asColorIdx(raw?.shapeTextColors?.[title]),
            offset: offOf(so),
            showLast: optNum(so, 'showLast', 'show_last'),
            forceOverlay: fo(so),
        });
    }
    for (const b of raw?.bgcolors ?? []) {
        const boff = offOf(b);
        const bdisp = optStr(b, 'all', 'display');
        if (Array.isArray(b?.runs)) {
            for (const r of b.runs) if (typeof r?.color === 'string') out.bgcolors.push({ from: num(r.from, 0), to: num(r.to, 0), color: r.color, offset: boff, title: str(b.title), display: bdisp });
        } else if (typeof b?.color === 'string') {
            out.bgcolors.push({ from: num(b.from, 0), to: num(b.to, num(b.from, 0)), color: b.color, offset: boff, title: str(b.title), display: bdisp });
        }
    }
    for (const l of raw?.labels ?? []) {
        const price = num(l.price, NaN);
        out.labels.push({
            bar: num(l.bar, NaN), price, text: str(l.text),
            style: optStr(l, 'down', 'style').replace(/^style_/, '').replace(/^label_?/, '').replace(/_/g, '') || 'down',
            color: optStr(l, '#2962ff', 'color'), textcolor: optStr(l, '', 'textcolor'),
            size: optStr(l, 'normal', 'size').replace(/^size\./, ''),
            yloc: optStr(l, 'price', 'yloc'), textalign: optStr(l, 'center', 'textalign'),
            tooltip: optStr(l, '', 'tooltip') || undefined,
            fontFamily: optStr(l, '', 'fontFamily', 'font_family') || undefined,
            textFormatting: fmtOf(opt(l, 'textFormatting', 'text_formatting')),
            forceOverlay: fo(l),
        });
    }
    for (const b of raw?.boxes ?? []) {
        const border = optStr(b, '', 'borderColor', 'border_color', 'bordercolor', 'color');
        const fill = optStr(b, '', 'bgcolor', 'fillcolor', 'fill', 'background');
        out.boxes.push({
            left: num(b.left, NaN), right: num(b.right, NaN), top: num(b.top, NaN), bottom: num(b.bottom, NaN),
            fill: fill || undefined, border: border || undefined, text: optStr(b, '', 'text') || undefined,
            borderWidth: num(opt(b, 'borderWidth'), 1), borderStyle: optStr(b, 'solid', 'borderStyle'),
            extend: optStr(b, 'none', 'extend'), textSize: optStr(b, 'normal', 'textSize'),
            textColor: optStr(b, '', 'textColor') || undefined,
            textHalign: optStr(b, 'center', 'textHalign'), textValign: optStr(b, 'center', 'textValign'),
            textWrap: optStr(b, 'none', 'textWrap'), fontFamily: optStr(b, '', 'fontFamily', 'font_family') || undefined,
            textFormatting: fmtOf(opt(b, 'textFormatting', 'text_formatting')),
            forceOverlay: fo(b),
        });
    }
    const lineMap = new Map<number, number>(); // raw line index -> normalized index (linefills refer to raw ones)
    let rawLi = -1;
    for (const l of raw?.lines ?? []) {
        rawLi++;
        const x1 = num(l.x1, NaN), y1 = num(l.y1, NaN), x2 = num(l.x2, NaN), y2 = num(l.y2, NaN);
        if (![x1, y1, x2, y2].every(Number.isFinite)) continue;
        lineMap.set(rawLi, out.lines.length);
        out.lines.push({
            x1, y1, x2, y2, extend: str(l.extend, 'none'), color: str(l.color, '#2962ff'),
            style: str(l.style, 'solid').replace(/^style_/, ''), width: Math.max(1, num(l.width, 1)),
            forceOverlay: fo(l),
        });
    }
    // --- Phase 3 (contract 4): polylines, linefills ---
    for (const pl of (Array.isArray(raw?.polylines) ? raw.polylines : []).slice(-100)) {
        const pts: EvoPolyPoint[] = [];
        for (const q of (Array.isArray(pl?.points) ? pl.points : []).slice(0, 10000)) {
            const x = typeof q?.x === 'number' ? q.x : NaN, y = typeof q?.y === 'number' ? q.y : NaN;
            const time = typeof q?.time === 'number' && Number.isFinite(q.time) ? q.time : undefined;
            if (!Number.isFinite(y) || (!Number.isFinite(x) && time === undefined)) continue;
            pts.push({ x, y, time });
        }
        if (pts.length === 0) continue;
        const fc = typeof pl?.fillColor === 'string' && pl.fillColor !== '' && pl.fillColor !== 'na' ? pl.fillColor : undefined;
        out.polylines.push({
            points: pts, xloc: str(pl?.xloc, 'bar_index'), curved: pl?.curved === true, closed: pl?.closed === true,
            lineColor: str(pl?.lineColor, '#2962ff'), fillColor: fc,
            lineStyle: str(pl?.lineStyle, 'solid').replace(/^style_/, ''), lineWidth: Math.max(1, num(pl?.lineWidth, 1)),
            forceOverlay: pl?.forceOverlay === true,
        });
    }
    for (const f of Array.isArray(raw?.linefills) ? raw.linefills : []) {
        const a = lineMap.get(Math.round(num(f?.line1, -1))), b = lineMap.get(Math.round(num(f?.line2, -1)));
        if (a === undefined || b === undefined) continue;
        out.linefills.push({ line1: a, line2: b, color: str(f?.color, 'rgba(41,98,255,0.2)'), forceOverlay: fo(f) });
    }
    // --- Phase 2 (contract 3) ---
    const optCol = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' && v !== 'na' ? v : undefined);
    const nz = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
    for (const t of Array.isArray(raw?.tables) ? raw.tables : []) {
        const columns = Math.max(1, Math.min(100, Math.round(num(t?.columns, 1))));
        const rows = Math.max(1, Math.min(100, Math.round(num(t?.rows, 1))));
        const cells: EvoTableCell[] = [];
        for (const c of Array.isArray(t?.cells) ? t.cells : []) {
            const col = Math.round(num(c?.col, -1)), row = Math.round(num(c?.row, -1));
            if (col < 0 || row < 0 || col >= columns || row >= rows) continue;
            const m = c?.merge && typeof c.merge === 'object' ? c.merge : null;
            const toCol = m ? Math.min(columns - 1, Math.round(num(m.toCol, col))) : col;
            const toRow = m ? Math.min(rows - 1, Math.round(num(m.toRow, row))) : row;
            const ts = c?.textSize;
            cells.push({
                col, row, text: str(c?.text),
                width: nz(c?.width), height: nz(c?.height),
                textFormatting: fmtOf(c?.textFormatting), textColor: optCol(c?.textColor), textHalign: optCol(c?.textHalign), textValign: optCol(c?.textValign),
                textSize: typeof ts === 'number' && Number.isFinite(ts) ? ts : (typeof ts === 'string' ? ts : undefined),
                bgcolor: optCol(c?.bgcolor), tooltip: optCol(c?.tooltip), fontFamily: optCol(c?.fontFamily), textWrap: optCol(c?.textWrap),
                merge: m && (toCol > col || toRow > row) ? { toCol: Math.max(col, toCol), toRow: Math.max(row, toRow) } : undefined,
            });
        }
        out.tables.push({
            position: str(t?.position, 'top_right'), columns, rows,
            bgcolor: optCol(t?.bgcolor), frameColor: optCol(t?.frameColor), frameWidth: Math.max(0, num(t?.frameWidth, 0)),
            borderColor: optCol(t?.borderColor), borderWidth: Math.max(0, num(t?.borderWidth, 0)),
            forceOverlay: t?.forceOverlay === true, cells,
        });
    }
    if (raw?.barColors && typeof raw.barColors.length === 'number') {
        const bc = asColorIdx(raw.barColors);
        const bo = raw.barColorOpts;
        const disp = typeof bo?.display === 'string' ? bo.display : 'all';
        if (bc) {
            out.barColors = bc;
            out.barColorDisplay = disp;
            out.barColorOffset = v2 ? Math.max(-500, Math.min(500, Math.round(num(bo?.offset, 0)))) : 0;
        }
    }
    for (const c of Array.isArray(raw?.candles) ? raw.candles : []) {
        out.candles.push({
            title: str(c?.title), kind: c?.kind === 'bar' ? 'bar' : 'candle',
            open: asNumArray(c?.open), high: asNumArray(c?.high), low: asNumArray(c?.low), close: asNumArray(c?.close),
            color: optCol(c?.color), colors: asColorIdx(c?.colors), wickColor: optCol(c?.wickColor), wickColors: asColorIdx(c?.wickColors),
            borderColor: optCol(c?.borderColor), borderColors: asColorIdx(c?.borderColors),
            display: optStr(c, 'all', 'display'), offset: offOf(c),
        });
    }
    for (const a of Array.isArray(raw?.arrows) ? raw.arrows : []) {
        const minH = Math.max(1, num(a?.minHeight, 5));
        out.arrows.push({
            title: str(a?.title), values: asNumArray(a?.values),
            colorUp: str(a?.colorUp, '#26a69a'), colorDown: str(a?.colorDown, '#ef5350'),
            colorsUp: asColorIdx(a?.colorsUp), colorsDown: asColorIdx(a?.colorsDown),
            offset: offOf(a), minHeight: minH, maxHeight: Math.max(minH, num(a?.maxHeight, 100)), display: optStr(a, 'all', 'display'),
        });
    }
    for (const l of Array.isArray(raw?.logs) ? raw.logs : []) {
        const lv = l?.level === 'error' || l?.level === 'warning' ? l.level : 'info';
        out.logs.push({ bar: Math.round(num(l?.bar, -1)), level: lv, message: str(l?.message) });
    }
    for (const a of Array.isArray(raw?.alertEvents) ? raw.alertEvents : []) {
        out.alertEvents.push({ bar: Math.round(num(a?.bar, -1)), message: str(a?.message), freq: str(a?.freq, 'all') });
    }
    let nFlags = 0;
    for (const title of orderedKeys(raw.alerts, raw0?.alertOrder)) {
        const v = raw.alerts[title];
        if (nFlags++ >= 32 || !v || typeof v !== 'object' || typeof v.length !== 'number') continue;
        out.alertOrder.push(title);
        Object.defineProperty(out.alertFlags, title, { value: v instanceof Uint8Array ? v : Uint8Array.from(v as ArrayLike<number>, (x) => (x ? 1 : 0)), enumerable: true, writable: true, configurable: true });
        const msg = raw.alertMessages[title];
        if (typeof msg === 'string') Object.defineProperty(out.alertMessages, title, { value: msg, enumerable: true, writable: true, configurable: true });
    }
    const strat = normalizeStrategy(raw?.strategy);
    if (strat) {
        out.strategy = strat;
        if (out.meta.kind === undefined) out.meta.kind = 'strategy';
    }
    return out;
}

function normalizeError(e: any): EvoScriptError {
    if (typeof e === 'string') return { message: e };
    if (e && typeof e === 'object') {
        return {
            message: String(e.message ?? e.error ?? 'Script error'),
            line: typeof e.line === 'number' ? e.line : undefined,
            col: typeof (e.col ?? e.column) === 'number' ? (e.col ?? e.column) : undefined,
            kind: typeof e.kind === 'string' ? e.kind : undefined,
        };
    }
    return { message: 'Script error' };
}

function toColumns(bars: readonly BarData[]): EvoBarColumns {
    const n = bars.length;
    const c: EvoBarColumns = {
        time: new Float64Array(n), open: new Float64Array(n), high: new Float64Array(n),
        low: new Float64Array(n), close: new Float64Array(n), volume: new Float64Array(n),
    };
    for (let i = 0; i < n; i++) {
        const b = bars[i];
        c.time[i] = b.time; c.open[i] = b.open; c.high[i] = b.high; c.low[i] = b.low; c.close[i] = b.close;
        c.volume[i] = b.volume ?? 0;
    }
    return c;
}

// ---------------------------------------------------------------------------
// Core
// ---------------------------------------------------------------------------

const DATA_DEBOUNCE_MS = 150;
const BAR_DEBOUNCE_MS = 250;
/** Largest bar-count growth (bricks) still treated as "appended" on a derived chart (time charts: 2) */
const APPENDED_MAX_BRICKS = 200;

/** The chart-type signature part of a context key ('symbol|timeframe[|sig]'; the signature may itself contain '|') */
function chartSigOf(ctxKey: string): string {
    const i = ctxKey.indexOf('|', ctxKey.indexOf('|') + 1);
    return i < 0 ? '' : ctxKey.slice(i + 1);
}
const SETTINGS_DEBOUNCE_MS = 120;
/** Forming-bar tick re-runs: at most one per max(TICK_MIN_INTERVAL_MS, TICK_COST_FACTOR * lastRunMs); none when a run is slower than TICK_MAX_RUN_MS */
const TICK_MIN_INTERVAL_MS = 1000;
/** Max time a strategy run waits for the host's history load (runHold) */
const STRATEGY_HOLD_MAX_MS = 15000;
/** Grace after a bar's end before the final closed-bar run of a bar-close strategy */
const BAR_CLOSE_GRACE_MS = 1500;
const STRATEGY_SRC_RE = /(^|[^\w.])strategy\s*\(/;
const TICK_COST_FACTOR = 3;
const TICK_MAX_RUN_MS = 1500;

const TF_UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/** Milliseconds of one bar from a timeframe label ("1m", "15", "4h", "1D", "1W"); null when unknown (months etc.) */
function timeframeMs(tf: string | undefined): number | null {
    if (!tf) return null;
    const m = /^(\d+)?\s*([smhdwSMHDW]?)$/.exec(tf.trim());
    if (!m) return null;
    const n = m[1] ? parseInt(m[1], 10) : 1;
    if (!m[2]) return n * 60_000; // bare number = minutes
    const unit = m[2] === 'M' ? 'M' : m[2].toLowerCase(); // uppercase M = month in TV notation
    if (unit === 'M') return null;
    return n * TF_UNIT_MS[unit];
}

export class EvoScriptCore {
    readonly id: string;
    settings: EvoScriptSettings;
    status: EvoScriptStatus = 'idle';
    error: EvoScriptError | null = null;
    output: EvoOutput | null = null;
    /** Last successful title, kept for the legend while a run fails */
    lastTitle = '';
    /** Bars the current output was computed for */
    runLen = 0;
    ms: number | null = null;
    runCount = 0;
    lastBars = 0;
    /** Wall time of the last finished run (ms) */
    lastRunMs: number | null = null;
    /** Set while the manager swaps the overlay/panel flavour: the old indicator must not dispose the core */
    keepOnDestroy = false;

    /** Called when output/status changed (host indicator rebuilds its data and redraws) */
    onChange: (() => void) | null = null;
    /** An active script alert is bound to this core (set by the script alert runner); it must run even while hidden */
    hostsAlert = false;
    /** Fired when `hostsAlert` turns true: the indicator catches up on runs skipped while it was hidden */
    onHostsAlert: (() => void) | null = null;
    /** Hidden indicators normally skip script runs; alert hosts and strategies keep running */
    /** Host indicator tells whether it is drawn (eye on and interval allowed); null = always treated as shown */
    isShown: (() => boolean) | null = null;
    /** A run was skipped while hidden: the host marks itself stale so showing it calls onData again */
    onDeferred: (() => void) | null = null;
    private _deferred = false;
    /** A real result (ok or error) arrived at least once; "engine not ready" retries and cancelled runs do not count */
    private _ranOnce = false;
    /** Sticky: the last successful run was a strategy; survives output invalidation (symbol change, history prepend) and run errors */
    private _isStrategy = false;
    /** Previous strategy output kept (not drawn) while a re-run for new data is owed; cleared by the next result / error */
    private _stale: EvoOutput | null = null;
    /**
     * Host hold: true while strategy runs must wait (the chart is still loading older history, so a result for the
     * provisional first page would be published and then replaced). Indicators ignore it. Forced open after STRATEGY_HOLD_MAX_MS.
     */
    runHold: (() => boolean) | null = null;
    /** Brick charts: re-derives the host's current bars (the forming flag of the last brick depends on the clock) */
    barsProvider: (() => readonly BarData[] | null) | null = null;
    private _closeTimer: ReturnType<typeof setTimeout> | null = null;
    /** One run when the forming bar's end passes without a new bar (Friday close, daily break) so its final close is evaluated */
    private _armCloseTimer(bars: readonly BarData[]): void {
        if (this._closeTimer !== null) { clearTimeout(this._closeTimer); this._closeTimer = null; }
        const st = this.output?.strategy;
        const n = bars.length;
        if (!st || st.settings.calcOnEveryTick === true || n === 0 || !this._isForming(bars)) return;
        const dur = this._barDurationMs(bars);
        if (!dur) return;
        const t = bars[n - 1].time;
        const delay = (t > 1e11 ? t : t * 1000) + dur - Date.now() + BAR_CLOSE_GRACE_MS;
        if (!(delay > 0) || delay > 2_000_000_000) return;
        this._closeTimer = setTimeout(() => {
            this._closeTimer = null;
            if (this._destroyed) return;
            // brick charts: the provisional flag is cached in the bars; re-derive them (the host clock decides forming) so the final close is seen
            if (this._ctx?.chartSig && this.barsProvider) {
                const fresh = this.barsProvider();
                if (fresh && fresh.length > 0) { this.onData(fresh); return; } // a forming -> final flip changes the bar signature: onData schedules the run
            }
            const cur = this._bars;
            if (cur.length === 0 || cur[cur.length - 1].time !== t || this._isForming(cur)) return; // a new bar arrived (its run covers it) or clock skew
            this.schedule(0);
        }, delay);
    }
    private _holdSince = 0;
    private _holdWaiting = false;
    /** The hold timed out once: stay open until the host's flag goes false (no re-hold every 15 s) */
    private _holdExpired = false;
    private _holdTimer: ReturnType<typeof setTimeout> | null = null;
    private _holdsRuns(): boolean {
        if (!this.runHold) return false;
        if (!(this._isStrategy || (!this._ranOnce && STRATEGY_SRC_RE.test(this.settings.source)))) return false;
        let hold = false;
        try { hold = this.runHold(); } catch { hold = false; }
        if (!hold) { this._holdSince = 0; this._holdExpired = false; return false; }
        if (this._holdExpired) return false;
        const now = Date.now();
        if (this._holdSince === 0) this._holdSince = now;
        if (now - this._holdSince >= STRATEGY_HOLD_MAX_MS) { this._holdSince = 0; this._holdExpired = true; return false; } // fallback: a failed older-history load must not block forever
        if (this._holdTimer === null) this._holdTimer = setTimeout(() => { this._holdTimer = null; this._releaseHold(); }, STRATEGY_HOLD_MAX_MS - (now - this._holdSince) + 20);
        this._holdWaiting = true;
        return true;
    }
    private _releaseHold(): void {
        if (this._destroyed || !this._holdWaiting) return;
        this._holdWaiting = false;
        this.schedule(0);
    }
    /** The host's hold ended (older history arrived or loading finished): start the deferred strategy run */
    notifyHoldReleased(): void {
        if (this._holdTimer !== null) { clearTimeout(this._holdTimer); this._holdTimer = null; }
        this._holdSince = 0;
        this._holdExpired = false;
        this._releaseHold();
    }
    private _hiddenSkip(): boolean {
        return this.isShown !== null && !this.isShown() && !this.keepsRunningHidden();
    }
    /** Remember that a run is owed; it is started by the next onData after the host is shown (or becomes an alert host) */
    private _defer(): void {
        this._deferred = true;
        if (this._timer !== null) { clearTimeout(this._timer); this._timer = null; }
        if (this._tickTimer !== null) { clearTimeout(this._tickTimer); this._tickTimer = null; }
        this.onDeferred?.();
    }
    keepsRunningHidden(): boolean {
        // the first run completes regardless of visibility: only then are strategy kind / meta.overlay known
        return !this._ranOnce || this.hostsAlert || this._isStrategy || !!this.output?.strategy;
    }
    /** Called after a successful run whose meta.overlay differs from `settings.overlay` */
    onKindMismatch: ((overlay: boolean) => void) | null = null;
    /** Called when persisted settings changed (host indicator mirrors them into its options) */
    onSettings: (() => void) | null = null;
    /** Called after persisted settings changed through the API (the chart widget requests a layout save) */
    onPersist: (() => void) | null = null;
    /** Chart time zone provider (set by the chart widget) */
    timezoneProvider: (() => string) | null = null;
    /** Chart background / text colour provider (set by the chart widget; chart.bg_color / chart.fg_color) */
    chartColorsProvider: (() => { bg: string; fg: string } | null) | null = null;
    /** Alert symbol id + replay state of the owning chart (set by the chart widget; script alerts) */
    alertContext: (() => { symbol: string; replay: boolean; srcForming?: boolean }) | null = null;
    /** Facts about the last successful run for the script alert evaluator; null while there is no valid output */
    runInfo: EvoRunInfo | null = null;

    private _chartColorsField(): { chartColors?: { bg: string; fg: string } } {
        try { const c = this.chartColorsProvider?.(); return c && c.bg && c.fg ? { chartColors: c } : {}; } catch { return {}; }
    }

    private _runTimes: Float64Array = new Float64Array(0);
    private _seq = 0;
    private _supersededTries = 0;
    /** unique per core instance (two cores restored with the same id must not coalesce each other) */
    private readonly _runKeyId: string;
    private _timer: ReturnType<typeof setTimeout> | null = null;
    private _bars: readonly BarData[] = [];
    private _sig = '';
    private _ctxKey = '';
    private _pendingRunner = false;
    private _notReadyTries = 0;
    private _destroyed = false;
    private _pruneStyles = false;
    private _firstTime = NaN;
    private _ctxChanged = false;
    private _ctx: { symbol: string; timeframe: string; exchange?: string; chartSig?: string } | null = null;
    /** The chart-type signature changed with the last setContext: the previous output (other bars) must not stay drawn */
    private _sigChanged = false;
    // realtime (forming bar) bookkeeping
    private _inflight = false;
    private _queued = false;
    private _quiet = false;
    private _tickTimer: ReturnType<typeof setTimeout> | null = null;
    private _lastRunStart = 0;
    private _tickKey = '';
    /** Identity (script, inputs, symbol, timeframe) the current output was produced for; varip is only handed back for the same key */
    private _outKey = '';

    constructor(id: string, settings: Partial<EvoScriptSettings>) {
        this.id = id;
        this._runKeyId = `${id}#${++_coreInstances}`;
        this.settings = {
            source: settings.source ?? '',
            lang: settings.lang ?? 'auto',
            inputs: { ...(settings.inputs ?? {}) },
            name: settings.name ?? '',
            overlay: settings.overlay === true,
            strategyOverrides: sanitizeStrategyOverrides(settings.strategyOverrides),
            styles: sanitizeEvoStyles(settings.styles),
        };
        _cores.add(this);
    }

    get firstTime(): number { return this._firstTime; }
    /** Timeframe of the owning chart as last pushed through setContext ('' = unknown) */
    get chartTimeframe(): string { return this._ctx?.timeframe ?? ''; }

    state(displayName: string): EvoScriptState {
        // a strategy whose output was invalidated (history prepend, symbol change) keeps exposing its previous result until the re-run lands
        const o = this.output ?? this._stale;
        return {
            id: this.id, name: displayName, source: this.settings.source, lang: this.settings.lang,
            inputs: { ...this.settings.inputs }, status: this.status, error: this.error,
            overlay: this.settings.overlay, inputDefs: o?.inputs ?? [],
            warnings: o?.warnings ?? [], meta: o?.meta ?? null, ms: this.ms,
            runCount: this.runCount, lastBars: this.lastBars, lastRunMs: this.lastRunMs,
            logs: this.logRows(false), alertEvents: this.logRows(true), timezone: this.timezone(),
            kind: o?.strategy || this._isStrategy ? 'strategy' : 'indicator', strategy: o?.strategy ?? null,
            stale: this.output === null && this._stale !== null,
            runLastClose: this.output && this.runInfo ? this.runInfo.lastClose : null,
            strategyOverrides: { ...(this.settings.strategyOverrides ?? {}) },
        };
    }

    timezone(): string {
        try { return this.timezoneProvider?.() ?? ''; } catch { return ''; }
    }

    /** log.* entries (or alert() events) with the bar time in ms */
    logRows(alerts: boolean): EvoLogRow[] {
        const out = this.output;
        if (!out) return [];
        const times = this._runTimes;
        const timeOf = (bar: number): number => {
            const t = bar >= 0 && bar < times.length ? times[bar] : NaN;
            return Number.isFinite(t) ? (t > 1e11 ? t : t * 1000) : NaN;
        };
        if (alerts) return out.alertEvents.map((a) => ({ bar: a.bar, time: timeOf(a.bar), level: 'alert', message: a.message, freq: a.freq }));
        return out.logs.map((l) => ({ bar: l.bar, time: timeOf(l.bar), level: l.level, message: l.message }));
    }

    /** True when the last bar of the run has alert() events */
    get lastBarAlerts(): string[] {
        const out = this.output;
        if (!out || out.alertEvents.length === 0 || this.runLen === 0) return [];
        return out.alertEvents.filter((a) => a.bar === this.runLen - 1).map((a) => a.message);
    }

    /** Effective value of an input (override, else definition value) */
    inputValue(def: EvoInputDef): unknown {
        if (def.id in this.settings.inputs) return this.settings.inputs[def.id];
        return def.value !== undefined ? def.value : def.default;
    }

    // --- data / context from the host indicator ---

    setContext(ctx: { symbol: string; timeframe: string; exchange?: string; end?: number; chartSig?: string }): void {
        this._ctx = ctx;
        // exchange is not part of the key: a late exchange label must not trigger a redundant run.
        // chartSig = chart type + derived settings ('' on time-based charts): the bars of a Renko / Line Break run are bricks.
        const key = ctx.chartSig ? `${ctx.symbol}|${ctx.timeframe}|${ctx.chartSig}` : `${ctx.symbol}|${ctx.timeframe}`;
        if (key === this._ctxKey) return;
        const first = this._ctxKey === '';
        if (!first && chartSigOf(this._ctxKey) !== (ctx.chartSig ?? '')) this._sigChanged = true;
        this._ctxKey = key;
        notifyEvoScriptCoresChanged();
        if (first) return; // initial context: data push that follows triggers the first run
        // new symbol / timeframe: re-run for the next bars. The previous output stays drawn (busy state)
        // unless the new bars turn out to be incompatible (see onData).
        this._sig = '';
        this._ctxChanged = true;
        if (this._hiddenSkip()) this._defer();
    }

    /** Called from Indicator.calculate on every data push. */
    onData(bars: readonly BarData[]): void {
        this._bars = bars;
        const n = bars.length;
        if (this._deferred && this._hiddenSkip()) this.onDeferred?.(); // a hidden read cleared the host's stale flag: owe the run again
        if (this._deferred && !this._hiddenSkip()) {
            // a run (input / settings / rerun) was skipped while hidden: force the normal "new data" path below
            this._deferred = false;
            this._sig = '';
        }
        if (n === 0) {
            if (this._sig !== '') { this._sig = ''; this._invalidateOutput(false); }
            return;
        }
        const first = bars[0].time;
        const last = bars[n - 1].time;
        // last CLOSED bar's close is part of the signature: same time grid with other prices (new symbol) differs
        const closed = n >= 2 ? bars[n - 2].close : bars[0].close;
        // brick charts: a forming -> final flip of the last brick is a new bar (its close is now evaluated)
        const prov = this._ctx?.chartSig && (bars[n - 1] as { provisional?: boolean }).provisional === true ? 'p' : '';
        const sig = `${first}|${n}|${last}|${closed}|${bars[0].close}${prov}`;
        if (sig === this._sig) { // forming-bar tick (same last time and length)
            this._onTick(bars);
            return;
        }
        const prevFirst = this._firstTime;
        const prevLen = this.runLen;
        this._sig = sig;
        this._firstTime = first;
        const ctxChanged = this._ctxChanged;
        this._ctxChanged = false;
        // symbol/timeframe change keeps the old render only when the time grid is the same (same first bar, similar length)
        const sigChanged = this._sigChanged;
        this._sigChanged = false;
        // a chart type / derived settings change swaps the bars for other ones (bricks vs candles): never keep the old output
        const incompatible = sigChanged || first !== prevFirst || n < prevLen || (ctxChanged && Math.abs(n - prevLen) > 2);
        if (this.output && incompatible) {
            // history prepended / data replaced: indices of the old output do not match anymore
            this._invalidateOutput();
        }
        // brick charts: one tick can close several bricks at once, so the allowed growth is larger there
        const maxGrowth = this._ctx?.chartSig ? APPENDED_MAX_BRICKS : 2;
        const appended = this.output !== null && !ctxChanged && first === prevFirst && n >= prevLen && n - prevLen <= maxGrowth;
        this.schedule(appended ? BAR_DEBOUNCE_MS : DATA_DEBOUNCE_MS);
    }

    private static _barKey(bars: readonly BarData[]): string {
        const b = bars[bars.length - 1];
        return `${b.close}|${b.high}|${b.low}|${b.volume ?? 0}`;
    }

    /** Duration of one bar in ms (timeframe label, else the smallest recent bar spacing) */
    private _barDurationMs(bars: readonly BarData[]): number | null {
        const fromTf = timeframeMs(this._ctx?.timeframe);
        // bricks are spaced by price moves, not by time: the timeframe label is the only usable duration
        if (this._ctx?.chartSig) return fromTf;
        const n = bars.length;
        let spacing: number | null = null;
        if (n >= 2) {
            const unit = bars[n - 1].time > 1e11 ? 1 : 1000;
            let d = Infinity;
            for (let i = Math.max(1, n - 6); i < n; i++) d = Math.min(d, bars[i].time - bars[i - 1].time);
            spacing = Number.isFinite(d) && d > 0 ? d * unit : null;
        }
        // a label that disagrees with the data (bars at least twice as far apart) must not make a live bar look closed
        if (fromTf) return spacing !== null && spacing >= fromTf * 2 ? spacing : fromTf;
        return spacing;
    }

    /** True when the last bar has not closed yet (lastBar.time + barDuration > now) */
    private _isForming(bars: readonly BarData[]): boolean {
        const n = bars.length;
        if (n === 0) return false;
        // bricks carry the flag of their source bar (brick time = source time + k ms): the last brick is forming iff provisional
        if (this._ctx?.chartSig) return (bars[n - 1] as { provisional?: boolean }).provisional === true;
        const dur = this._barDurationMs(bars);
        if (!dur) return false;
        const t = bars[n - 1].time;
        return (t > 1e11 ? t : t * 1000) + dur > Date.now();
    }

    /** Tick of the forming bar: throttled re-run (at most one per max(1000 ms, 3 x lastRunMs)); none when runs are slow */
    private _onTick(bars: readonly BarData[]): void {
        if (this._destroyed || this.output === null || !this.settings.source.trim()) return;
        if (this._hiddenSkip()) return;
        // Pine default: a strategy is evaluated on bar close only; forming-bar ticks re-run it only with calc_on_every_tick=true
        const st = this.output.strategy;
        if (st && st.settings.calcOnEveryTick !== true) return;
        if (this._timer !== null) return; // a regular run is already scheduled and will see the latest bars
        if (EvoScriptCore._barKey(bars) === this._tickKey) return; // nothing changed since the last run
        if (this.lastRunMs !== null && this.lastRunMs > TICK_MAX_RUN_MS) return; // slow script: new bars only
        if (!this._isForming(bars)) return;
        if (this._tickTimer !== null) return; // one pending tick run; it reads the latest bars when it fires
        const interval = Math.max(TICK_MIN_INTERVAL_MS, TICK_COST_FACTOR * (this.lastRunMs ?? 0));
        const wait = Math.max(0, this._lastRunStart + interval - Date.now());
        this._tickTimer = setTimeout(() => {
            this._tickTimer = null;
            if (this._hiddenSkip()) { this._defer(); return; }
            this._quiet = true;
            void this._run();
        }, wait);
    }

    get busy(): boolean { return (this.status === 'running' && !this._quiet) || this._timer !== null; }

    private _invalidateOutput(keepStale = true): void {
        this._seq++; // drop in-flight result
        // a strategy keeps its previous result visible as "updating" (status 'running', stale) until the re-run finishes;
        // the chart itself never draws it (output is null)
        if (!keepStale) this._stale = null;
        else if (this.output?.strategy) this._stale = this.output;
        this.output = null;
        this.runLen = 0;
        this.runInfo = null;
        if (this.status !== 'error') this.status = this._stale ? 'running' : 'idle';
        this._emit();
    }

    // --- settings ---

    update(patch: Partial<EvoScriptSettings> & { replaceInputs?: boolean }, delayMs = 0): void {
        const s = this.settings;
        if (patch.source !== undefined) {
            s.source = String(patch.source);
            if (!STRATEGY_SRC_RE.test(s.source)) { this._isStrategy = false; this._stale = null; } // no longer a strategy: drop the sticky flag
        }
        if (patch.lang !== undefined) s.lang = patch.lang;
        if (patch.name !== undefined) s.name = String(patch.name);
        if (patch.inputs !== undefined) s.inputs = patch.replaceInputs ? { ...patch.inputs } : { ...s.inputs, ...patch.inputs };
        if (patch.overlay !== undefined) s.overlay = !!patch.overlay;
        if (patch.strategyOverrides !== undefined) s.strategyOverrides = sanitizeStrategyOverrides(patch.strategyOverrides);
        if (patch.styles !== undefined) s.styles = sanitizeEvoStyles(patch.styles);
        if (patch.source !== undefined) this._pruneStyles = true; // stale rows are dropped after the next successful run
        this.onSettings?.();
        this.onPersist?.();
        this.schedule(delayMs);
    }

    /** Replace the strategy() overrides (Strategy Tester "Properties") and re-run */
    setStrategyOverrides(v: Record<string, unknown>): void {
        const next = sanitizeStrategyOverrides(v);
        if (JSON.stringify(next) === JSON.stringify(this.settings.strategyOverrides ?? {})) return;
        this.settings.strategyOverrides = next;
        this.onSettings?.();
        this.onPersist?.();
        this.schedule(SETTINGS_DEBOUNCE_MS);
    }

    setInput(id: string, value: unknown): void {
        if (this.settings.inputs[id] === value) return;
        this.settings.inputs = { ...this.settings.inputs, [id]: value };
        this.onSettings?.();
        this.onPersist?.();
        this.schedule(SETTINGS_DEBOUNCE_MS);
    }

    /** Style tab: set (or clear, when equal to the script defaults) the override of one row. Render-only: no re-run. */
    setStyle(id: string, value: unknown): void {
        const items = evoStyleItems(this.output);
        const item = items.find((i) => i.id === id);
        if (!item) return;
        const cur = this.settings.styles ?? {};
        const next = setEvoOverride(pruneEvoStyles(cur, items), item, value);
        if (JSON.stringify(next) === JSON.stringify(cur)) return;
        this.settings.styles = next;
        this.onSettings?.();
        this.onPersist?.();
        this._emit();
    }

    setName(name: string): void {
        if (this.settings.name === name) return;
        this.settings.name = name;
        this.onSettings?.();
        this.onPersist?.();
        this._emit();
    }

    // --- running ---

    schedule(delayMs: number): void {
        if (this._destroyed) return;
        if (this._hiddenSkip()) { this._defer(); return; }
        if (this._timer !== null) clearTimeout(this._timer);
        if (this._tickTimer !== null) { clearTimeout(this._tickTimer); this._tickTimer = null; }
        this._timer = setTimeout(() => {
            this._timer = null;
            if (this._hiddenSkip()) { this._defer(); return; }
            if (this._holdsRuns()) return; // released by notifyHoldReleased / the hold timeout
            this._quiet = false;
            void this._run();
        }, delayMs);
    }

    rerun(): void {
        this.schedule(0);
    }

    runnerAvailable(): void {
        if (this._pendingRunner) { this._pendingRunner = false; this.schedule(0); }
    }

    private _runKey(): string {
        return JSON.stringify([this.settings.source, this.settings.lang, this.settings.inputs, this._ctxKey, this.settings.strategyOverrides ?? {}]);
    }

    /** One run at a time; a request that arrives while a run is in flight is kept (only the latest) and runs right after it */
    private async _run(): Promise<void> {
        if (this._destroyed) return;
        if (this._inflight) { this._queued = true; return; }
        this._inflight = true;
        try {
            await this._runOnce();
        } finally {
            this._inflight = false;
            this._quiet = false;
            if (this._queued && !this._destroyed) { this._queued = false; this.schedule(0); }
        }
    }

    /**
     * Pure snapshot of the request a run would send (no state, status, event or output change; the runner is not called).
     * `patch` merges over the current inputs / strategy overrides (overrides are re-sanitized). Null without bars or source.
     * Never carries `varip`.
     */
    buildRunRequest(patch?: { inputs?: Record<string, unknown>; strategyOverrides?: Record<string, unknown> }): EvoRunRequest | null {
        const bars = this._bars;
        if (bars.length === 0 || !this.settings.source.trim()) return null;
        const so = patch?.strategyOverrides !== undefined
            ? sanitizeStrategyOverrides({ ...this.settings.strategyOverrides, ...patch.strategyOverrides })
            : this.settings.strategyOverrides;
        return {
            source: this.settings.source, lang: this.settings.lang, key: this._runKeyId,
            inputs: { ...this.settings.inputs, ...(patch?.inputs ?? {}) }, bars: toColumns(bars),
            chart: this._ctx ? {
                symbol: this._ctx.symbol, exchange: this._ctx.exchange ?? '', timeframe: this._ctx.timeframe,
                tickerid: this._ctx.exchange ? `${this._ctx.exchange}:${this._ctx.symbol}` : this._ctx.symbol,
            } : null,
            realtime: { forming: this._isForming(bars) },
            ...this._chartColorsField(),
            ...(so && Object.keys(so).length > 0 ? { strategyOverrides: { ...so } } : {}),
        };
    }

    private async _runOnce(): Promise<void> {
        const bars = this._bars;
        if (bars.length === 0 || !this.settings.source.trim()) {
            // nothing to run: an owed re-run is void, so the previous strategy result must not stay "updating" forever
            if (this._stale) { this._stale = null; if (this.status === 'running') this.status = 'idle'; this._emit(); }
            return;
        }
        if (!_runner) { this._pendingRunner = true; return; }
        const seq = ++this._seq;
        const barsLen = bars.length;
        const quiet = this._quiet;
        const key = this._runKey();
        const forming = this._isForming(bars);
        const varip = this.output !== null && this._outKey === key ? this.output.varip : undefined;
        this._tickKey = EvoScriptCore._barKey(bars);
        const info = this._captureRunInfo(bars, key, forming);
        if (!quiet) {
            this.status = 'running';
            this._emit();
        }
        const t0 = Date.now();
        this._lastRunStart = t0;
        let res: any;
        const req = this.buildRunRequest()!;
        if (varip !== undefined) req.realtime = { forming, varip };
        try {
            res = await _runner(req);
        } catch (e) {
            res = { error: { message: e instanceof Error ? e.message : String(e) } };
        }
        const elapsed = Date.now() - t0;
        if (this._destroyed || seq !== this._seq) return; // stale
        // tolerate the raw worker response shape {ok, output|error}
        if (res && typeof res === 'object' && res.ok === true && res.output) res = res.output;
        else if (res && typeof res === 'object' && res.ok === false) res = { error: res.error };

        // cancelled by a newer run (host coalescing / worker restart): never an error, keep the previous output and try again shortly
        const cancelled = res && typeof res === 'object' && (res.superseded === true || (res.error && (res.error.kind === 'superseded' || /superseded by a newer run/i.test(String(res.error.message ?? res.error)))));
        if (cancelled) {
            // a cancelled run is not a run: counters stay, the previous output stays; retry a few times, then rely on the next schedule()
            this.status = this.output ? 'ok' : (this._stale ? 'running' : 'idle');
            this._emit();
            if (this._supersededTries < 5) { this._supersededTries++; setTimeout(() => { if (!this._destroyed) this.schedule(0); }, 150 * this._supersededTries); }
            return;
        }
        this._supersededTries = 0;
        this.lastRunMs = elapsed;
        this.runCount++;
        this.lastBars = barsLen;
        this.ms = typeof res?.ms === 'number' ? res.ms : this.lastRunMs;
        // engine / worker not up yet (page still loading after a reload): keep waiting instead of showing an error
        const notReady = res && typeof res === 'object' && res.error && /engine not (loaded|ready)/i.test(String(res.error.message ?? res.error));
        if (notReady && this._notReadyTries < 40) {
            this._notReadyTries++;
            this.status = this._stale ? 'running' : 'idle';
            this._emit();
            setTimeout(() => { if (!this._destroyed) this.schedule(0); }, 500);
            return;
        }
        this._notReadyTries = 0;
        this._ranOnce = true;
        if (!res || typeof res !== 'object' || res.error) {
            this.status = 'error';
            this.error = normalizeError(res?.error ?? 'Runner returned no output');
            if (!STRATEGY_SRC_RE.test(this.settings.source)) this._isStrategy = false;
            this.output = null;
            this._stale = null;
            this.runLen = 0;
            this.runInfo = null;
            this._emit();
            return;
        }
        try {
            this.output = normalizeEvoOutput(res);
        } catch (e) {
            this.status = 'error';
            this.error = { message: `Bad script output: ${e instanceof Error ? e.message : String(e)}` };
            this.output = null;
            this._stale = null;
            this.runInfo = null;
            this._emit();
            return;
        }
        this._outKey = key;
        this._stale = null;
        this._isStrategy = !!this.output.strategy;
        if (this._pruneStyles) {
            this._pruneStyles = false;
            const cur = this.settings.styles ?? {};
            const kept = pruneEvoStyles(cur, evoStyleItems(this.output));
            if (Object.keys(kept).length !== Object.keys(cur).length) { this.settings.styles = kept; this.onSettings?.(); this.onPersist?.(); }
        }
        this.status = 'ok';
        this.error = null;
        this.lastTitle = this.output.meta.shortTitle || this.output.meta.title;
        this.runLen = barsLen;
        this._runTimes = this.output.logs.length || this.output.alertEvents.length ? Float64Array.from(bars, (b) => b.time) : new Float64Array(0);
        this.runInfo = info;
        this._emit();
        try { evoScriptRunEvents.fire(this); } catch (e) { console.warn('evo-script run listener failed', e); }
        this._armCloseTimer(bars);
        if (this.output.meta.overlay !== this.settings.overlay) {
            this.settings.overlay = this.output.meta.overlay;
            this.onSettings?.();
            this.onPersist?.();
            this.onKindMismatch?.(this.settings.overlay);
        }
    }

    private _captureRunInfo(bars: readonly BarData[], key: string, forming: boolean): EvoRunInfo | null {
        const n = bars.length;
        if (n === 0) return null;
        const sec = (t: number): number => (t > 1e11 ? t / 1000 : t);
        let ctx: { symbol: string; replay: boolean; srcForming?: boolean } | null = null;
        try { ctx = this.alertContext?.() ?? null; } catch { ctx = null; }
        const dur = this._barDurationMs(bars);
        return {
            key, symbol: ctx?.symbol ?? '', timeframe: this._ctx?.timeframe ?? '', replay: ctx?.replay === true, chartSig: this._ctx?.chartSig ?? '', len: n,
            firstTime: sec(bars[0].time), lastTime: sec(bars[n - 1].time),
            prevTime: n >= 2 ? sec(bars[n - 2].time) : null, lastClose: bars[n - 1].close, prevClose: n >= 2 ? bars[n - 2].close : null,
            // bricks: the run is live when the newest SOURCE bar is still forming (the last brick may come from an older, closed bar)
            forming: forming || (!!this._ctx?.chartSig && ctx?.srcForming === true),
            prevProvisional: n >= 2 && (bars[n - 2] as { provisional?: boolean }).provisional === true,
            barSec: dur ? dur / 1000 : null,
        };
    }

    private _emit(): void {
        this.onChange?.();
        try { evoScriptEvents.fire(this.state(this.settings.name || this.output?.meta.shortTitle || this.output?.meta.title || 'Evo Script')); }
        catch (e) { console.warn('evo-script listener failed', e); }
    }

    destroy(): void {
        if (this.keepOnDestroy) return;
        this._destroyed = true;
        this._seq++;
        if (this._timer !== null) clearTimeout(this._timer);
        this._timer = null;
        if (this._tickTimer !== null) clearTimeout(this._tickTimer);
        this._tickTimer = null;
        if (this._holdTimer !== null) clearTimeout(this._holdTimer);
        this._holdTimer = null;
        if (this._closeTimer !== null) clearTimeout(this._closeTimer);
        this._closeTimer = null;
        this.runInfo = null;
        _cores.delete(this);
        notifyEvoScriptCoresChanged();
    }
}

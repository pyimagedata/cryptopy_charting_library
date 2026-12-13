/**
 * Base Indicator System
 * 
 * This module provides the foundation for all technical indicators.
 * Indicators can be either:
 * - Overlay: Drawn on top of the main price chart (e.g., EMA, Bollinger Bands)
 * - Panel: Drawn in a separate pane below the main chart (e.g., RSI, MACD)
 */

import { BarData } from '../model/data';
import { Delegate } from '../helpers/delegate';
import { IndicatorLegendInfo, legendTitleFromName } from './legend-info';
import { IntervalsVisibilities, ParsedTimeframe, isVisibleOnTimeframe, normalizeIntervalsVisibilities, parseTimeframe } from '../drawings/intervals-visibility';

export type { IndicatorLegendInfo, LegendPlot } from './legend-info';

/**
 * Indicator data point
 */
export interface IndicatorDataPoint {
    time: number;
    value: number;
    values?: number[];  // For multi-line indicators like MACD
}

/**
 * Indicator type
 */
export enum IndicatorType {
    Overlay = 'overlay',   // Drawn on main chart
    Panel = 'panel',       // Drawn in separate pane
}

/**
 * Indicator plot style
 */
export enum IndicatorStyle {
    Line = 'line',
    Dots = 'dots',
    Histogram = 'histogram',
}

/**
 * Base indicator options
 */
export interface IndicatorOptions {
    id: string;
    name: string;
    type: IndicatorType;
    visible: boolean;
    color: string;
    lineWidth: number;
    style: IndicatorStyle;  // Plot style (line, dots, etc.)
    /** Legend value decimals (undefined = adaptive "Default") */
    precision?: number;
    /** Intervals the indicator is shown on (undefined = all); same model as drawings */
    intervalsVisibilities?: IntervalsVisibilities;
}

/**
 * Default indicator options
 */
export const defaultIndicatorOptions: IndicatorOptions = {
    id: '',
    name: 'Indicator',
    type: IndicatorType.Overlay,
    visible: true,
    color: '#2962ff',
    lineWidth: 2,
    style: IndicatorStyle.Line,
};

/**
 * Indicator value range (for panel indicators)
 */
export interface IndicatorRange {
    min: number;
    max: number;
    fixedMin?: number;  // Fixed minimum (e.g., 0 for RSI)
    fixedMax?: number;  // Fixed maximum (e.g., 100 for RSI)
}

/**
 * Abstract base class for all indicators
 */
export abstract class Indicator {
    protected _options: IndicatorOptions;
    protected _data: IndicatorDataPoint[] = [];
    protected _sourceData: BarData[] = [];
    protected readonly _dataChanged = new Delegate<void>();
    protected _theme: 'dark' | 'light' = 'dark';
    private _parsedTimeframe: ParsedTimeframe | null = null;
    /**
     * Lazy compute: while the indicator is not `shown`, data pushes only store the source and set this flag;
     * calculate() runs the moment something needs the output (shown again, `data` read, alert / MCP readers).
     */
    private _calcStale = false;
    private _calcRunning = false;
    /** The chart type is not time-based (Renko / Line Break) and this indicator matches server data to bars by time */
    private _blockedByChartType = false;

    constructor(options: Partial<IndicatorOptions> = {}) {
        this._options = { ...defaultIndicatorOptions, ...options };
        if (!this._options.id) {
            this._options.id = `${this._options.name}_${Date.now()}`;
        }
        this._guardCalculate();
    }

    /**
     * Base-class guarantee: calculate() never runs while the indicator is hidden, whoever calls it (a subclass
     * that overrides setData, a setting handler, the host, a draft). A skipped call only marks the indicator
     * stale; the pending compute runs on show / ensureCalculated() through _runPending (which bypasses the guard).
     */
    private _guardCalculate(): void {
        const impl = this.calculate;
        this.calculate = (sourceData: BarData[]): void => {
            if (!this._calcRunning && this._skipCalc()) {
                this._sourceData = sourceData; // the latest bars win when it catches up
                this._calcStale = true;
                return;
            }
            impl.call(this, sourceData);
        };
    }

    /**
     * Chart theme, pushed down by IndicatorManager. Indicators that paint their own
     * text (labels, plates, callouts) need it: a plate hardcoded to black is
     * invisible on a light chart, and vice versa.
     */
    setTheme(theme: 'dark' | 'light'): void {
        this._theme = theme;
    }

    get theme(): 'dark' | 'light' {
        return this._theme;
    }

    protected get isDark(): boolean {
        return this._theme === 'dark';
    }

    /** Backing plate colour for on-canvas text, readable in either theme. */
    protected plateColor(alpha: number = 0.55): string {
        return this.isDark ? `rgba(0,0,0,${alpha})` : `rgba(255,255,255,${alpha + 0.25})`;
    }

    // --- Getters ---

    get dataChanged(): Delegate<void> {
        return this._dataChanged;
    }

    get id(): string {
        return this._options.id;
    }

    get name(): string {
        return this._options.name;
    }

    get type(): IndicatorType {
        return this._options.type;
    }

    get options(): Readonly<IndicatorOptions> {
        return this._options;
    }

    /**
     * Output points. Reading them brings a lazily skipped (hidden) indicator up to date first; for remote
     * (server-computed) indicators that also starts their debounced fetch (on demand, intended).
     */
    get data(): readonly IndicatorDataPoint[] {
        this.ensureCalculated();
        return this._data;
    }

    /**
     * Hidden indicators skip calculate() on data updates. Subclasses return false when they must keep
     * computing while hidden (e.g. Evo Script that hosts an alert or a strategy).
     */
    protected _lazyWhenHidden(): boolean {
        return true;
    }

    /** Not drawn right now and allowed to skip computing */
    private _skipCalc(): boolean {
        return !this.shown && this._lazyWhenHidden();
    }

    /**
     * Recompute from the stored source data, honouring the hidden skip (marks stale instead of computing).
     * Subclass setSettingValue / setting handlers must use this instead of calling calculate() directly.
     */
    protected _recalc(): void {
        if (this._sourceData.length === 0) return;
        if (this._skipCalc()) {
            this._calcStale = true;
            return;
        }
        this._calcStale = false;
        this.calculate(this._sourceData);
    }

    /** Subclass owes a recompute (e.g. a skipped Evo run): the next show / ensureCalculated() calls calculate() */
    protected _markStale(): void {
        this._calcStale = true;
    }

    /** Runs the pending lazy calculate(); true when it ran. Never fires dataChanged. */
    private _runPending(): boolean {
        if (!this._calcStale || this._calcRunning) return false;
        this._calcStale = false;
        this._calcRunning = true;
        try {
            this.calculate(this._sourceData);
        } finally {
            this._calcRunning = false;
        }
        return true;
    }

    /**
     * Compute now if a data push / recalculation was skipped while hidden. Cheap flag check otherwise.
     * Fires dataChanged only when it computed AND the indicator is drawn (a hidden reader needs no redraw).
     */
    ensureCalculated(): void {
        if (this._runPending() && this.shown) this._dataChanged.fire();
    }

    get visible(): boolean {
        return this._options.visible;
    }

    /**
     * Drawn right now: the user flag (eye) AND the current chart interval is inside the
     * indicator's "visibility on intervals" settings. Render / hit-test paths use this;
     * `visible` stays the eye state shown in the legend.
     */
    get shown(): boolean {
        if (!this._options.visible) return false;
        if (this._blockedByChartType) return false;
        return isVisibleOnTimeframe(this._options.intervalsVisibilities, this._parsedTimeframe);
    }

    /**
     * True for indicators that match server-side data to bars by TIME (funding, open interest, liquidations, news...):
     * meaningless on Renko / Line Break bricks. Such indicators are suspended there (not removed, `visible` untouched).
     */
    protected requiresTimeBars(): boolean {
        return false;
    }

    /** Suspended because the chart type is not time-based (see requiresTimeBars); the legend shows a note */
    get blockedByChartType(): boolean {
        return this._blockedByChartType;
    }

    /** Pushed by the chart widget: false on chart types whose display bars are not time bars (Renko, Line Break) */
    setChartTimeBased(timeBased: boolean): void {
        const blocked = !timeBased && this.requiresTimeBars();
        if (blocked === this._blockedByChartType) return;
        this._blockedByChartType = blocked;
        // unblocked: the chart's data push that follows (or the _draw safety net) catches up a stale compute
        this._dataChanged.fire();
    }

    /** The current chart interval is outside the "visibility on intervals" settings (eye state ignored) */
    get hiddenByInterval(): boolean {
        return !isVisibleOnTimeframe(this._options.intervalsVisibilities, this._parsedTimeframe);
    }

    /** Chart timeframe, pushed down by the chart widget (drives `shown`) */
    setTimeframe(timeframe: string): void {
        // No catch-up here: a setData with the new bars follows in the chart flow (a catch-up would compute on
        // the old bars first); any other path is covered by the ensureCalculated() safety net in the widget's _draw().
        this._parsedTimeframe = parseTimeframe(timeframe);
    }

    // --- Settings Provider Methods (IndicatorSettingsProvider interface) ---

    /**
     * Get settings configuration - auto-generates from options
     * Subclasses can override for custom settings UI
     */
    getSettingsConfig(): any {
        const inputRows: any[] = [];
        const styleRows: any[] = [];

        // Get all options from the indicator
        const allOptions = this._getAllOptions();

        for (const [key, value] of Object.entries(allOptions)) {
            // Skip internal/readonly options and the ones the dialog handles itself
            if (['id', 'name', 'type', 'visible', 'style', 'precision', 'intervalsVisibilities'].includes(key)) continue;

            if (typeof value === 'number') {
                const lower = key.toLowerCase();
                const step = Number.isInteger(value) ? 1 : 0.01;
                if (lower.includes('width')) {
                    styleRows.push({ type: 'lineWidth', key, label: 'Line Width', min: 1, max: 4 });
                } else if (lower.includes('period') || lower.includes('length')) {
                    inputRows.push({ type: 'number', key, label: this._formatLabel(key), min: 1, max: 500, step: 1 });
                } else if (lower.includes('level')) {
                    inputRows.push({ type: 'number', key, label: this._formatLabel(key), min: 0, max: 100, step: 1 });
                } else {
                    inputRows.push({ type: 'number', key, label: this._formatLabel(key), step });
                }
            } else if (key === 'source' && typeof value === 'string') {
                inputRows.push({
                    type: 'select', key, label: 'Source', defaultValue: value,
                    options: ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4'].map(v => ({ value: v, label: v })),
                });
            } else if (typeof value === 'string' && (value.startsWith('#') || value.startsWith('rgb'))) {
                styleRows.push({ type: 'color', key, label: key === 'color' ? 'Line Color' : this._formatLabel(key), defaultValue: value });
            } else if (typeof value === 'boolean') {
                inputRows.push({ type: 'checkbox', key, label: this._formatLabel(key), defaultValue: value });
            }
        }

        // Main colour first, its width right after it (the dialog folds them into one row)
        const order = (r: any) => (r.key === 'color' ? 0 : r.type === 'lineWidth' ? 1 : 2);
        styleRows.sort((a, b) => order(a) - order(b));

        return {
            name: this.name,
            tabs: [
                { id: 'inputs', label: 'Inputs', sections: [{ rows: inputRows }] },
                { id: 'style', label: 'Style', sections: [{ rows: styleRows }] },
            ]
        };
    }

    // --- Common settings (every indicator): precision + visibility on intervals ---

    getCommonSetting(key: string): any {
        return (this._options as any)[key];
    }

    setCommonSetting(key: string, value: any): void {
        if (key === 'intervalsVisibilities') {
            (this._options as any)[key] = value ? normalizeIntervalsVisibilities(value) : undefined;
        } else {
            (this._options as any)[key] = value;
        }
        if (this._calcStale && this.shown) this.ensureCalculated(); // the interval setting can make it shown
        this._dataChanged.fire();
    }

    /** The Precision select applies to indicators that print plot values in the legend */
    supportsPrecision(): boolean {
        try {
            return this.getLegendInfo().plots.some(p => p.text === undefined);
        } catch {
            return false;
        }
    }

    /** Recompute from the current source data (live settings apply) */
    recalculate(): void {
        if (this._sourceData.length > 0) {
            if (this._skipCalc()) this._calcStale = true;
            else {
                this._calcStale = false;
                this.calculate(this._sourceData);
            }
        }
        this._dataChanged.fire();
    }

    /**
     * Get all options including subclass-specific options
     */
    protected _getAllOptions(): Record<string, any> {
        return { ...this._options };
    }

    /**
     * Format key to readable label (e.g., 'lineWidth' -> 'Line Width')
     */
    private _formatLabel(key: string): string {
        return key
            .replace(/([A-Z])/g, ' $1')
            .replace(/^./, str => str.toUpperCase())
            .trim();
    }

    /**
     * Get setting value by key
     */
    getSettingValue(key: string): any {
        // Gorunurluk icin tek dogru kaynak _options: goz simgesi (setVisible) sadece
        // onu gunceller. Alt siniflarin tuttugu ayar kopyasi (ör. _optionsEx) eski
        // kalabiliyordu; ayarlar penceresi "Tamam"da bu eski degeri geri yazip
        // indikatoru gizliyordu (gizliyken kaydedilip sonra gozle acilan durum).
        if (key === 'visible') return this._options.visible;
        const allOptions = this._getAllOptions();
        return allOptions[key];
    }

    /**
     * Set setting value by key
     * @returns true if the change requires a recalculation (e.g. period change)
     */
    setSettingValue(key: string, value: any): boolean {
        const oldValue = (this._options as any)[key];
        if (oldValue === value) return false;

        // Update options
        (this._options as any)[key] = value;

        // Determine if recalculation is needed (default: any number change is usually a recalc)
        // Subclasses can override this logic or the whole method
        const needsRecalc = typeof value === 'number' &&
            (key.toLowerCase().includes('period') ||
                key.toLowerCase().includes('length') ||
                key.toLowerCase().includes('source') ||
                key.toLowerCase().includes('dev'));

        // Recalculate if needed and we have data
        if (needsRecalc && this._sourceData.length > 0) {
            if (this._skipCalc()) this._calcStale = true;
            else {
                this._calcStale = false;
                this.calculate(this._sourceData);
            }
        } else if (this._calcStale && this.shown) {
            this.ensureCalculated(); // e.g. the 'visible' key written by the settings dialog
        }

        this._dataChanged.fire();
        return needsRecalc;
    }

    /**
     * Legend row model (title, parameters, per-plot values at `index`).
     * `index` is the bar index under the crosshair; null/undefined means the last bar.
     * The default shows only the name; indicators with plain numeric plots override it.
     */
    getLegendInfo(_index?: number | null): IndicatorLegendInfo {
        return { title: legendTitleFromName(this.name), params: [], plots: [] };
    }

    // --- Abstract methods ---

    /**
     * Calculate indicator values from source OHLC data
     */
    abstract calculate(sourceData: BarData[]): void;

    /**
     * Get the value range for this indicator (used for panel indicators)
     */
    abstract getRange(visibleRange?: { from: number; to: number } | null): IndicatorRange;

    /**
     * Get short description for legend
     */
    abstract getDescription(index?: number): string;

    // --- Methods ---

    /**
     * Update source data and recalculate
     */
    setData(sourceData: BarData[]): void {
        this._sourceData = sourceData;
        if (this._skipCalc()) {
            // hidden: nothing is drawn, so no compute and no redraw; ensureCalculated() catches up on demand
            this._calcStale = true;
            return;
        }
        this._calcStale = false;
        this.calculate(sourceData);
        this._dataChanged.fire();
    }

    /**
     * Show/hide indicator
     */
    setVisible(visible: boolean): void {
        this._options.visible = visible;
        if (this._calcStale && this.shown) this._runPending(); // computed before the dataChanged below redraws
        this._dataChanged.fire();
    }

    /**
     * Update options
     */
    applyOptions(options: Partial<IndicatorOptions>): void {
        this._options = { ...this._options, ...options };
        if (this._calcStale && this.shown) this._runPending();
        this._dataChanged.fire();
    }

    /**
     * Get value at a specific index
     */
    getValueAt(index: number): IndicatorDataPoint | null {
        this.ensureCalculated();
        if (index >= 0 && index < this._data.length) {
            return this._data[index];
        }
        return null;
    }

    /**
     * Cleanup
     */
    destroy(): void {
        this._calcStale = false;
        this._data = [];
        this._sourceData = [];
        this._dataChanged.destroy();
    }
}

/**
 * Overlay indicator - drawn on top of main price chart
 */
export abstract class OverlayIndicator extends Indicator {
    constructor(options: Partial<IndicatorOptions> = {}) {
        super({ ...options, type: IndicatorType.Overlay });
    }

    /**
     * Overlay indicators use the main price scale range
     */
    getRange(visibleRange?: { from: number; to: number } | null): IndicatorRange {
        if (this._data.length === 0) {
            return { min: 0, max: 100 };
        }

        let min = Infinity;
        let max = -Infinity;

        const startIndex = visibleRange ? Math.max(0, Math.floor(visibleRange.from)) : 0;
        const endIndex = visibleRange ? Math.min(this._data.length - 1, Math.ceil(visibleRange.to)) : this._data.length - 1;

        for (let i = startIndex; i <= endIndex; i++) {
            const point = this._data[i];
            if (point && !isNaN(point.value) && isFinite(point.value)) {
                if (point.value < min) min = point.value;
                if (point.value > max) max = point.value;
            }
        }

        if (min === Infinity || max === -Infinity) {
            return { min: 0, max: 100 };
        }

        return { min, max };
    }
}

/**
 * Panel indicator - drawn in a separate pane below main chart
 */
export abstract class PanelIndicator extends Indicator {
    protected _paneHeight: number = 100;

    constructor(options: Partial<IndicatorOptions> = {}) {
        super({ ...options, type: IndicatorType.Panel });
    }

    get paneHeight(): number {
        return this._paneHeight;
    }

    setPaneHeight(height: number): void {
        this._paneHeight = height;
    }
}

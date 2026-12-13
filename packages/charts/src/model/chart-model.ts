import { TimeScale, TimeScaleOptions } from './time-scale';
import { PriceScale, PriceScaleOptions } from './price-scale';
import { Series } from './series';
import { BarData } from './data';
import { CandlestickSeries, CandlestickSeriesOptions } from './candlestick-series';
import { LineSeries, LineSeriesOptions } from './line-series';
import { AreaSeries, AreaSeriesOptions } from './area-series';
import { HeikenAshiSeries, HeikenAshiSeriesOptions } from '../series/heiken-ashi-series';
import { StyledSeries, StyledSeriesOptions } from '../series/styled-series';
import { DerivedBarSeries, DerivedBarSeriesOptions, DerivedKind } from '../series/derived-bar-series';
import { ChartStyleId } from '../renderers/chart-style-helpers';
import { Delegate } from '../helpers/delegate';
import { displaySymbol, exchangeAlias } from '../helpers/display-aliases';
import { FONT_SANS } from '../helpers/fonts';
/**
 * Layout options
 */
/** Extra autoscale content contributed by overlay indicators */
export interface AutoscaleExtra {
    min: number;
    max: number;
    padTopPx?: number;
    padBottomPx?: number;
}

export interface LayoutOptions {
    backgroundColor: string;
    textColor: string;
    fontSize: number;
    fontFamily: string;
}

/**
 * Grid options
 */
export interface GridOptions {
    vertLines: {
        visible: boolean;
        color: string;
        style: 'solid' | 'dashed' | 'dotted';
    };
    horzLines: {
        visible: boolean;
        color: string;
        style: 'solid' | 'dashed' | 'dotted';
    };
}

/**
 * Crosshair options
 */
export interface CrosshairOptions {
    mode: 'normal' | 'magnet';
    vertLine: {
        visible: boolean;
        color: string;
        width: number;
        style: 'solid' | 'dashed' | 'dotted';
        labelVisible: boolean;
        labelBackgroundColor: string;
    };
    horzLine: {
        visible: boolean;
        color: string;
        width: number;
        style: 'solid' | 'dashed' | 'dotted';
        labelVisible: boolean;
        labelBackgroundColor: string;
    };
}

/**
 * Watermark options
 */
export interface WatermarkOptions {
    visible: boolean;
    color: string;
    text: string;
    fontSize: number;
    fontFamily: string;
    align: 'left' | 'center' | 'right';
    vertAlign: 'top' | 'middle' | 'bottom';
}

/**
 * Chart model options
 */
export interface ChartModelOptions {
    width: number;
    height: number;
    layout: LayoutOptions;
    grid: GridOptions;
    crosshair: CrosshairOptions;
    /** Full-width last price line across the main pane (colour follows the last price label). */
    priceLine: { visible: boolean };
    watermark: WatermarkOptions;
    timeScale: Partial<TimeScaleOptions>;
    rightPriceScale: Partial<PriceScaleOptions>;
    leftPriceScale: Partial<PriceScaleOptions>;
    locale: 'en' | 'tr';
    branding: BrandingOptions;
    theme: 'dark' | 'light';
}

/**
 * Branding options for logo customization
 */
export interface BrandingOptions {
    logo?: {
        text?: string;       // Logo text (e.g., 'MyApp')
        imageUrl?: string;   // Alternative logo image URL
        visible?: boolean;   // Visibility control (default: true)
    };
}

/**
 * Default chart options - matches original JavaScript design
 */
export const defaultChartOptions: ChartModelOptions = {
    width: 0,
    height: 0,
    layout: {
        backgroundColor: '#ffffff',  // Light background
        textColor: '#131722',
        fontSize: 12,
        fontFamily: FONT_SANS,
    },
    grid: {
        vertLines: {
            visible: true,
            color: 'rgba(0, 0, 0, 0.15)',  // soft layout: dotted, ~15-18% alpha (themes.ts overrides per theme)
            style: 'dotted',
        },
        horzLines: {
            visible: true,
            color: 'rgba(0, 0, 0, 0.15)',  // soft layout: dotted, ~15-18% alpha (themes.ts overrides per theme)
            style: 'dotted',
        },
    },
    crosshair: {
        mode: 'magnet',
        vertLine: {
            visible: true,
            color: '#8e8e98',  // neutral grey, readable on both themes
            width: 1,
            style: 'dashed',
            labelVisible: true,
            labelBackgroundColor: '#2962ff',     // Blue accent
        },
        horzLine: {
            visible: true,
            color: '#8e8e98',
            width: 1,
            style: 'dashed',
            labelVisible: true,
            labelBackgroundColor: '#2962ff',
        },
    },
    priceLine: {
        visible: true,
    },
    watermark: {
        visible: false,
        color: 'rgba(0, 0, 0, 0.08)',
        text: '',
        fontSize: 48,
        fontFamily: FONT_SANS,
        align: 'center',
        vertAlign: 'middle',
    },
    timeScale: {},
    rightPriceScale: {},
    leftPriceScale: {},
    locale: 'en',
    branding: {
        logo: {
            text: 'cryptopy',
            visible: true,
        },
    },
    theme: 'light',
};

/**
 * Invalidation reasons
 */
export enum InvalidateReason {
    Layout = 'layout',
    Data = 'data',
    Cursor = 'cursor',
}

/**
 * Chart model - central data/logic layer
 */
export class ChartModel {
    private _options: ChartModelOptions;
    private readonly _timeScale: TimeScale;
    private readonly _rightPriceScale: PriceScale;
    private readonly _leftPriceScale: PriceScale;
    private _serieses: Series[] = [];

    private readonly _invalidated = new Delegate<InvalidateReason>();
    private _crosshairPosition: { x: number; y: number; visible: boolean } | null = null;

    private _symbol: string = '';
    private _timeframe: string = '';
    private _exchange: string = 'BINANCE';
    private _marketType: 'spot' | 'futures' = 'spot';  // Default to spot for consistency with BINANCE

    constructor(options: Partial<ChartModelOptions> = {}) {
        this._options = this._mergeOptions(defaultChartOptions, options);

        this._timeScale = new TimeScale(this._options.timeScale);
        this._rightPriceScale = new PriceScale(this._options.rightPriceScale);
        this._leftPriceScale = new PriceScale(this._options.leftPriceScale);
        this._rightPriceScale.setPrecisionProvider(() => this._pricePrecisionOverride ?? this._serieses[0]?.pricePrecision ?? null);
    }

    private _pricePrecisionOverride: number | null = null;

    /** Host fiyat hassasiyetini zorlar; null = otomatik (veriden). */
    setPricePrecision(precision: number | null): void {
        this._pricePrecisionOverride = precision === null || !isFinite(precision)
            ? null
            : Math.max(0, Math.min(8, Math.round(precision)));
        this._invalidated.fire(InvalidateReason.Data);
    }

    get pricePrecisionOverride(): number | null {
        return this._pricePrecisionOverride;
    }

    setCrosshairPosition(x: number, y: number, visible: boolean): void {
        this._crosshairPosition = { x, y, visible };
        this._invalidated.fire(InvalidateReason.Cursor);
    }

    get crosshairPosition() {
        return this._crosshairPosition;
    }

    setSymbol(symbol: string): void {
        this._symbol = symbol;
        this._updateWatermarkText();
        this._invalidated.fire(InvalidateReason.Data);
    }

    get symbol(): string {
        return this._symbol;
    }

    setTimeframe(timeframe: string): void {
        this._timeframe = timeframe;
        this._updateWatermarkText();
        this._invalidated.fire(InvalidateReason.Data);
    }

    get timeframe(): string {
        return this._timeframe;
    }

    setExchange(exchange: string): void {
        this._exchange = exchange;
        // Determine market type from exchange string
        // COMEX vadeli/surekli kontrat borsasi (orn. GC1! altin vadeli) ama adinda
        // kripto borsalari gibi "FUTURES" gecmiyor.
        this._marketType = (exchange.includes('FUTURES') || exchange === 'COMEX') ? 'futures' : 'spot';
        this._invalidated.fire(InvalidateReason.Data);
    }

    get exchange(): string {
        return this._exchange;
    }

    get marketType(): 'spot' | 'futures' {
        return this._marketType;
    }

    /** Get human-readable exchange name */
    get exchangeDisplayName(): string {
        const names: Record<string, string> = {
            'BIST': 'BIST',
            'BINANCE': 'Binance',
            'BINANCE-FUTURES': 'Binance',
            'BYBIT': 'Bybit',
            'BYBIT-FUTURES': 'Bybit',
            'OKX': 'OKX',
            'OKX-FUTURES': 'OKX'
        };
        return exchangeAlias(this._exchange) ?? (names[this._exchange] || this._exchange);
    }

    /** Get market type display name */
    get marketTypeDisplayName(): string {
        if (this._exchange === 'BIST') {
            return 'Hisse';
        }
        if (this._exchange === 'COMEX') {
            return 'Futures';
        }
        return this._marketType === 'futures' ? 'Perpetual Contract' : 'Spot';
    }

    private _updateWatermarkText(): void {
        const text = `${displaySymbol(this._symbol)} ${this._timeframe}`.trim();
        this._options.watermark.text = text;
    }

    // --- Getters ---

    get options(): Readonly<ChartModelOptions> {
        return this._options;
    }

    get timeScale(): TimeScale {
        return this._timeScale;
    }

    get rightPriceScale(): PriceScale {
        return this._rightPriceScale;
    }

    get leftPriceScale(): PriceScale {
        return this._leftPriceScale;
    }

    get serieses(): readonly Series[] {
        return this._serieses;
    }

    // --- Events ---

    get invalidated(): Delegate<InvalidateReason> {
        return this._invalidated;
    }

    // --- Series management ---

    addCandlestickSeries(options?: Partial<CandlestickSeriesOptions>): CandlestickSeries {
        const series = new CandlestickSeries(options);
        this._addSeries(series);
        return series;
    }

    addLineSeries(options?: Partial<LineSeriesOptions>): LineSeries {
        const series = new LineSeries(options);
        this._addSeries(series);
        return series;
    }

    addAreaSeries(options?: Partial<AreaSeriesOptions>): AreaSeries {
        const series = new AreaSeries(options);
        this._addSeries(series);
        return series;
    }

    addHeikenAshiSeries(options?: Partial<HeikenAshiSeriesOptions>): HeikenAshiSeries {
        const series = new HeikenAshiSeries(this, options);
        this._addSeries(series);
        return series;
    }

    addStyledSeries(style: ChartStyleId, options?: Partial<StyledSeriesOptions>): StyledSeries {
        const series = new StyledSeries(style, options);
        this._addSeries(series);
        return series;
    }

    addDerivedSeries(kind: DerivedKind, options?: Partial<DerivedBarSeriesOptions>, renko?: unknown, lineBreak?: unknown): DerivedBarSeries {
        const series = new DerivedBarSeries(kind, options, renko, lineBreak);
        this._addSeries(series);
        return series;
    }

    removeSeries(series: Series): void {
        const index = this._serieses.indexOf(series);
        if (index >= 0) {
            this._serieses.splice(index, 1);
            series.destroy();
            this._invalidated.fire(InvalidateReason.Data);
        }
    }

    private _addSeries(series: Series): void {
        this._serieses.push(series);
        series.dataChanged.subscribe(() => this._onSeriesDataChanged());
        this._invalidated.fire(InvalidateReason.Data);
    }

    private _onSeriesDataChanged(): void {
        this._syncDerivedAll();
        this._updateTimeScalePoints();
        this._updatePriceRange();
        this._invalidated.fire(InvalidateReason.Data);
    }

    // --- Size management ---

    setSize(width: number, height: number): void {
        this._options.width = width;
        this._options.height = height;

        // Distribute height (for now, single pane)
        const priceScaleHeight = height;
        this._rightPriceScale.setHeight(priceScaleHeight);
        this._leftPriceScale.setHeight(priceScaleHeight);

        this._invalidated.fire(InvalidateReason.Layout);
    }

    setWidth(width: number): void {
        this._timeScale.setWidth(width);
        this._invalidated.fire(InvalidateReason.Layout);
    }

    // --- Updates ---

    /** Resync derived (display) data of every series; cheap when the raw data did not change */
    private _syncDerivedAll(): void {
        for (const series of this._serieses) series.syncDerived();
    }

    /** Bars of the main series as drawn (display data) */
    mainDisplayBars(): readonly BarData[] {
        return (this._serieses[0]?.displayData ?? []) as readonly BarData[];
    }

    /** Raw (source) bars of the main series */
    mainSourceBars(): readonly BarData[] {
        return (this._serieses[0]?.data ?? []) as readonly BarData[];
    }

    private _updateTimeScalePoints(): void {
        // Find max display points across all series (display data may differ from the raw data)
        let maxPoints = 0;
        for (const series of this._serieses) {
            maxPoints = Math.max(maxPoints, series.displayData.length);
        }
        this._timeScale.setPointsCount(maxPoints);
    }

    private _autoscaleProvider: ((from: number, to: number) => AutoscaleExtra | null) | null = null;

    /**
     * Extra content (overlay indicator plots, shapes) that the main price scale autoscale must include.
     * `padTopPx` / `padBottomPx` ask for pixel room beyond the value range (markers drawn above / below bars).
     */
    setAutoscaleProvider(fn: ((from: number, to: number) => AutoscaleExtra | null) | null): void {
        this._autoscaleProvider = fn;
    }

    private _updatePriceRange(): void {
        const visibleRange = this._timeScale.visibleRange();
        if (!visibleRange) return;

        let min = Infinity;
        let max = -Infinity;

        for (const series of this._serieses) {
            const range = series.getPriceRange(visibleRange.from, visibleRange.to);
            if (range) {
                min = Math.min(min, range.min);
                max = Math.max(max, range.max);
            }
        }

        if (min !== Infinity && this._autoscaleProvider) {
            let ext: AutoscaleExtra | null = null;
            try { ext = this._autoscaleProvider(visibleRange.from, visibleRange.to); } catch { ext = null; }
            if (ext) {
                min = Math.min(min, ext.min);
                max = Math.max(max, ext.max);
                const ps = this._rightPriceScale;
                // pixel room beyond the scale margins that are already reserved
                const top = Math.max(0, (ext.padTopPx ?? 0) - ps.topMarginPx);
                const bottom = Math.max(0, (ext.padBottomPx ?? 0) - ps.bottomMarginPx);
                const room = ps.internalHeight - top - bottom;
                if ((top > 0 || bottom > 0) && room > 40) {
                    const perPx = (max > min ? max - min : Math.abs(max) * 0.01 || 1) / room;
                    min -= bottom * perPx;
                    max += top * perPx;
                }
            }
        }

        if (min !== Infinity) {
            this._rightPriceScale.updatePriceRange(min, max);
        }
    }

    recalculateAllPanes(): void {
        this._updatePriceRange();
        this._invalidated.fire(InvalidateReason.Data);
    }

    /** Re-run autoscale only (no invalidation, no data re-push into indicators). Caller is responsible for redrawing. */
    refreshAutoscale(): void {
        this._updatePriceRange();
    }

    lightUpdate(): void {
        this._invalidated.fire(InvalidateReason.Cursor);
    }

    fullUpdate(): void {
        this._syncDerivedAll();
        this._updateTimeScalePoints();
        this._updatePriceRange();
        this._invalidated.fire(InvalidateReason.Layout);
    }

    // --- Private ---

    private _mergeOptions<T extends object>(defaults: T, overrides: Partial<T>): T {
        const result = { ...defaults };
        for (const key in overrides) {
            if (overrides[key] !== undefined) {
                if (typeof overrides[key] === 'object' && !Array.isArray(overrides[key])) {
                    (result as any)[key] = this._mergeOptions(
                        (defaults as any)[key] || {},
                        overrides[key] as object
                    );
                } else {
                    (result as any)[key] = overrides[key];
                }
            }
        }
        return result;
    }

    // --- Cleanup ---

    destroy(): void {
        for (const series of this._serieses) {
            series.destroy();
        }
        this._serieses = [];
        this._timeScale.destroy();
        this._rightPriceScale.destroy();
        this._leftPriceScale.destroy();
        this._invalidated.destroy();
    }
}

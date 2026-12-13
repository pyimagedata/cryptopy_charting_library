import { Series, SeriesOptionsBase, SeriesType, BarWithCoordinates } from '../model/series';
import { PriceScale } from '../model/price-scale';
import { TimeScale } from '../model/time-scale';
import { BarData } from '../model/data';
import { ChartStyleId, autoscaleModeFor, baseLevelPrice } from '../renderers/chart-style-helpers';
import { createStyleRenderer } from '../renderers/chart-style-renderers';

export interface StyledSeriesOptions extends SeriesOptionsBase {
    style: ChartStyleId;
    upColor: string;
    downColor: string;
    /** Close / main line colour (line-with-markers, step line, HLC area close line) */
    lineColor: string;
    lineWidth: number;
    /** Bars: draw high-low-close only (no open tick) */
    hlcOnly: boolean;
    /** Baseline: base level as a percentage of the visible price range */
    baseLevelPct: number;
    topLineColor: string;
    topFillColor: string;
    bottomLineColor: string;
    bottomFillColor: string;
}

export const defaultStyledOptions: Omit<StyledSeriesOptions, 'style'> = {
    visible: true,
    priceScaleId: 'right',
    upColor: '#26a69a',
    downColor: '#ef5350',
    lineColor: '#2962ff',
    lineWidth: 2,
    hlcOnly: false,
    baseLevelPct: 50,
    topLineColor: '#26a69a',
    topFillColor: 'rgba(38, 166, 154, 0.25)',
    bottomLineColor: '#ef5350',
    bottomFillColor: 'rgba(239, 83, 80, 0.25)',
};

/**
 * One series for every time-based chart style that only changes how the (1:1) OHLC bars are drawn.
 * The renderer comes from getRenderer(); the autoscale source depends on the style.
 */
export class StyledSeries extends Series<BarData> {
    private _styled: StyledSeriesOptions;
    private _baseLevelCoordinate: number | null = null;

    constructor(style: ChartStyleId, options: Partial<StyledSeriesOptions> = {}) {
        super(SeriesType.Bar, options);
        this._styled = { ...defaultStyledOptions, ...options, style };
        this._options = this._styled;
    }

    get style(): ChartStyleId {
        return this._styled.style;
    }

    get styledOptions(): Readonly<StyledSeriesOptions> {
        return this._styled;
    }

    applyOptions(options: Partial<StyledSeriesOptions>): void {
        this._styled = { ...this._styled, ...options };
        this._options = this._styled;
    }

    /** Baseline: y (media px) of the base level from the last calculateCoordinates, null when unknown */
    get baseLevelCoordinate(): number | null {
        return this._baseLevelCoordinate;
    }

    override calculateCoordinates(timeScale: TimeScale, priceScale: PriceScale, from: number, to: number): BarWithCoordinates[] {
        if (this._styled.style === 'baseline') {
            const r = priceScale.priceRange;
            this._baseLevelCoordinate = r ? priceScale.priceToCoordinate(baseLevelPrice(r.min, r.max, this._styled.baseLevelPct)) : null;
        }
        return super.calculateCoordinates(timeScale, priceScale, from, to);
    }

    getRenderer(): unknown {
        return createStyleRenderer(this);
    }

    /** Colour for the last-price label / legend. */
    lastValueColor(bar: BarData): string {
        switch (this._styled.style) {
            case 'bars':
            case 'hollow-candles':
            case 'high-low':
                return bar.close >= bar.open ? this._styled.upColor : this._styled.downColor;
            default:
                return this._styled.lineColor;
        }
    }

    override getPriceRange(from: number, to: number): { min: number; max: number } | null {
        return autoscaleModeFor(this._styled.style) === 'close' ? this.closeOnlyPriceRange(from, to) : super.getPriceRange(from, to);
    }
}

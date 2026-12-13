
import { Series, SeriesOptionsBase, SeriesType } from '../model/series';
import { BarData } from '../model/data';
import { ChartModel } from '../model/chart-model';

// Local interface for canvas renderer
interface CanvasRenderer {
    draw(ctx: any, bars?: any, backgroundColor?: string, barSpacing?: number): void;
}


/**
 * Heiken Ashi options
 */
export interface HeikenAshiSeriesOptions extends SeriesOptionsBase {
    upColor: string;
    downColor: string;
    wickVisible: boolean;
    borderVisible: boolean;
}

/**
 * Heiken Ashi Series
 */
export class HeikenAshiSeries extends Series<BarData> {
    private _haData: BarData[] = [];
    protected _options: HeikenAshiSeriesOptions;

    // We need access to the model for the renderer
    public readonly model: ChartModel;

    constructor(model: ChartModel, options: Partial<HeikenAshiSeriesOptions> = {}) {
        super(SeriesType.Candlestick, options); // Heiken Ashi behaves like Candlestick
        this.model = model;
        this._options = {
            visible: true,
            priceScaleId: 'right',
            upColor: '#26a69a',
            downColor: '#ef5350',
            wickVisible: true,
            borderVisible: false,
            ...options,
        };
    }

    public get haOptions(): HeikenAshiSeriesOptions {
        return this._options;
    }

    public applyOptions(options: Partial<HeikenAshiSeriesOptions>): void {
        this._options = { ...this._options, ...options };
        this._dataChanged.fire();
    }

    // Memo of the raw data the current _haData was built from (length, first time, last bar OHLCV)
    private _memoLen = -1;
    private _memoFirstTime: number | null = null;
    private _memoLast: BarData | null = null;
    /** Raw index from which _haData must be rebuilt regardless of the memo (0 = everything) */
    private _dirtyFrom: number | null = 0;

    public override destroy(): void {
        super.destroy();
        this._haData = [];
    }

    public get haData(): BarData[] {
        this.syncDerived();
        return this._haData;
    }

    /** Heikin-Ashi bars are what is drawn, autoscaled and fed to indicators */
    public override get displayData(): readonly BarData[] {
        this.syncDerived();
        return this._haData;
    }

    private _version = 0;

    public override get derivedVersion(): number {
        this.syncDerived();
        return this._version;
    }

    public override invalidateDerived(fromIndex: number = 0): void {
        const f = Math.max(0, fromIndex);
        this._dirtyFrom = this._dirtyFrom === null ? f : Math.min(this._dirtyFrom, f);
    }

    /**
     * Rebuild _haData when the raw data changed (also after in-place mutation by the host's live tick
     * path / replay). Memoised on (length, first time, last bar OHLCV): O(1) when nothing changed.
     * Appends / last-bar updates recompute only from the previous last bar; anything else recomputes all.
     */
    public override syncDerived(): void {
        const data = this._data;
        const n = data.length;
        const last = n > 0 ? data[n - 1] : null;
        const firstTime = n > 0 ? data[0].time : null;
        const sameLast = !!last && !!this._memoLast
            && last.time === this._memoLast.time && last.open === this._memoLast.open
            && last.high === this._memoLast.high && last.low === this._memoLast.low
            && last.close === this._memoLast.close && last.volume === this._memoLast.volume;
        if (this._dirtyFrom === null && n === this._memoLen && firstTime === this._memoFirstTime
            && (n === 0 || sameLast)) {
            return;
        }
        let from: number;
        if (this._dirtyFrom !== null) {
            from = this._dirtyFrom;
        } else if (n < this._memoLen || firstTime !== this._memoFirstTime) {
            from = 0;
        } else {
            from = Math.max(0, this._memoLen - 1);
        }
        this._dirtyFrom = null;
        from = Math.min(from, this._haData.length, n);
        this._computeFrom(data, from);
        this._version++;
        this._memoLen = n;
        this._memoFirstTime = firstTime;
        this._memoLast = last ? { ...last } : null;
    }

    /** Keeps _haData[0..from) and recomputes the rest from the raw bars */
    private _computeFrom(data: readonly BarData[], from: number): void {
        const ha = this._haData;
        ha.length = from;
        for (let i = from; i < data.length; i++) {
            const bar = data[i];
            // HA Close = (Open + High + Low + Close) / 4
            const haClose = (bar.open + bar.high + bar.low + bar.close) / 4;
            if (i === 0) {
                ha.push({ time: bar.time, open: (bar.open + bar.close) / 2, high: bar.high, low: bar.low, close: haClose, volume: bar.volume });
                continue;
            }
            const prev = ha[i - 1];
            // HA Open = (Prev HA Open + Prev HA Close) / 2
            const haOpen = (prev.open + prev.close) / 2;
            ha.push({
                time: bar.time,
                open: haOpen,
                high: Math.max(bar.high, haOpen, haClose),
                low: Math.min(bar.low, haOpen, haClose),
                close: haClose,
                volume: bar.volume,
            });
        }
    }

    public getRenderer(): CanvasRenderer {
        return new HeikenAshiRenderer(this);
    }
}

// Re-export BitmapCoordinatesScope for renderers
interface BitmapCoordinatesScope {
    readonly context: CanvasRenderingContext2D;
    readonly mediaSize: { width: number; height: number };
    readonly bitmapSize: { width: number; height: number };
    readonly horizontalPixelRatio: number;
    readonly verticalPixelRatio: number;
}

interface BarWithCoordinates {
    index: number;
    x: number;
    data: BarData;
    openY?: number;
    highY?: number;
    lowY?: number;
    closeY?: number;
}

/**
 * Heiken Ashi Renderer
 */
class HeikenAshiRenderer implements CanvasRenderer {
    /** Per-bar colour override (Evo Script barcolor): bar index -> colour, null = series colours */
    barColor: ((index: number) => string | null) | null = null;

    constructor(private _series: HeikenAshiSeries) { }

    public draw(scope: BitmapCoordinatesScope, bars: BarWithCoordinates[], _backgroundColor: string = '#1a1a2e', barSpacing: number = 6): void {
        if (bars.length === 0) return;

        const { context: ctx, horizontalPixelRatio, verticalPixelRatio } = scope;
        const options = this._series.haOptions;

        // Calculate bar width based on spacing
        const barWidth = Math.max(1, Math.floor(barSpacing * 0.8 * horizontalPixelRatio));
        const wickWidth = Math.max(1, Math.floor(1 * horizontalPixelRatio));

        for (const bar of bars) {
            const data = bar.data;
            const isUp = data.close >= data.open;
            const color = (this.barColor && this.barColor(bar.index)) || (isUp ? options.upColor : options.downColor);

            const x = Math.round(bar.x * horizontalPixelRatio);
            const openY = Math.round((bar.openY ?? 0) * verticalPixelRatio);
            const highY = Math.round((bar.highY ?? 0) * verticalPixelRatio);
            const lowY = Math.round((bar.lowY ?? 0) * verticalPixelRatio);
            const closeY = Math.round((bar.closeY ?? 0) * verticalPixelRatio);

            const bodyTop = Math.min(openY, closeY);
            const bodyBottom = Math.max(openY, closeY);
            const bodyHeight = Math.max(1, bodyBottom - bodyTop);

            // Draw wick
            if (options.wickVisible) {
                ctx.fillStyle = color;
                ctx.fillRect(
                    x - Math.floor(wickWidth / 2),
                    highY,
                    wickWidth,
                    lowY - highY
                );
            }

            // Draw body
            const bodyX = x - Math.floor(barWidth / 2);
            ctx.fillStyle = color;
            ctx.fillRect(bodyX, bodyTop, barWidth, bodyHeight);
        }
    }
}


import { BarData, LineData, SeriesDataItem, isBarData, isLineData } from './data';
import { PriceScale } from './price-scale';
import { TimeScale } from './time-scale';
import { Coordinate, TimePointIndex } from './coordinate';
import { Delegate } from '../helpers/delegate';
import { decimalPlaces } from '../helpers/math';

/**
 * Series type enum
 */
export enum SeriesType {
    Candlestick = 'Candlestick',
    Line = 'Line',
    Area = 'Area',
    Bar = 'Bar',
    Histogram = 'Histogram',
}

/**
 * Base series options
 */
export interface SeriesOptionsBase {
    visible: boolean;
    priceScaleId: 'left' | 'right' | string;
}

/**
 * Bar with screen coordinates
 */
export interface BarWithCoordinates {
    index: TimePointIndex;
    x: Coordinate;
    data: BarData | LineData;
    // For candlestick/bar
    openY?: Coordinate;
    highY?: Coordinate;
    lowY?: Coordinate;
    closeY?: Coordinate;
    /** Derived bars with a real open (Renko openMode 'real'): Y of that price */
    realOpenY?: Coordinate;
    // For line/area
    y?: Coordinate;
}

/**
 * Abstract series base class
 */
export abstract class Series<TData extends SeriesDataItem = SeriesDataItem> {
    protected _data: TData[] = [];
    protected _options: SeriesOptionsBase;
    protected readonly _type: SeriesType;

    protected readonly _dataChanged = new Delegate<void>();
    private _pricePrecision: number | null = null;

    constructor(type: SeriesType, options: Partial<SeriesOptionsBase> = {}) {
        this._type = type;
        this._options = {
            visible: true,
            priceScaleId: 'right',
            ...options,
        };
    }

    // --- Getters ---

    get type(): SeriesType {
        return this._type;
    }

    get data(): readonly TData[] {
        return this._data;
    }

    /**
     * What is drawn / autoscaled / fed to indicators. Raw data by default; derived series (Heikin-Ashi,
     * later Renko etc.) override it. Always in step with `data`: derived series resync lazily (memoised).
     */
    get displayData(): readonly TData[] {
        return this._data;
    }

    /** Source (raw) bar index that display bar `displayIdx` was built from. Identity by default. */
    sourceIndexOf(displayIdx: number): number {
        return displayIdx;
    }

    /**
     * Recompute derived data after the raw data changed (also when it was mutated in place, bypassing
     * setData). No-op by default. Overrides memoise on (length, first time, last bar OHLCV, settings) so
     * the call is cheap when nothing changed.
     */
    syncDerived(): void { }

    /** True when display bar i is built from exactly source bar i (all time-based types incl. Heikin-Ashi); false for Renko etc. */
    get isOneToOne(): boolean {
        return true;
    }

    /** Bumped on every recompute of derived display data (0 forever for raw-backed series); lets caches notice rebuilds. */
    get derivedVersion(): number {
        return 0;
    }

    /** Force the next syncDerived to recompute display data from raw index `fromIndex` (default: everything). */
    invalidateDerived(_fromIndex: number = 0): void { }

    get options(): Readonly<SeriesOptionsBase> {
        return this._options;
    }

    get dataChanged(): Delegate<void> {
        return this._dataChanged;
    }

    /** Veriden tahmin edilen ondalik basamak sayisi (son ~300 bar); veri yoksa null. */
    get pricePrecision(): number | null {
        return this._pricePrecision;
    }

    /** Rescan the last ~300 bars (use after mutating `data` directly, bypassing setData/updateData). */
    refreshPricePrecision(): void {
        if (this._data.length === 0) {
            this._pricePrecision = null;
            return;
        }
        let max = 0;
        for (let i = Math.max(0, this._data.length - 300); i < this._data.length; i++) {
            const p = Series._itemPrecision(this._data[i]);
            if (p > max) max = p;
        }
        this._pricePrecision = max;
    }

    private static _itemPrecision(item: SeriesDataItem): number {
        let max = 0;
        if (isBarData(item)) {
            max = Math.max(decimalPlaces(item.open), decimalPlaces(item.high), decimalPlaces(item.low), decimalPlaces(item.close));
        } else if (isLineData(item)) {
            max = decimalPlaces(item.value);
        }
        return max;
    }

    // --- Data management ---

    setData(data: TData[]): void {
        this._data = [...data];
        this.refreshPricePrecision();
        this.invalidateDerived();
        this.syncDerived();
        this._dataChanged.fire();
    }

    updateData(data: TData): void {
        const itemPrecision = Series._itemPrecision(data);
        if (this._pricePrecision === null || itemPrecision > this._pricePrecision) {
            this._pricePrecision = itemPrecision;
        }
        // Find existing data point by time
        const index = this._data.findIndex(d => d.time === data.time);
        if (index >= 0) {
            this._data[index] = data;
            // anything but a last-bar replace changes bars the derived memo cannot see
            if (index !== this._data.length - 1) this.invalidateDerived(index);
        } else {
            // Insert in sorted order
            const insertIndex = this._data.findIndex(d => d.time > data.time);
            if (insertIndex >= 0) {
                this._data.splice(insertIndex, 0, data);
                this.invalidateDerived(insertIndex);
            } else {
                this._data.push(data);
            }
        }
        this.syncDerived();
        this._dataChanged.fire();
    }

    // --- Price range ---

    /**
     * Get min/max price for visible range
     */
    getPriceRange(from: number, to: number): { min: number; max: number } | null {
        const data = this.displayData;
        if (data.length === 0) return null;

        let min = Infinity;
        let max = -Infinity;

        const startIndex = Math.max(0, Math.floor(from));
        const endIndex = Math.min(data.length - 1, Math.ceil(to));

        for (let i = startIndex; i <= endIndex; i++) {
            const item = data[i];
            if (isBarData(item)) {
                min = Math.min(min, item.low);
                max = Math.max(max, item.high);
            } else if (isLineData(item)) {
                min = Math.min(min, item.value);
                max = Math.max(max, item.value);
            }
        }

        return min === Infinity ? null : { min, max };
    }

    /** Price range of the close (bar data) / value (line data) only; used by line-like chart types. */
    protected closeOnlyPriceRange(from: number, to: number): { min: number; max: number } | null {
        const data = this.displayData;
        if (data.length === 0) return null;
        let min = Infinity;
        let max = -Infinity;
        const start = Math.max(0, Math.floor(from));
        const end = Math.min(data.length - 1, Math.ceil(to));
        for (let i = start; i <= end; i++) {
            const item = data[i];
            const v = isBarData(item) ? item.close : isLineData(item) ? item.value : NaN;
            if (v < min) min = v;
            if (v > max) max = v;
        }
        return min === Infinity ? null : { min, max };
    }

    // --- Coordinate calculation ---

    /**
     * Calculate coordinates for visible bars
     */
    calculateCoordinates(
        timeScale: TimeScale,
        priceScale: PriceScale,
        from: number,
        to: number
    ): BarWithCoordinates[] {
        const result: BarWithCoordinates[] = [];
        const data = this.displayData;

        const startIndex = Math.max(0, Math.floor(from));
        const endIndex = Math.min(data.length - 1, Math.ceil(to));

        for (let i = startIndex; i <= endIndex; i++) {
            const item = data[i];
            const x = timeScale.indexToCoordinate(i as TimePointIndex);

            if (isBarData(item)) {
                result.push({
                    index: i as TimePointIndex,
                    x,
                    data: item,
                    openY: priceScale.priceToCoordinate(item.open),
                    highY: priceScale.priceToCoordinate(item.high),
                    lowY: priceScale.priceToCoordinate(item.low),
                    closeY: priceScale.priceToCoordinate(item.close),
                    ...(typeof (item as unknown as { realOpen?: unknown }).realOpen === 'number'
                        ? { realOpenY: priceScale.priceToCoordinate((item as unknown as { realOpen: number }).realOpen) } : {}),
                });
            } else if (isLineData(item)) {
                result.push({
                    index: i as TimePointIndex,
                    x,
                    data: item,
                    y: priceScale.priceToCoordinate(item.value),
                });
            }
        }

        return result;
    }

    // --- Abstract methods ---

    abstract applyOptions(options: Partial<SeriesOptionsBase>): void;

    // --- Cleanup ---

    destroy(): void {
        this._dataChanged.destroy();
        this._data = [];
    }
}

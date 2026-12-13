/**
 * Indicator Manager
 * 
 * Central manager for all indicators in the chart.
 * Handles adding/removing indicators, updating data, and managing panes.
 */

import { Indicator, OverlayIndicator, PanelIndicator, IndicatorType } from './indicator';
import { BarData } from '../model/data';
import { RSIIndicator } from './rsi-indicator';
import { EMAIndicator } from './ema-indicator';
import { SMAIndicator } from './sma-indicator';
import { BBIndicator } from './bb-indicator';
import { MACDIndicator } from './macd-indicator';
import { StochIndicator } from './stoch-indicator';
import { ParabolicSARIndicator } from './parabolic-sar-indicator';
import { SuperTrendIndicator } from './supertrend-indicator';
import { AlphaTrendIndicator } from './alpha-trend-indicator';
import { IchimokuIndicator } from './ichimoku-indicator';
import { FixedRangeVolumeProfileIndicator } from './fixed-range-volume-profile-indicator';
import { ZigZagTrendlineIndicator } from './zigzag-trendline-indicator';
import { VolumeIndicator } from './volume-indicator';
import { HMAIndicator } from './hma-indicator';
import { StochRSIIndicator } from './stoch-rsi-indicator';
import { HalfTrendIndicator } from './halftrend-indicator';
import { TdojiOscillatorIndicator } from './tdoji-oscillator-indicator';
import { ThunderbirdxIndicator } from './thunderbirdx-indicator';
import { TdojiSRIndicator } from './tdoji-sr-indicator';
import { TdojiMomIndicator } from './tdoji-mom-indicator';
import { ZigZagIndicator } from './zigzag-indicator';
import { ABCDPatternIndicator } from './abcd-pattern-indicator';
import { HarmonicPatternIndicator } from './harmonic-pattern-indicator';
import { ChartPatternsIndicator } from './chart-patterns-indicator';
import { TrendlineBreakoutIndicator } from './trendline-breakout-indicator';
import { DeMarkPivotIndicator } from './demark-pivot-indicator';
import { SMCIndicator } from './smc-indicator';
import { BobbinIndicator } from './bobbin-indicator';
import { FVGIndicator } from './fvg-indicator';
import { FvgInversionIndicator } from './fvg-inversion-indicator';
import { EqHLIndicatorV2 } from './eqhl-v2-indicator';
import { NewsIndicator } from './news-indicator';
import { LiqHeatmapIndicator } from './liq-heatmap-indicator';
import { LiquidationsIndicator } from './liquidations-indicator';
import { FundingRateIndicator } from './funding-rate-indicator';
import { OpenInterestIndicator } from './open-interest-indicator';
import { LongShortRatioIndicator } from './long-short-ratio-indicator';
import { JudasSwingIndicator } from './judas-swing-indicator';
import { SessionsIndicator } from './sessions-indicator';
import { PrevLevelsIndicator } from './prev-levels-indicator';
import { AdrLevelsIndicator } from './adr-levels-indicator';
import { PivotPointsIndicator } from './pivot-points-indicator';
import { AutoFibIndicator } from './auto-fib-indicator';
import { CandlestickPatternsIndicator } from './candlestick-patterns-indicator';
import { DivergenceIndicator } from './divergence-indicator';
import { SessionVolumeProfileIndicator } from './session-volume-profile-indicator';
import { VisibleRangeVolumeProfileIndicator } from './visible-range-volume-profile-indicator';
import { MostIndicator } from './most-indicator';
import { BiasEntryZonesIndicator } from './bias-entry-zones-indicator';
import { EvoScriptOverlayIndicator, EvoScriptPanelIndicator, isEvoScriptIndicator } from './evo-script-indicator';
import { SMTDivergenceIndicator } from './smt-divergence-indicator';
import { SpecialForcesIndicator } from './special-forces-indicator';
import { TYPE_ID_TO_CATALOG_ID, isIndicatorAllowed, getIndicatorAccess } from '../gui/indicator_search/indicator_access';





/**
 * Indicator manager events
 */
export interface IndicatorManagerEvents {
    indicatorAdded: (indicator: Indicator) => void;
    indicatorRemoved: (indicator: Indicator) => void;
    paneAdded: (indicator: PanelIndicator) => void;
    paneRemoved: (indicator: PanelIndicator) => void;
}

/**
 * Serialized indicator data for persistence
 */
export interface SerializedIndicator {
    id: string;
    type: IndicatorType; // 'overlay' or 'panel'
    typeId: string;      // Specific type: 'RSI', 'EMA', etc.
    name: string;
    options: Record<string, any>;
    isOverlay: boolean;
}

/**
 * Indicator Manager
 */
export class IndicatorManager {
    private _overlayIndicators: OverlayIndicator[] = [];
    private _panelIndicators: PanelIndicator[] = [];
    private _sourceData: BarData[] = [];
    private _theme: 'dark' | 'light' = 'dark';

    // Event callbacks
    private _onIndicatorAdded: ((indicator: Indicator) => void) | null = null;
    private _onIndicatorRemoved: ((indicator: Indicator) => void) | null = null;
    private _onPaneAdded: ((indicator: PanelIndicator) => void) | null = null;
    private _onPaneRemoved: ((indicator: PanelIndicator) => void) | null = null;

    constructor() { }

    // --- Getters ---

    get overlayIndicators(): readonly OverlayIndicator[] {
        return this._overlayIndicators;
    }

    get panelIndicators(): readonly PanelIndicator[] {
        return this._panelIndicators;
    }

    get allIndicators(): readonly Indicator[] {
        return [...this._overlayIndicators, ...this._panelIndicators];
    }

    // --- Event setters ---
    // Setters ADD a listener (the chart widget and the state manager both listen); assigning must never drop
    // the previous one, or Evo overlay indicators recreated after their first run lose their redraw wiring.

    private _chain<T>(prev: ((x: T) => void) | null, next: (x: T) => void): (x: T) => void {
        // one listener throwing must not skip the other (autosave / pane bookkeeping)
        return prev ? (x: T) => {
            try { prev(x); } catch (e) { console.error(e); }
            try { next(x); } catch (e) { console.error(e); }
        } : next;
    }

    set onIndicatorAdded(callback: (indicator: Indicator) => void) {
        this._onIndicatorAdded = this._chain(this._onIndicatorAdded, callback);
    }

    set onIndicatorRemoved(callback: (indicator: Indicator) => void) {
        this._onIndicatorRemoved = this._chain(this._onIndicatorRemoved, callback);
    }

    set onPaneAdded(callback: (indicator: PanelIndicator) => void) {
        this._onPaneAdded = this._chain(this._onPaneAdded, callback);
    }

    set onPaneRemoved(callback: (indicator: PanelIndicator) => void) {
        this._onPaneRemoved = this._chain(this._onPaneRemoved, callback);
    }

    // --- Theme ---

    /**
     * Push the chart theme to every indicator. Indicators that paint their own text
     * need it to pick a readable plate colour; without it a label plate hardcoded
     * for a dark chart turns into a black slab on a light one.
     */
    setTheme(theme: 'dark' | 'light'): void {
        this._theme = theme;
        for (const indicator of this.allIndicators) {
            indicator.setTheme(theme);
        }
    }

    get theme(): 'dark' | 'light' {
        return this._theme;
    }

    // --- Plan access ---

    /** False when the host's plan access (setIndicatorAccess) locks this indicator type. */
    isAllowed(indicator: Indicator): boolean {
        const catalogId = TYPE_ID_TO_CATALOG_ID[this.typeIdOf(indicator)];
        return !catalogId || isIndicatorAllowed(getIndicatorAccess(), catalogId);
    }

    /** Remove every active indicator the current access no longer allows. */
    removeDisallowed(): void {
        for (const ind of [...this.allIndicators]) {
            if (!this.isAllowed(ind)) this.removeIndicator(ind.id);
        }
    }

    // --- Indicator management ---

    /**
     * Add an overlay indicator (drawn on main chart)
     */
    addOverlayIndicator(indicator: OverlayIndicator): void {
        if (!this.isAllowed(indicator)) return;
        this._wireEvoKind(indicator);
        this._overlayIndicators.push(indicator);
        // Indicators added after a theme switch must not start on the default
        indicator.setTheme(this._theme);

        // Calculate with current data
        if (this._sourceData.length > 0) {
            indicator.setData(this._sourceData);
        }

        this._onIndicatorAdded?.(indicator);
    }

    /**
     * Add a panel indicator (drawn in separate pane)
     */
    addPanelIndicator(indicator: PanelIndicator): void {
        if (!this.isAllowed(indicator)) return;
        this._wireEvoKind(indicator);
        this._panelIndicators.push(indicator);
        indicator.setTheme(this._theme);

        // Calculate with current data
        if (this._sourceData.length > 0) {
            indicator.setData(this._sourceData);
        }

        this._onIndicatorAdded?.(indicator);
        this._onPaneAdded?.(indicator);
    }

    /**
     * Evo Script: the script's meta.overlay is only known after its first run. When it differs from
     * the flavour the indicator was created as, move it to the other collection (same id, same core).
     */
    private _wireEvoKind(indicator: Indicator): void {
        if (!isEvoScriptIndicator(indicator)) return;
        indicator.core.onKindMismatch = (overlay: boolean) => {
            const current = this.getIndicator(indicator.id);
            if (current !== indicator) return;
            const core = indicator.core;
            const opts = { ...indicator.options, overlay } as any;
            core.keepOnDestroy = true;
            this.removeIndicator(indicator.id);
            core.keepOnDestroy = false;
            const next = overlay ? new EvoScriptOverlayIndicator(opts, core) : new EvoScriptPanelIndicator(opts, core);
            if (overlay) this.addOverlayIndicator(next as any);
            else this.addPanelIndicator(next as any);
        };
    }

    /**
     * Move a panel indicator (its pane) one step up / down among the sub-panes.
     * @returns false when it is not a panel indicator or already at the end
     */
    movePanelIndicator(id: string, dir: 'up' | 'down'): boolean {
        const i = this._panelIndicators.findIndex(x => x.id === id);
        const j = dir === 'up' ? i - 1 : i + 1;
        if (i < 0 || j < 0 || j >= this._panelIndicators.length) return false;
        const list = this._panelIndicators;
        [list[i], list[j]] = [list[j], list[i]];
        return true;
    }

    /**
     * Remove an indicator by ID
     */
    removeIndicator(id: string): void {
        // Check overlay indicators
        const overlayIndex = this._overlayIndicators.findIndex(i => i.id === id);
        if (overlayIndex >= 0) {
            const indicator = this._overlayIndicators[overlayIndex];
            this._overlayIndicators.splice(overlayIndex, 1);
            indicator.destroy();
            this._onIndicatorRemoved?.(indicator);
            return;
        }

        // Check panel indicators
        const panelIndex = this._panelIndicators.findIndex(i => i.id === id);
        if (panelIndex >= 0) {
            const indicator = this._panelIndicators[panelIndex];
            this._panelIndicators.splice(panelIndex, 1);
            indicator.destroy();
            this._onIndicatorRemoved?.(indicator);
            this._onPaneRemoved?.(indicator);
        }
    }

    /**
     * Change the draw order of an overlay indicator ("Visual order" menu).
     * Overlays are painted in array order, so the last one is on top.
     * @returns false when the indicator is not an overlay or already in place
     */
    moveOverlayIndicator(id: string, where: 'front' | 'back'): boolean {
        const from = this._overlayIndicators.findIndex(i => i.id === id);
        if (from < 0) return false;
        const to = where === 'front' ? this._overlayIndicators.length - 1 : 0;
        if (from === to) return false;
        const [ind] = this._overlayIndicators.splice(from, 1);
        this._overlayIndicators.splice(to, 0, ind);
        return true;
    }

    /**
     * Create a copy of an indicator with the same settings (legend "Clone")
     */
    duplicateIndicator(id: string): Indicator | null {
        const source = this.serialize().find(x => x.id === id);
        if (!source || source.typeId === 'Unknown') return null;
        const copyId = `${source.typeId}_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
        this._createIndicatorFromSerialized({
            ...source,
            id: copyId,
            options: { ...source.options, id: copyId },
        });
        return this.getIndicator(copyId);
    }

    /**
     * Get indicator by ID
     */
    getIndicator(id: string): Indicator | null {
        const overlay = this._overlayIndicators.find(i => i.id === id);
        if (overlay) return overlay;

        const panel = this._panelIndicators.find(i => i.id === id);
        if (panel) return panel;

        return null;
    }

    /**
     * Check if indicator exists
     */
    hasIndicator(id: string): boolean {
        return this.getIndicator(id) !== null;
    }

    // --- Data management ---

    /**
     * Update source data for all indicators
     */
    setData(data: BarData[]): void {
        this._sourceData = data;

        // Recalculate all indicators
        for (const indicator of this._overlayIndicators) {
            indicator.setData(data);
        }

        for (const indicator of this._panelIndicators) {
            indicator.setData(data);
        }
    }

    /**
     * Get source data
     */
    get sourceData(): readonly BarData[] {
        return this._sourceData;
    }

    /**
     * Recalculate a specific indicator with current data
     */
    recalculateIndicator(id: string): void {
        const indicator = this.getIndicator(id);
        if (indicator && this._sourceData.length > 0) {
            indicator.setData(this._sourceData);
        }
    }

    // =========================================================================
    // Serialization - Persistence
    // =========================================================================

    /**
     * Persistence / defaults id of an indicator ('RSI', 'EMA', 'BollingerBands', ...);
     * 'Unknown' for classes without a registered id.
     */
    typeIdOf(indicator: Indicator): string {
        let typeId = 'Unknown';
        if (indicator instanceof RSIIndicator) typeId = 'RSI';
        else if (indicator instanceof EMAIndicator) typeId = 'EMA';
        else if (indicator instanceof SMAIndicator) typeId = 'SMA';
        else if (indicator instanceof BBIndicator) typeId = 'BollingerBands';
        else if (indicator instanceof MACDIndicator) typeId = 'MACD';
        else if (indicator instanceof StochIndicator) typeId = 'Stochastic';
        else if (indicator instanceof ParabolicSARIndicator) typeId = 'SAR';
        else if (indicator instanceof SuperTrendIndicator) typeId = 'SuperTrend';
        else if (indicator instanceof AlphaTrendIndicator) typeId = 'AlphaTrend';
        else if (indicator instanceof IchimokuIndicator) typeId = 'Ichimoku';
        else if (indicator instanceof FixedRangeVolumeProfileIndicator) typeId = 'FixedRangeVolumeProfile';
        else if (indicator instanceof ZigZagTrendlineIndicator) typeId = 'ZigZagTrendline';
        else if (indicator instanceof VolumeIndicator) typeId = 'Volume';
        else if (indicator instanceof HMAIndicator) typeId = 'HMA';
        else if (indicator instanceof StochRSIIndicator) typeId = 'StochasticRSI';
        else if (indicator instanceof HalfTrendIndicator) typeId = 'HalfTrend';
        else if (indicator instanceof TdojiOscillatorIndicator) typeId = 'TdojiOscillator';
        else if (indicator instanceof ThunderbirdxIndicator) typeId = 'Thunderbirdx';
        else if (indicator instanceof TdojiSRIndicator) typeId = 'TdojiSR';
        else if (indicator instanceof TdojiMomIndicator) typeId = 'TdojiMom';
        else if (indicator instanceof ZigZagIndicator) typeId = 'ZigZag';
        else if (indicator instanceof ABCDPatternIndicator) typeId = 'ABCDPattern';
        else if (indicator instanceof HarmonicPatternIndicator) typeId = 'HarmonicPattern';
        else if (indicator instanceof ChartPatternsIndicator) typeId = 'ChartPatterns';
        else if (indicator instanceof TrendlineBreakoutIndicator) typeId = 'TrendlineBreakout';
        else if (indicator instanceof DeMarkPivotIndicator) typeId = 'DeMarkPivot';
        else if (indicator instanceof SMCIndicator) typeId = 'SMC';
        else if (indicator instanceof BobbinIndicator) typeId = 'Bobbin';
        else if (indicator instanceof FVGIndicator) typeId = 'FVG';
        else if (indicator instanceof FvgInversionIndicator) typeId = 'FvgInversion';
        else if (indicator instanceof EqHLIndicatorV2) typeId = 'EqHLV2';
        else if (indicator instanceof NewsIndicator) typeId = 'News';
        else if (indicator instanceof LiqHeatmapIndicator) typeId = 'LiqHeatmap';
        else if (indicator instanceof LiquidationsIndicator) typeId = 'Liquidations';
        else if (indicator instanceof FundingRateIndicator) typeId = 'FundingRate';
        else if (indicator instanceof OpenInterestIndicator) typeId = 'OpenInterest';
        else if (indicator instanceof LongShortRatioIndicator) typeId = 'LongShortRatio';
        else if (indicator instanceof JudasSwingIndicator) typeId = 'JudasSwing';
        else if (indicator instanceof SessionsIndicator) typeId = 'Sessions';
        else if (indicator instanceof PrevLevelsIndicator) typeId = 'PrevLevels';
        else if (indicator instanceof AdrLevelsIndicator) typeId = 'AdrLevels';
        else if (indicator instanceof PivotPointsIndicator) typeId = 'PivotPoints';
        else if (indicator instanceof AutoFibIndicator) typeId = 'AutoFib';
        else if (indicator instanceof CandlestickPatternsIndicator) typeId = 'CandlestickPatterns';
        else if (indicator instanceof DivergenceIndicator) typeId = 'Divergence';
        else if (indicator instanceof SessionVolumeProfileIndicator) typeId = 'SessionVolumeProfile';
        else if (indicator instanceof VisibleRangeVolumeProfileIndicator) typeId = 'VisibleRangeVolumeProfile';
        else if (indicator instanceof MostIndicator) typeId = 'Most';
        else if (indicator instanceof BiasEntryZonesIndicator) typeId = 'BiasEntryZones';
        else if (indicator instanceof SMTDivergenceIndicator) typeId = 'SMTDivergence';
        else if (indicator instanceof SpecialForcesIndicator) typeId = 'SpecialForces';
        else if (isEvoScriptIndicator(indicator)) typeId = 'EvoScript';
        return typeId;
    }

    /**
     * Serialize all indicators to JSON
     */
    serialize(): SerializedIndicator[] {
        const serialized: SerializedIndicator[] = [];

        for (const indicator of this.allIndicators) {
            const typeId = this.typeIdOf(indicator);

            serialized.push({
                id: indicator.id,
                type: indicator.type,
                typeId: typeId,
                name: indicator.name,
                options: { ...indicator.options },
                isOverlay: indicator.type === 'overlay' // or simple check
            });
        }

        return serialized;
    }

    /**
     * Deserialize indicators from JSON
     */
    deserialize(data: SerializedIndicator[]): void {
        // Clear existing indicators
        this.clear();

        for (const item of data) {
            this._createIndicatorFromSerialized(item);
        }
    }

    /**
     * Create indicator from serialized data
     */
    private _createIndicatorFromSerialized(item: SerializedIndicator): void {
        let indicator: Indicator | null = null;

        // Use typeId to instantiate correct class
        // Fallback to type logic if typeId is missing (backward compatibility if needed)
        const typeId = item.typeId;

        switch (typeId) {
            case 'RSI':
                indicator = new RSIIndicator(item.options as any);
                break;
            case 'EMA':
                indicator = new EMAIndicator(item.options as any);
                break;
            case 'SMA':
                indicator = new SMAIndicator(item.options as any);
                break;
            case 'BollingerBands':
                indicator = new BBIndicator(item.options as any);
                break;
            case 'MACD':
                indicator = new MACDIndicator(item.options as any);
                break;
            case 'Stochastic':
                indicator = new StochIndicator(item.options as any);
                break;
            case 'SAR':
                indicator = new ParabolicSARIndicator(item.options as any);
                break;
            case 'SuperTrend':
                indicator = new SuperTrendIndicator(item.options as any);
                break;
            case 'AlphaTrend':
                indicator = new AlphaTrendIndicator(item.options as any);
                break;
            case 'Ichimoku':
                indicator = new IchimokuIndicator(item.options as any);
                break;
            case 'FixedRangeVolumeProfile':
                indicator = new FixedRangeVolumeProfileIndicator(item.options as any);
                break;
            case 'ZigZagTrendline':
                indicator = new ZigZagTrendlineIndicator(item.options as any);
                break;
            case 'Volume':
                indicator = new VolumeIndicator(item.options as any);
                break;
            case 'HMA':
                indicator = new HMAIndicator(item.options as any);
                break;
            case 'StochasticRSI':
                indicator = new StochRSIIndicator(item.options as any);
                break;
            case 'HalfTrend':
                indicator = new HalfTrendIndicator(item.options as any);
                break;
            case 'TdojiOscillator':
                indicator = new TdojiOscillatorIndicator(item.options as any);
                break;
            case 'Thunderbirdx':
                indicator = new ThunderbirdxIndicator(item.options as any);
                break;
            case 'TdojiSR':
                indicator = new TdojiSRIndicator(item.options as any);
                break;
            case 'TdojiMom':
                indicator = new TdojiMomIndicator(item.options as any);
                break;
            case 'ZigZag':
                indicator = new ZigZagIndicator(item.options as any);
                break;
            case 'ABCDPattern':
                indicator = new ABCDPatternIndicator(item.options as any);
                break;
            case 'HarmonicPattern':
                indicator = new HarmonicPatternIndicator(item.options as any);
                break;
            case 'ChartPatterns':
                indicator = new ChartPatternsIndicator(item.options as any);
                break;
            case 'TrendlineBreakout':
                indicator = new TrendlineBreakoutIndicator(item.options as any);
                break;
            case 'DeMarkPivot':
                indicator = new DeMarkPivotIndicator(item.options as any);
                break;
            case 'SMC':
                indicator = new SMCIndicator(item.options as any);
                break;
            case 'Bobbin':
                indicator = new BobbinIndicator(item.options as any);
                break;
            case 'FVG':
                indicator = new FVGIndicator(item.options as any);
                break;
            case 'FvgInversion':
                indicator = new FvgInversionIndicator(item.options as any);
                break;
            case 'EqHLV2':
                indicator = new EqHLIndicatorV2(item.options as any);
                break;
            case 'News':
                indicator = new NewsIndicator(item.options as any);
                break;
            case 'LiqHeatmap':
                indicator = new LiqHeatmapIndicator(item.options as any);
                break;
            case 'Liquidations':
                indicator = new LiquidationsIndicator(item.options as any);
                break;
            case 'FundingRate':
                indicator = new FundingRateIndicator(item.options as any);
                break;
            case 'OpenInterest':
                indicator = new OpenInterestIndicator(item.options as any);
                break;
            case 'LongShortRatio':
                indicator = new LongShortRatioIndicator(item.options as any);
                break;
            case 'JudasSwing':
                indicator = new JudasSwingIndicator(item.options as any);
                break;
            case 'Sessions':
                indicator = new SessionsIndicator(item.options as any);
                break;
            case 'PrevLevels':
                indicator = new PrevLevelsIndicator(item.options as any);
                break;
            case 'AdrLevels':
                indicator = new AdrLevelsIndicator(item.options as any);
                break;
            case 'PivotPoints':
                indicator = new PivotPointsIndicator(item.options as any);
                break;
            case 'AutoFib':
                indicator = new AutoFibIndicator(item.options as any);
                break;
            case 'CandlestickPatterns':
                indicator = new CandlestickPatternsIndicator(item.options as any);
                break;
            case 'Divergence':
                indicator = new DivergenceIndicator(item.options as any);
                break;
            case 'SessionVolumeProfile':
                indicator = new SessionVolumeProfileIndicator(item.options as any);
                break;
            case 'VisibleRangeVolumeProfile':
                indicator = new VisibleRangeVolumeProfileIndicator(item.options as any);
                break;
            case 'Most':
                indicator = new MostIndicator(item.options as any);
                break;
            case 'BiasEntryZones':
                indicator = new BiasEntryZonesIndicator(item.options as any);
                break;
            case 'SMTDivergence':
                indicator = new SMTDivergenceIndicator(item.options as any);
                break;
            case 'SpotCompare':
                // Eski "Spot Karsilastirma" indikatoru: artik toolbar'daki fiyat ekseni
                // dugmesi. Kayitli duzenlerde sessizce atlanir.
                return;
            case 'SpecialForces':
                indicator = new SpecialForcesIndicator(item.options as any);
                break;
            case 'EvoScript':
                indicator = item.type === 'overlay' || (item.options as any).overlay === true
                    ? new EvoScriptOverlayIndicator(item.options as any)
                    : new EvoScriptPanelIndicator(item.options as any);
                break;




            default:
                console.warn(`Unknown indicator typeId: ${typeId}`);
                return;
        }

        if (!indicator) return;

        // Restore ID
        Object.defineProperty(indicator, 'id', { value: item.id, writable: false });

        // Add to appropriate collection based on indicator's inherent type
        if (indicator.type === 'overlay') {
            if (indicator instanceof OverlayIndicator) {
                this.addOverlayIndicator(indicator);
            }
        } else {
            if (indicator instanceof PanelIndicator) {
                this.addPanelIndicator(indicator);
            }
        }
    }

    // --- Cleanup ---

    /**
     * Remove all indicators
     */
    clear(): void {
        // Remove overlay indicators
        for (const indicator of this._overlayIndicators) {
            indicator.destroy();
            this._onIndicatorRemoved?.(indicator);
        }
        this._overlayIndicators = [];

        // Remove panel indicators
        for (const indicator of this._panelIndicators) {
            indicator.destroy();
            this._onIndicatorRemoved?.(indicator);
            this._onPaneRemoved?.(indicator);
        }
        this._panelIndicators = [];
    }

    /**
     * Destroy manager
     */
    destroy(): void {
        this.clear();
        this._sourceData = [];
        this._onIndicatorAdded = null;
        this._onIndicatorRemoved = null;
        this._onPaneAdded = null;
        this._onPaneRemoved = null;
    }
}

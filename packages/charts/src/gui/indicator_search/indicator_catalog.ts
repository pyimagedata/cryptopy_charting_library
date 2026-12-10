/**
 * Indicator catalogue + pure (DOM-free) search / grouping / favourites / recents logic
 * used by the indicator dialog. Kept free of DOM so it can be smoke-tested in node.
 */

import { t } from '../../helpers/translations';
import { AUTO_FIB_DESCRIPTION } from '../../indicators/auto-fib-indicator';
import { CANDLESTICK_PATTERNS_DESCRIPTION } from '../../indicators/candlestick-patterns-indicator';

export interface IndicatorItem {
    id: string;
    name: string;
    shortName: string;
    description: string;
    category: 'standard' | 'custom' | 'pattern';
    type: 'overlay' | 'panel';
    /** name / description are translation keys (shown and searched through t()); other items stay as written. */
    i18n?: boolean;
}

type BaseIndicator = IndicatorItem;

export type IndicatorSection = 'technical' | 'volume' | 'pattern' | 'custom';

/** Sidebar entries. 'favorites' / 'recent' are virtual; 'backend' filters by `remote`. */
export type IndicatorCategoryId = 'favorites' | 'recent' | 'technical' | 'volume' | 'pattern' | 'backend';

export interface CatalogItem extends IndicatorItem {
    /** Primary (non-overlapping) section, used for headers in search results. */
    section: IndicatorSection;
    /** Computed on the backend (RemoteCompute / host provider). */
    remote: boolean;
}

const BASE_INDICATORS: BaseIndicator[] = [
    {
        id: 'ema',
        name: 'Exponential Moving Average',
        shortName: 'EMA',
        description: 'Trend-following indicator that gives more weight to recent prices',
        category: 'standard',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'rsi',
        name: 'Relative Strength Index',
        shortName: 'RSI',
        description: 'Momentum oscillator measuring speed and change of price movements',
        category: 'standard',
        type: 'panel',
        i18n: true
    },
    {
        id: 'sma',
        name: 'Simple Moving Average',
        shortName: 'SMA',
        description: 'Average price over a specified period',
        category: 'standard',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'bb',
        name: 'Bollinger Bands',
        shortName: 'BB',
        description: 'Volatility bands placed above and below a moving average',
        category: 'standard',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'macd',
        name: 'MACD',
        shortName: 'MACD',
        description: 'Trend-following momentum indicator showing relationship between two EMAs',
        category: 'standard',
        type: 'panel',
        i18n: true
    },
    {
        id: 'stoch',
        name: 'Stochastic',
        shortName: 'STOCH',
        description: 'Momentum indicator comparing closing price to price range',
        category: 'standard',
        type: 'panel',
        i18n: true
    },
    {
        id: 'sar',
        name: 'Parabolic SAR',
        shortName: 'SAR',
        description: 'Stop and Reverse indicator that identifies potential trend reversals',
        category: 'standard',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'halftrend',
        name: 'HalfTrend',
        shortName: 'HT',
        description: 'Trend reversal overlay with ATR channels and buy/sell signals',
        category: 'standard',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'supertrend',
        name: 'Supertrend',
        shortName: 'ST',
        description: 'ATR-based trend-following overlay',
        category: 'standard',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'most',
        name: 'MOST - Moving Stop Loss',
        shortName: 'MOST',
        description: 'Moving average with a percent- or ATR-based trailing stop. Marks BUY / SELL where the average crosses the stop, with trend fill and a summary HUD.',
        category: 'standard',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'bias-entry-zones',
        name: 'Bias Entry Zones',
        shortName: 'BEZ',
        description: 'Limit entry zone for the first pullback after the trend bias flips. Zone box with mid and invalidation lines, B / S labels, win / loss marks, Max + labels, trend cloud, bias-coloured candles and an info panel.',
        category: 'custom',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'alphatrend',
        name: 'AlphaTrend',
        shortName: 'AT',
        description: 'Trend overlay based on ATR and RSI/MFI',
        category: 'standard',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'ichimoku',
        name: 'Ichimoku Cloud',
        shortName: 'ICHI',
        description: 'Conversion, base, lagging spans and kumo cloud overlay',
        category: 'standard',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'fixed-range-volume-profile',
        name: 'Fixed Range Volume Profile',
        shortName: 'FRVP',
        description: 'Shows the volume distribution by price level for the selected fixed range of bars',
        category: 'standard',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'volume',
        name: 'Volume',
        shortName: 'Vol',
        description: 'Measures the number of shares or contracts traded in a security or market during a given period',
        category: 'standard',
        type: 'panel',
        i18n: true
    },
    {
        id: 'hma',
        name: 'Hull Moving Average',
        shortName: 'HMA',
        description: 'Modified moving average with reduced lag and increased smoothness',
        category: 'standard',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'stochrsi',
        name: 'Stochastic RSI',
        shortName: 'StochRSI',
        description: 'Combines Stochastic oscillator with RSI to identify overbought/oversold levels of the RSI',
        category: 'standard',
        type: 'panel',
        i18n: true
    },
    {
        id: 'tdoji',
        name: 'Tdoji Oscillator',
        shortName: 'TDOJI',
        description: 'Linear regression slope oscillator with EMA smoothing, SMA signal, and zero-line context',
        category: 'custom',
        type: 'panel',
        i18n: true
    },
    {
        id: 'thunderbirdx',
        name: 'Thunderbirdx',
        shortName: 'TBX',
        description: 'Sinc momentum, MA and convergence-divergence histogram oscillator',
        category: 'custom',
        type: 'panel',
        i18n: true
    },
    {
        id: 'tdoji-sr',
        name: 'TDOJI-SR',
        shortName: 'SR',
        description: 'Support and resistance ladder based on the previous close, with labels and level notes',
        category: 'custom',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'demark-pivot',
        name: 'GainMetrics',
        shortName: 'GM',
        description: 'Daily, weekly or monthly DeMark support/resistance pivots, with EMA and OBV lines',
        category: 'custom',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'tdoji-mom',
        name: 'TDOJI MOM',
        shortName: 'MOM',
        description: 'Shows the close difference based on EMA(60) as a column histogram',
        category: 'custom',
        type: 'panel',
        i18n: true
    },
    {
        id: 'zigzag',
        name: 'ZigZag',
        shortName: 'ZZ',
        description: 'Pattern indicator that connects pivot highs and lows using a deviation filter',
        category: 'pattern',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'abcd-pattern',
        name: 'ABCD Pattern',
        shortName: 'ABCD',
        description: 'Detects bullish or bearish ABCD harmonic patterns from ZigZag pivots',
        category: 'pattern',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'harmonic-patterns',
        name: 'Harmonic Patterns',
        shortName: 'HARM',
        description: 'Detects ABCD and Gartley patterns using shared ZigZag pivots',
        category: 'pattern',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'chart-patterns',
        name: 'Chart Patterns',
        shortName: 'CHART',
        description: 'Detects classic chart patterns such as double top, double bottom, pennants and flags',
        category: 'pattern',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'zigzag-trendline',
        name: 'Trendline',
        shortName: 'TL',
        description: 'Draws automatic trendlines from ZigZag pivots',
        category: 'pattern',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'trendline-breakout',
        name: 'Trendline Breakout',
        shortName: 'TL BO',
        description: 'Detects breakouts of falling or rising ZigZag trendlines',
        category: 'pattern',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'smc',
        name: 'Smart Money Concepts',
        shortName: 'SMC',
        description: 'Shows BOS (Break of Structure) and MSB (Market Structure Break) structural breaks and minor/macro zigzag channels',
        category: 'pattern',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'special-forces',
        name: 'Special Forces',
        shortName: 'SF',
        description: 'Draws automatic support/resistance boxes from higher-timeframe Heikin Ashi pivots',
        category: 'custom',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'bobbin',
        name: 'Bobbin',
        shortName: 'Bobbin',
        description: 'Detects uniform, narrow-band "bobbin" zones in consecutive body-colour runs with a statistical scoring model',
        category: 'custom',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'fvg',
        name: 'Fair Value Gap',
        shortName: 'FVG',
        description: 'Draws 3-candle imbalance zones with ATR/displacement filters, with the London session and a 1:2 target line highlighted',
        category: 'pattern',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'fvg-inversion',
        name: 'FVG Inversion',
        shortName: 'IFVG',
        description: 'Detects Fair Value Gap zones (IFVG) broken by a body close against their own direction',
        category: 'pattern',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'eqhl-v2',
        name: 'Equal Highs/Lows V2',
        shortName: 'EQH/EQL',
        description: 'Clusters equal high/low liquidity levels using an ATR or academic gamma tolerance and marks sweeps',
        category: 'pattern',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'judas-swing',
        name: 'Judas Swing',
        shortName: 'Judas',
        description: 'ICT Judas Swing: false break outside the reference range, MSS, FVG confirmation and retest entry signal',
        category: 'pattern',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'smt-divergence',
        name: 'SMT Divergence',
        shortName: 'SMT',
        description: 'ICT SMT Divergence: shows high/low divergence against a correlated asset (e.g. gold/silver) with lines',
        category: 'pattern',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'news-overlay',
        name: 'News',
        shortName: 'News',
        description: 'Shows the news feed as markers aligned to candles in an event strip below the chart; hovering opens a news card',
        category: 'pattern',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'liq-heatmap',
        name: 'Liquidation Heatmap',
        shortName: 'Liq Map',
        description: 'CoinGlass-style liquidation heatmap: shows estimated liquidation density as coloured bands behind the candles (Binance BTCUSDT/ETHUSDT)',
        category: 'pattern',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'liquidations',
        name: 'Liquidations',
        shortName: 'Liq',
        description: 'Per-bar liquidated USD, shorts and longs separately. Binance USDⓈ-M only. Binance\'s stream reports at most one liquidation per symbol per second, so totals are a lower bound.',
        category: 'standard',
        type: 'panel',
        i18n: true
    },
    {
        id: 'funding-rate',
        name: 'Funding Rate',
        shortName: 'Funding',
        description: 'Settled funding rates of the Binance USDⓈ-M perpetual, with the predicted rate for the next settlement. Positive = longs pay shorts. When several settlements fall into one bar their sum is shown.',
        category: 'standard',
        type: 'panel',
        i18n: true
    },
    {
        id: 'open-interest',
        name: 'Open Interest',
        shortName: 'OI',
        description: 'Open interest of the Binance USDⓈ-M perpetual in USD. Intraday detail is available for about the last 30 days; longer history exists only for symbols and periods collected by the platform.',
        category: 'standard',
        type: 'panel',
        i18n: true
    },
    {
        id: 'long-short-ratio',
        name: 'Long/Short Ratio',
        shortName: 'L/S',
        description: 'Binance long/short ratios: all accounts, top traders by accounts and by positions, and taker buy/sell volume. Context data, not a signal. Intraday detail covers about the last 30 days.',
        category: 'standard',
        type: 'panel',
        i18n: true
    },
    {
        id: 'sessions',
        name: 'Sessions',
        shortName: 'Sessions',
        description: 'Draws a box for each trading session (Sydney, Tokyo, London, New York or ICT killzones) from its high-low range, with labels and an optional open line.',
        category: 'pattern',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'prev-levels',
        name: 'Previous Levels',
        shortName: 'Prev H/L',
        description: 'Horizontal lines at the previous day, week and month high and low (optionally close and current open), built only from completed periods.',
        category: 'pattern',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'adr-levels',
        name: 'ADR Levels',
        shortName: 'ADR',
        description: 'Average Daily Range over the last N completed days, with the day open and open ±½ADR / ±ADR levels, today\'s range and percent of ADR used.',
        category: 'pattern',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'pivot-points',
        name: 'Pivot Points',
        shortName: 'Pivot',
        description: 'Support and resistance levels from the previous completed period\'s high, low and close (Classic, Fibonacci, Camarilla, Woodie).',
        category: 'standard',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'auto-fib',
        name: 'Auto Fib',
        shortName: 'Fib',
        description: AUTO_FIB_DESCRIPTION,
        category: 'standard',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'candlestick-patterns',
        name: 'Candlestick Patterns',
        shortName: 'Candles',
        description: CANDLESTICK_PATTERNS_DESCRIPTION,
        category: 'pattern',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'divergence',
        name: 'Divergence',
        shortName: 'Div',
        description: 'Marks regular and hidden divergences between price and RSI or the MACD histogram. Confirmed R bars after the pivot; marks are not changed by new bars. Loading older history recalculates the oscillator and may change marks near the start of the loaded data. Descriptive only, not a signal.',
        category: 'standard',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'session-volume-profile',
        name: 'Session Volume Profile',
        shortName: 'SVP',
        description: 'One volume profile per UTC day, week or month, with POC and value area drawn inside each period. Computed from the loaded bars.',
        category: 'standard',
        type: 'overlay',
        i18n: true
    },
    {
        id: 'visible-range-volume-profile',
        name: 'Visible Range Volume Profile',
        shortName: 'VRVP',
        description: 'Volume profile of the bars currently on screen, anchored to the pane edge, with POC and value area. Updates as you scroll or zoom.',
        category: 'standard',
        type: 'overlay',
        i18n: true
    },
];

/** Volume related indicators (everything else with category 'standard' is "technical"). */
const VOLUME_IDS = new Set(['volume', 'fixed-range-volume-profile', 'liquidations', 'session-volume-profile', 'visible-range-volume-profile', 'funding-rate', 'open-interest', 'long-short-ratio']);

/**
 * Indicators whose values come from the backend: they use RemoteCompute / a host provider
 * (see src/indicators/*-indicator.ts and demo-ts.html RemoteIndicators.defaultProvider).
 */
const REMOTE_IDS = new Set([
    'tdoji', 'thunderbirdx', 'tdoji-sr', 'demark-pivot', 'tdoji-mom', 'zigzag',
    'abcd-pattern', 'harmonic-patterns', 'chart-patterns', 'zigzag-trendline',
    'trendline-breakout', 'smc', 'special-forces', 'bobbin', 'fvg', 'fvg-inversion',
    'eqhl-v2', 'judas-swing', 'smt-divergence', 'news-overlay', 'liq-heatmap', 'liquidations',
    'funding-rate', 'open-interest', 'long-short-ratio',
]);

function sectionOf(ind: IndicatorItem): IndicatorSection {
    if (VOLUME_IDS.has(ind.id)) return 'volume';
    if (ind.category === 'pattern') return 'pattern';
    if (ind.category === 'custom') return 'custom';
    return 'technical';
}

export const AVAILABLE_INDICATORS: CatalogItem[] = BASE_INDICATORS.map(ind => ({
    ...ind,
    section: sectionOf(ind),
    remote: REMOTE_IDS.has(ind.id),
}));

export const SECTION_ORDER: IndicatorSection[] = ['technical', 'volume', 'pattern', 'custom'];

export const SECTION_LABELS: Record<IndicatorSection, string> = {
    technical: 'Technical indicators',
    volume: 'Volume & profiles',
    pattern: 'Patterns',
    custom: 'Premium',
};

export const CATEGORY_LABELS: Record<IndicatorCategoryId, string> = {
    favorites: 'Favorites',
    recent: 'Recently used',
    technical: 'Technical indicators',
    volume: 'Volume & profiles',
    pattern: 'Patterns',
    backend: 'Premium',
};

export const CATEGORY_ORDER: IndicatorCategoryId[] = ['favorites', 'recent', 'technical', 'volume', 'pattern', 'backend'];

export const RECENT_LIMIT = 10;
export const FAVORITES_KEY = 'tv-indicator-favorites';
export const RECENTS_KEY = 'tv-indicator-recents';

/** Lower-case and strip diacritics / Turkish dotless i so "Göstergeler" matches "gostergeler". */
export function foldText(s: string): string {
    return s
        .replace(/İ/g, 'i')
        .replace(/I/g, 'i')
        .toLowerCase()
        .replace(/ı/g, 'i')
        .replace(/ş/g, 's')
        .replace(/ğ/g, 'g')
        .replace(/ü/g, 'u')
        .replace(/ö/g, 'o')
        .replace(/ç/g, 'c')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
}

/** Displayed name / description (translated only for items flagged `i18n`). */
export function indicatorLabel(ind: IndicatorItem): string {
    return ind.i18n ? t(ind.name) : ind.name;
}

export function indicatorSummary(ind: IndicatorItem): string {
    return ind.i18n ? t(ind.description) : ind.description;
}

/** Lower is better; -1 = no match. */
export function scoreIndicator(ind: IndicatorItem, query: string): number {
    const q = foldText(query.trim());
    if (!q) return 0;
    const name = foldText(indicatorLabel(ind));
    const short = foldText(ind.shortName);
    const desc = foldText(indicatorSummary(ind));
    if (short === q || name === q) return 0;
    if (name.startsWith(q) || short.startsWith(q)) return 1;
    if (name.split(/[\s\-/]+/).some(w => w.startsWith(q))) return 2;
    if (name.includes(q) || short.includes(q)) return 3;
    // every token must appear somewhere (name, short name, description)
    const tokens = q.split(/\s+/);
    if (tokens.length > 1 && tokens.every(tk => name.includes(tk) || short.includes(tk) || desc.includes(tk))) return 4;
    if (desc.includes(q)) return 5;
    return -1;
}

/** Search across ALL indicators; best score first, catalogue order breaks ties. */
export function searchIndicators(query: string, items: CatalogItem[] = AVAILABLE_INDICATORS): CatalogItem[] {
    return items
        .map((ind, idx) => ({ ind, idx, score: scoreIndicator(ind, query) }))
        .filter(r => r.score >= 0)
        .sort((a, b) => a.score - b.score || a.idx - b.idx)
        .map(r => r.ind);
}

export interface IndicatorGroup {
    section: IndicatorSection;
    items: CatalogItem[];
}

/** Group by primary section in SECTION_ORDER (empty sections dropped), preserving item order. */
export function groupBySection(items: CatalogItem[]): IndicatorGroup[] {
    return SECTION_ORDER
        .map(section => ({ section, items: items.filter(i => i.section === section) }))
        .filter(g => g.items.length > 0);
}

export interface StorageLike {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

function readIds(storage: StorageLike | null, key: string): string[] {
    if (!storage) return [];
    try {
        const raw = storage.getItem(key);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch (e) {
        return [];
    }
}

/** Favourites + recents with persistence in a localStorage-like store. */
export class IndicatorPrefs {
    private _favorites: string[];
    private _recents: string[];

    constructor(private readonly _storage: StorageLike | null, private readonly _known: CatalogItem[] = AVAILABLE_INDICATORS) {
        const ids = new Set(_known.map(i => i.id));
        this._favorites = readIds(_storage, FAVORITES_KEY).filter(id => ids.has(id));
        this._recents = readIds(_storage, RECENTS_KEY).filter(id => ids.has(id)).slice(0, RECENT_LIMIT);
    }

    isFavorite(id: string): boolean {
        return this._favorites.includes(id);
    }

    /** Returns the new favourite state. */
    toggleFavorite(id: string): boolean {
        const i = this._favorites.indexOf(id);
        if (i >= 0) this._favorites.splice(i, 1);
        else this._favorites.push(id);
        this._save(FAVORITES_KEY, this._favorites);
        return i < 0;
    }

    /** Move to front, de-duplicated, capped at RECENT_LIMIT. */
    addRecent(id: string): void {
        this._recents = [id, ...this._recents.filter(r => r !== id)].slice(0, RECENT_LIMIT);
        this._save(RECENTS_KEY, this._recents);
    }

    favorites(): CatalogItem[] {
        return this._pick(this._favorites);
    }

    recents(): CatalogItem[] {
        return this._pick(this._recents);
    }

    private _pick(ids: string[]): CatalogItem[] {
        return ids.map(id => this._known.find(k => k.id === id)).filter((x): x is CatalogItem => !!x);
    }

    private _save(key: string, ids: string[]): void {
        try {
            this._storage?.setItem(key, JSON.stringify(ids));
        } catch (e) { /* storage unavailable / full */ }
    }
}

/** Items shown for a sidebar category (no search active). */
export function itemsForCategory(cat: IndicatorCategoryId, prefs: IndicatorPrefs, items: CatalogItem[] = AVAILABLE_INDICATORS): CatalogItem[] {
    switch (cat) {
        case 'favorites': return prefs.favorites();
        case 'recent': return prefs.recents();
        case 'backend': return items.filter(i => i.remote);
        default: return items.filter(i => i.section === cat);
    }
}

import { CandlestickSeriesOptions } from '../model/candlestick-series';
import { HeikenAshiSeriesOptions } from '../series/heiken-ashi-series';
import { ThemeType } from '../helpers/themes';
import { t, onLanguageChange, getCurrentLanguage } from '../helpers/translations';
import { ChartTypeId } from '../renderers/chart-style-helpers';
import type { RenkoSettings, RenkoStyle } from '../series/derived/renko';
import type { LineBreakSettings } from '../series/derived/line-break';
import {
    normalizeRenkoSettings, normalizeLineBreakSettings, RENKO_ATR_MIN, RENKO_ATR_MAX, RENKO_PERCENT_MIN, RENKO_PERCENT_MAX,
    RENKO_REVERSAL_MIN, RENKO_REVERSAL_MAX, RENKO_OFFSET_PCT_MIN, RENKO_TREND_OFFSET_PCT_MAX, RENKO_REVERSAL_OFFSET_PCT_MAX,
    RENKO_UNI_TICKS_MIN, RENKO_UNI_TICKS_MAX, RENKO_UNI_OPEN_TICKS_MAX, LINE_BREAK_LINES_MIN, LINE_BREAK_LINES_MAX,
} from '../series/derived/derived-settings';
import { StyleOptions, STYLE_ROWS, StyleRow, toHexColor, colorAlpha, hexWithAlpha } from '../renderers/chart-style-state';
import { getAlertSettings, setAlertSetting, AlertSettingKey } from '../alerts/alert-settings';
import { CanvasChartApi, CanvasSnapshot, buildCanvasTab, restoreCanvas, snapshotCanvas } from './chart_settings/canvas-tab';

export interface CandlestickAppearanceSettings extends Pick<
    CandlestickSeriesOptions,
    'upColor' | 'downColor' | 'wickUpColor' | 'wickDownColor' | 'borderUpColor' | 'borderDownColor' | 'wickVisible' | 'borderVisible'
> {}

export interface HeikenAshiAppearanceSettings extends Pick<
    HeikenAshiSeriesOptions,
    'upColor' | 'downColor' | 'wickVisible' | 'borderVisible'
> {}

type SettingsTabId = 'symbol' | 'status-line' | 'scales' | 'canvas' | 'trading' | 'alerts' | 'events';

type CandlestickApply = (next: CandlestickAppearanceSettings) => void;
type HeikenApply = (next: HeikenAshiAppearanceSettings) => void;

interface SidebarTab {
    id: SettingsTabId;
    label: string;
    icon: string;
}

const SIDEBAR_TABS: SidebarTab[] = [
    { id: 'symbol', label: 'Symbol', icon: '◫' },
    { id: 'status-line', label: 'Status line', icon: '≣' },
    { id: 'scales', label: 'Scales and lines', icon: '↕' },
    { id: 'canvas', label: 'Canvas', icon: '✎' },
    { id: 'trading', label: 'Trading', icon: '≈' },
    { id: 'alerts', label: 'Alerts', icon: '◷' },
    { id: 'events', label: 'Events', icon: '◫' },
];

export class ChartSettingsModal {
    private readonly _overlay: HTMLDivElement;
    private readonly _panel: HTMLDivElement;
    private readonly _sidebar: HTMLDivElement;
    private readonly _content: HTMLDivElement;
    private readonly _footer: HTMLDivElement;
    private readonly _title: HTMLDivElement;
    private readonly _tabButtons = new Map<SettingsTabId, HTMLButtonElement>();
    private readonly _tabLabels = new Map<SettingsTabId, HTMLElement>();
    private readonly _templateSelect: HTMLSelectElement;
    private readonly _cancelButton: HTMLButtonElement;
    private readonly _okButton: HTMLButtonElement;
    private _theme: ThemeType = 'dark';
    private _activeTab: SettingsTabId = 'symbol';
    private _renderContent: (() => void) | null = null;
    private _unsubLang: (() => void) | null = null;
    private _keyHandler: ((e: KeyboardEvent) => void) | null = null;
    private _pendingApply: (() => void) | null = null;
    private _chart: CanvasChartApi | null = null;
    private _canvasSnapshot: CanvasSnapshot | null = null;
    /** Undo of live style changes; cleared by OK, run by hide() (Cancel / Esc / close) */
    private _styleRevert: (() => void) | null = null;

    constructor(container: HTMLElement) {
        this._overlay = document.createElement('div');
        this._overlay.style.cssText = `
            position: absolute;
            inset: 0;
            z-index: 120;
            display: none;
            align-items: center;
            justify-content: center;
            background: rgba(15, 23, 42, 0.22);
            backdrop-filter: blur(8px);
        `;

        this._panel = document.createElement('div');
        this._panel.setAttribute('role', 'dialog');
        this._panel.style.cssText = `
            width: min(900px, calc(100% - 32px));
            min-height: min(640px, calc(100% - 32px));
            display: grid;
            grid-template-columns: 236px 1fr;
            grid-template-rows: 88px 1fr 64px;
            border-radius: 16px;
            overflow: hidden;
            box-shadow: 0 22px 60px rgba(15, 23, 42, 0.22);
            border: 1px solid rgba(15, 23, 42, 0.08);
        `;

        const header = document.createElement('div');
        header.style.cssText = `
            grid-column: 1 / -1;
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 0 28px;
            border-bottom: 1px solid rgba(15, 23, 42, 0.08);
        `;

        this._title = document.createElement('div');
        this._title.textContent = t('Settings');
        this._title.style.cssText = `
            font-size: 22px;
            font-weight: 650;
            line-height: 1.1;
            letter-spacing: -0.02em;
        `;

        const closeButton = document.createElement('button');
        closeButton.type = 'button';
        closeButton.textContent = '×';
        closeButton.style.cssText = `
            width: 38px;
            height: 38px;
            border: none;
            border-radius: 10px;
            background: transparent;
            color: inherit;
            font-size: 28px;
            line-height: 1;
            cursor: pointer;
        `;
        closeButton.addEventListener('click', () => this.hide());

        header.appendChild(this._title);
        header.appendChild(closeButton);

        this._sidebar = document.createElement('div');
        this._sidebar.style.cssText = `
            border-right: 1px solid rgba(15, 23, 42, 0.08);
            padding: 10px 0;
            display: flex;
            flex-direction: column;
            gap: 2px;
        `;

        for (const tab of SIDEBAR_TABS) {
            const button = document.createElement('button');
            button.type = 'button';
            button.style.cssText = `
                display: flex;
                align-items: center;
                gap: 14px;
                height: 54px;
                padding: 0 20px;
                border: none;
                background: transparent;
                color: inherit;
                text-align: left;
                border-radius: 0;
                cursor: pointer;
            `;

            const icon = document.createElement('span');
            icon.textContent = tab.icon;
            icon.style.cssText = `
                width: 20px;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                font-size: 17px;
                opacity: 0.9;
            `;

            const label = document.createElement('span');
            label.textContent = t(tab.label);
            this._tabLabels.set(tab.id, label);
            label.style.cssText = `
                font-size: 15px;
                font-weight: 500;
                line-height: 1.2;
            `;

            button.appendChild(icon);
            button.appendChild(label);
            button.addEventListener('click', () => {
                this._activeTab = tab.id;
                this._updateSidebarState();
                this._renderContent?.();
            });

            this._sidebar.appendChild(button);
            this._tabButtons.set(tab.id, button);
        }

        this._content = document.createElement('div');
        this._content.style.cssText = `
            padding: 28px 32px;
            overflow: auto;
        `;

        this._footer = document.createElement('div');
        this._footer.style.cssText = `
            grid-column: 1 / -1;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            padding: 0 24px;
            border-top: 1px solid rgba(15, 23, 42, 0.08);
        `;

        this._templateSelect = document.createElement('select');
        this._templateSelect.style.cssText = this._selectStyle();
        this._templateSelect.appendChild(document.createElement('option')).textContent = t('Template');

        const footerActions = document.createElement('div');
        footerActions.style.cssText = `
            display: flex;
            align-items: center;
            gap: 12px;
        `;

        this._cancelButton = document.createElement('button');
        this._cancelButton.type = 'button';
        this._cancelButton.textContent = t('Cancel');
        this._cancelButton.style.cssText = this._actionButtonStyle(false);
        this._cancelButton.addEventListener('click', () => this.hide());

        this._okButton = document.createElement('button');
        this._okButton.type = 'button';
        this._okButton.textContent = t('Ok');
        this._okButton.style.cssText = this._actionButtonStyle(true);
        this._okButton.addEventListener('click', () => {
            this._pendingApply?.();
            this._canvasSnapshot = null; // keep the live canvas changes
            this._styleRevert = null; // keep the live style changes
            this.hide();
        });

        footerActions.appendChild(this._cancelButton);
        footerActions.appendChild(this._okButton);
        this._footer.appendChild(this._templateSelect);
        this._footer.appendChild(footerActions);

        this._panel.appendChild(header);
        this._panel.appendChild(this._sidebar);
        this._panel.appendChild(this._content);
        this._panel.appendChild(this._footer);
        this._overlay.appendChild(this._panel);
        container.appendChild(this._overlay);

        this._overlay.addEventListener('click', (event) => {
            if (event.target === this._overlay) {
                this.hide();
            }
        });

        this.setTheme('dark');
        this._updateSidebarState();
        // Language switch while open: refresh static labels and re-render the active tab (draft values are kept)
        this._unsubLang = onLanguageChange(() => {
            this._applyLabels();
            if (this._overlay.style.display !== 'none') this._renderContent?.();
        });
    }

    private _applyLabels(): void {
        this._title.textContent = t('Settings');
        for (const tab of SIDEBAR_TABS) {
            const el = this._tabLabels.get(tab.id);
            if (el) el.textContent = t(tab.label);
        }
        const opt = this._templateSelect.options[0];
        if (opt) opt.textContent = t('Template');
        this._cancelButton.textContent = t('Cancel');
        this._okButton.textContent = t('Ok');
    }

    setTheme(theme: ThemeType): void {
        this._theme = theme;
        const isDark = theme === 'dark';

        this._panel.style.background = isDark ? '#111827' : '#ffffff';
        this._panel.style.borderColor = isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.08)';
        this._panel.style.color = isDark ? '#f3f4f6' : '#111827';
        // variables used by the shared colour popover and swatch styles
        const vars: Record<string, string> = isDark
            ? { '--modal-bg': '#1e222d', '--text-primary': '#d1d4dc', '--text-secondary': '#787b86', '--border-color': '#363a45',
                '--hover-bg': '#2a2e39', '--shadow': '0 8px 32px rgba(0, 0, 0, 0.4)', '--input-bg': '#131722',
                '--tvs-input-border': '#434651', '--tvs-muted': '#787b86' }
            : { '--modal-bg': '#ffffff', '--text-primary': '#131722', '--text-secondary': '#6a6d78', '--border-color': '#e0e3eb',
                '--hover-bg': '#f0f3fa', '--shadow': '0 8px 32px rgba(0, 0, 0, 0.18)', '--input-bg': '#ffffff',
                '--tvs-input-border': '#c9ccd3', '--tvs-muted': '#6a6d78' };
        for (const [k, v] of Object.entries(vars)) this._panel.style.setProperty(k, v);
        this._sidebar.style.borderRightColor = isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.08)';
        this._footer.style.borderTopColor = isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.08)';
        (this._panel.firstElementChild as HTMLElement).style.borderBottomColor = isDark
            ? 'rgba(255, 255, 255, 0.08)'
            : 'rgba(15, 23, 42, 0.08)';
        this._templateSelect.style.cssText = this._selectStyle();
        this._cancelButton.style.cssText = this._actionButtonStyle(false);
        this._okButton.style.cssText = this._actionButtonStyle(true);
        this._updateSidebarState();
    }

    /** Chart used by the Canvas tab (grid, background, crosshair...); set by ChartWidget */
    setChart(chart: CanvasChartApi | null): void {
        this._chart = chart;
    }

    showCandlestick(
        settings: CandlestickAppearanceSettings,
        onApply: CandlestickApply
    ): void {
        const draft: CandlestickAppearanceSettings = { ...settings };
        this._activeTab = 'symbol';
        this._styleRevert = null;
        this._pendingApply = () => onApply({ ...draft });
        this._renderContent = () => {
            if (this._activeTab !== 'symbol') {
                this._renderPlaceholder();
                return;
            }

            this._content.innerHTML = '';
            this._content.appendChild(this._createSectionTitle(t('CANDLES')));
            this._content.appendChild(this._createBodyRow(t('Body'), true, draft.upColor, draft.downColor, (up, down) => {
                draft.upColor = up;
                draft.downColor = down;
            }));
            this._content.appendChild(this._createBodyRow(t('Borders'), draft.borderVisible, draft.borderUpColor, draft.borderDownColor, (up, down) => {
                draft.borderUpColor = up;
                draft.borderDownColor = down;
            }, (visible) => {
                draft.borderVisible = visible;
            }));
            this._content.appendChild(this._createBodyRow(t('Wick'), draft.wickVisible, draft.wickUpColor, draft.wickDownColor, (up, down) => {
                draft.wickUpColor = up;
                draft.wickDownColor = down;
            }, (visible) => {
                draft.wickVisible = visible;
            }));
            this._content.appendChild(this._createSectionTitle(t('DATA')));
            this._content.appendChild(this._createSelectRow(t('Precision'), [t('Default')], t('Default')));
            this._content.appendChild(this._createSelectRow(t('Time zone'), ['(UTC+3) ' + t('Istanbul')], '(UTC+3) ' + t('Istanbul')));
        };

        this._updateSidebarState();
        this._renderContent();
        this.show();
    }

    showHeikenAshi(
        settings: HeikenAshiAppearanceSettings,
        onApply: HeikenApply
    ): void {
        const draft: HeikenAshiAppearanceSettings = { ...settings };
        this._activeTab = 'symbol';
        this._styleRevert = null;
        this._pendingApply = () => onApply({ ...draft });
        this._renderContent = () => {
            if (this._activeTab !== 'symbol') {
                this._renderPlaceholder();
                return;
            }

            this._content.innerHTML = '';
            this._content.appendChild(this._createSectionTitle(t('HEIKEN ASHI')));
            this._content.appendChild(this._createBodyRow(t('Body'), true, draft.upColor, draft.downColor, (up, down) => {
                draft.upColor = up;
                draft.downColor = down;
            }));
            this._content.appendChild(this._createBodyRow(t('Borders'), draft.borderVisible, draft.upColor, draft.downColor, (up, down) => {
                draft.upColor = up;
                draft.downColor = down;
            }, (visible) => {
                draft.borderVisible = visible;
            }));
            this._content.appendChild(this._createBodyRow(t('Wick'), draft.wickVisible, draft.upColor, draft.downColor, (up, down) => {
                draft.upColor = up;
                draft.downColor = down;
            }, (visible) => {
                draft.wickVisible = visible;
            }));
            this._content.appendChild(this._createSectionTitle(t('DATA')));
            this._content.appendChild(this._createSelectRow(t('Precision'), [t('Default')], t('Default')));
            this._content.appendChild(this._createSelectRow(t('Time zone'), ['(UTC+3) ' + t('Istanbul')], '(UTC+3) ' + t('Istanbul')));
        };

        this._updateSidebarState();
        this._renderContent();
        this.show();
    }

    /**
     * Symbol tab of the line-like / style-aware chart types. `onLive` is called on every change (live preview),
     * `onCommit` on OK; Cancel / close calls `onRestore()` (which re-applies the raw original values).
     */
    showSeriesStyle(
        type: ChartTypeId,
        initial: StyleOptions,
        onLive: (next: StyleOptions) => void,
        onCommit: () => void,
        onRestore: () => void,
    ): void {
        const draft: StyleOptions = { ...initial };
        const rows: StyleRow[] = STYLE_ROWS[type] ?? [];
        const title = this._styleTitle(type);
        this._activeTab = 'symbol';
        this._pendingApply = () => { onLive({ ...draft }); onCommit(); };
        this._styleRevert = () => onRestore();
        const set = (key: string, value: string | number | boolean) => {
            draft[key] = value;
            onLive({ ...draft });
        };
        this._renderContent = () => {
            if (this._activeTab !== 'symbol') {
                this._renderPlaceholder();
                return;
            }
            this._content.innerHTML = '';
            this._content.appendChild(this._createSectionTitle(title));
            for (const row of rows) this._content.appendChild(this._createStyleRow(row, draft, set));
        };
        this._updateSidebarState();
        this._renderContent();
        this.show();
    }

    /**
     * Symbol tab of Renko / Line Break: appearance rows + the derivation settings. `onLive(style, renko, lineBreak)`
     * on every change (live apply), `onCommit` on OK, Cancel / close calls `onRestore()`.
     * `autoBox()` gives the resolved auto box (or null): shown in the placeholder of an unset Traditional box, "Auto (2.5)".
     */
    showDerivedStyle(
        type: 'renko' | 'line-break',
        initialStyle: StyleOptions,
        initialRenko: RenkoSettings,
        initialLineBreak: LineBreakSettings,
        autoBox: () => number | null,
        onLive: (style: StyleOptions, renko: RenkoSettings, lineBreak: Required<LineBreakSettings>) => void,
        onCommit: () => void,
        onRestore: () => void,
    ): void {
        const style: StyleOptions = { ...initialStyle };
        let renko: RenkoSettings = normalizeRenkoSettings(initialRenko);
        let lineBreak = normalizeLineBreakSettings(initialLineBreak);
        const rows: StyleRow[] = STYLE_ROWS[type] ?? [];
        const title = this._styleTitle(type);
        this._activeTab = 'symbol';
        const emit = () => onLive({ ...style }, { ...renko }, { ...lineBreak });
        this._pendingApply = () => { emit(); onCommit(); };
        this._styleRevert = () => onRestore();
        const setStyle = (key: string, value: string | number | boolean) => { style[key] = value; emit(); };
        const patchRenko = (p: Partial<RenkoSettings>, rerender = false) => {
            renko = normalizeRenkoSettings({ ...renko, ...p });
            emit();
            if (rerender) this._renderContent?.();
        };
        this._renderContent = () => {
            if (this._activeTab !== 'symbol') {
                this._renderPlaceholder();
                return;
            }
            this._content.innerHTML = '';
            this._content.appendChild(this._createSectionTitle(title));
            for (const row of rows) this._content.appendChild(this._createStyleRow(row, style, setStyle));
            if (type === 'line-break') {
                this._content.appendChild(this._createSectionTitle(t('LINES')));
                this._content.appendChild(this._createNumberRow(t('Number of lines'), lineBreak.lines, LINE_BREAK_LINES_MIN, LINE_BREAK_LINES_MAX, 1, (v) => {
                    lineBreak = normalizeLineBreakSettings({ lines: v });
                    emit();
                }));
                return;
            }
            this._content.appendChild(this._createSectionTitle(t('BRICKS')));
            const styleId = renko.style ?? 'classic';
            const uni = styleId === 'unirenko';
            const styles: Array<[RenkoStyle, string]> = [
                ['classic', t('Classic')], ['median', t('Median')], ['geometric', t('Geometric')], ['turbo', t('Turbo')],
                ['custom', t('Custom')], ['unirenko', t('UniRenko')],
            ];
            this._content.appendChild(this._createChoiceRow(t('Style'), styles, styleId, (v) => patchRenko({ style: v }, true)));
            if (!uni) {
                const methods: Array<[RenkoSettings['boxMethod'], string]> = [
                    ['traditional', t('Traditional')], ['atr', t('ATR')], ['percentage', t('Percentage')], ['log', t('Logarithmic')],
                ];
                this._content.appendChild(this._createChoiceRow(t('Box size method'), methods, renko.boxMethod, (v) => patchRenko(v === 'percentage' || v === 'log' ? { boxMethod: v, percent: renko.percent ?? 1 } : { boxMethod: v }, true))); // write the shown default so the chart never errors
                if (renko.boxMethod === 'traditional') {
                    this._content.appendChild(this._createNumberRow(t('Box size'), renko.boxSize ?? null, 0, 1e12, 'any',
                        (v) => { if (v > 0) patchRenko({ boxSize: v }); }, { placeholder: (() => { const b = autoBox(); return b !== null && b > 0 ? `${t('Auto')} (${Number(b.toPrecision(8))})` : t('Auto'); })(), onClear: () => patchRenko({ boxSize: undefined }) }));
                } else if (renko.boxMethod === 'atr') {
                    this._content.appendChild(this._createNumberRow(t('ATR length'), renko.atrLength ?? 14, RENKO_ATR_MIN, RENKO_ATR_MAX, 1, (v) => patchRenko({ atrLength: v })));
                    const timings: Array<['last' | 'rolling', string]> = [['last', t('Last value')], ['rolling', t('Rolling')]];
                    this._content.appendChild(this._createChoiceRow(t('ATR timing'), timings, renko.atrTiming ?? 'last', (v) => patchRenko({ atrTiming: v })));
                } else if (renko.boxMethod === 'percentage') {
                    this._content.appendChild(this._createNumberRow(t('Percent'), renko.percent ?? 1, RENKO_PERCENT_MIN, RENKO_PERCENT_MAX, 'any', (v) => patchRenko({ percent: v })));
                } else {
                    this._content.appendChild(this._createNumberRow(t('Log step %'), renko.percent ?? 1, RENKO_PERCENT_MIN, RENKO_PERCENT_MAX, 'any', (v) => patchRenko({ percent: v })));
                }
                if (renko.boxMethod === 'atr' || renko.boxMethod === 'percentage') {
                    const roundings: Array<['none' | 'tick' | 'nice', string]> = [['none', t('None')], ['tick', t('Tick')], ['nice', t('Nice')]];
                    // unset (legacy) = no rounding: shown as None, and None writes nothing
                    this._content.appendChild(this._createChoiceRow(t('Rounding'), roundings, renko.rounding ?? 'none', (v) => patchRenko({ rounding: v === 'none' ? undefined : v })));
                }
            }
            const sources: Array<[RenkoSettings['source'], string]> = [['close', t('Close')], ['hl', t('High-Low source')]];
            this._content.appendChild(this._createChoiceRow(t('Source'), sources, renko.source, (v) => patchRenko({ source: v })));
            if (!uni) this._content.appendChild(this._createNumberRow(t('Reversal (boxes)'), renko.reversal ?? 2, RENKO_REVERSAL_MIN, RENKO_REVERSAL_MAX, 1, (v) => patchRenko({ reversal: v })));
            if (styleId === 'custom') {
                this._content.appendChild(this._createNumberRow(t('Trend offset %'), renko.trendOffset ?? 0, RENKO_OFFSET_PCT_MIN, RENKO_TREND_OFFSET_PCT_MAX, 'any', (v) => patchRenko({ trendOffset: v })));
                this._content.appendChild(this._createNumberRow(t('Reversal offset %'), renko.reversalOffset ?? 0, RENKO_OFFSET_PCT_MIN, RENKO_REVERSAL_OFFSET_PCT_MAX, 'any', (v) => patchRenko({ reversalOffset: v })));
            }
            if (uni) {
                this._content.appendChild(this._createNumberRow(t('Trend ticks'), renko.uniTrendTicks ?? 10, RENKO_UNI_TICKS_MIN, RENKO_UNI_TICKS_MAX, 1, (v) => patchRenko({ uniTrendTicks: v })));
                this._content.appendChild(this._createNumberRow(t('Reversal ticks'), renko.uniReversalTicks ?? 20, RENKO_UNI_TICKS_MIN, RENKO_UNI_TICKS_MAX, 1, (v) => patchRenko({ uniReversalTicks: v })));
                this._content.appendChild(this._createNumberRow(t('Open offset ticks'), renko.uniOpenTicks ?? 0, 0, RENKO_UNI_OPEN_TICKS_MAX, 1, (v) => patchRenko({ uniOpenTicks: v })));
            }
            const anchors: Array<['aligned' | 'first', string]> = [['aligned', t('Aligned')], ['first', t('First price')]];
            this._content.appendChild(this._createChoiceRow(t('Grid anchor'), anchors, renko.anchor ?? 'aligned', (v) => patchRenko({ anchor: v })));
            const wickModes: Array<['off' | 'full' | 'counter', string]> = [['off', t('Off')], ['full', t('Full')], ['counter', t('Counter side')]];
            this._content.appendChild(this._createChoiceRow(t('Wicks'), wickModes, renko.wickMode ?? (renko.wicks ? 'full' : 'off'), (v) => patchRenko({ wickMode: v })));
            const opens: Array<['renko' | 'real', string]> = [['renko', t('Brick open')], ['real', t('Real open')]];
            this._content.appendChild(this._createChoiceRow(t('Open shown'), opens, renko.openMode ?? 'renko', (v) => patchRenko({ openMode: v })));
        };
        this._updateSidebarState();
        this._renderContent();
        this.show();
    }

    private _createChoiceRow<T extends string>(label: string, options: Array<[T, string]>, value: T, onChange: (v: T) => void): HTMLElement {
        const row = this._createSelectRow(label, options.map(([, text]) => text), options.find(([v]) => v === value)?.[1] ?? options[0][1]);
        const select = row.querySelector('select') as HTMLSelectElement;
        select.addEventListener('change', () => {
            const hit = options.find(([, text]) => text === select.value);
            if (hit) onChange(hit[0]);
        });
        return row;
    }

    private _createNumberRow(label: string, value: number | null, min: number, max: number, step: number | 'any', onChange: (v: number) => void, extra?: { placeholder?: string; onClear?: () => void }): HTMLElement {
        const wrap = document.createElement('div');
        wrap.style.cssText = 'display: grid; grid-template-columns: 206px 120px; align-items: center; gap: 10px; margin-top: 12px;';
        const l = document.createElement('div');
        l.textContent = label;
        l.style.cssText = 'font-size: 16px; line-height: 1.2;';
        const input = document.createElement('input');
        input.type = 'number';
        input.min = String(min);
        input.max = String(max);
        input.step = String(step);
        input.value = value === null ? '' : String(value);
        if (extra?.placeholder) input.placeholder = extra.placeholder;
        input.style.cssText = this._selectStyle() + (extra?.placeholder ? 'min-width: 0; width: 120px; padding-left: 8px; padding-right: 4px;' : 'min-width: 0; width: 100px;');
        input.addEventListener('input', () => {
            if (input.value === '' && extra?.onClear) { extra.onClear(); return; }
            const v = Number(input.value);
            if (input.value !== '' && Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v)));
        });
        wrap.appendChild(l);
        wrap.appendChild(input);
        return wrap;
    }

    /** Closes the series-style dialog as Cancel if it is open (chart type switched / series rebuilt underneath it) */
    closeSeriesStyle(): void {
        if (this._styleRevert) this.hide();
    }

    private _styleTitle(type: ChartTypeId): string {
        const names: Record<ChartTypeId, string> = {
            'bars': 'Bars', 'candles': 'Candlestick', 'hollow-candles': 'Hollow candles', 'heiken-ashi': 'Heiken Ashi',
            'line': 'Line', 'line-markers': 'Line with markers', 'step-line': 'Step line', 'area': 'Area',
            'hlc-area': 'HLC area', 'baseline': 'Baseline', 'columns': 'Columns', 'high-low': 'High-Low',
            'renko': 'Renko', 'line-break': 'Line break',
        };
        return t(names[type]).toLocaleUpperCase(getCurrentLanguage());
    }

    private _createStyleRow(row: StyleRow, draft: StyleOptions, set: (key: string, v: string | number | boolean) => void): HTMLElement {
        if (row.kind === 'updown') {
            return this._createBodyRow(t(row.label), true, toHexColor(String(draft[row.up])) ?? '#26a69a', toHexColor(String(draft[row.down])) ?? '#ef5350', (up, down) => {
                set(row.up, up);
                set(row.down, down);
            });
        }
        const wrap = document.createElement('div');
        wrap.style.cssText = `
            display: grid;
            grid-template-columns: 206px 120px;
            align-items: center;
            gap: 10px;
            margin-bottom: 14px;
        `;
        const label = document.createElement('div');
        label.textContent = t(row.label);
        label.style.cssText = 'font-size: 16px; line-height: 1.2;';
        wrap.appendChild(label);
        if (row.kind === 'color') {
            const current = String(draft[row.key] ?? '#2962ff');
            const alpha = row.fill ? colorAlpha(current) : 1;
            wrap.appendChild(this._createColorChip(toHexColor(current) ?? '#2962ff', (hex) => set(row.key, row.fill ? hexWithAlpha(hex, alpha) : hex)));
        } else if (row.kind === 'number') {
            const input = document.createElement('input');
            input.type = 'number';
            input.min = String(row.min);
            input.max = String(row.max);
            input.step = String(row.step);
            input.value = String(draft[row.key] ?? row.min);
            input.style.cssText = this._selectStyle() + 'min-width: 0; width: 100px;';
            input.addEventListener('input', () => {
                const v = Number(input.value);
                if (input.value !== '' && Number.isFinite(v)) set(row.key, Math.min(row.max, Math.max(row.min, v)));
            });
            wrap.appendChild(input);
        } else {
            const box = document.createElement('input');
            box.type = 'checkbox';
            box.checked = draft[row.key] === true;
            box.style.cssText = 'width: 22px; height: 22px; margin: 0; cursor: pointer; accent-color: #2962ff;';
            box.addEventListener('change', () => set(row.key, box.checked));
            wrap.appendChild(box);
        }
        return wrap;
    }

    showUnsupported(message: string): void {
        this._activeTab = 'symbol';
        this._styleRevert = null;
        this._pendingApply = null;
        this._renderContent = () => {
            if (this._renderCanvas() || this._renderAlerts()) return;
            this._content.innerHTML = '';
            const empty = document.createElement('div');
            empty.textContent = t(message); // message is an English key (re-translated on language change)
            empty.style.cssText = `
                font-size: 15px;
                line-height: 1.6;
                opacity: 0.78;
                max-width: 480px;
            `;
            this._content.appendChild(empty);
        };
        this._updateSidebarState();
        this._renderContent();
        this.show();
    }

    show(): void {
        // Snapshot for preview revert; kept if the dialog was already open
        if (this._chart && !this._canvasSnapshot) this._canvasSnapshot = snapshotCanvas(this._chart);
        this._overlay.style.display = 'flex';
        this._installKeyHandler();
    }

    // Bubble phase on purpose (same as the indicator settings dialog): an open colour / line popover
    // handles Esc in the capture phase and stops it, so the first Esc only closes the popover.
    private _installKeyHandler(): void {
        this._removeKeyHandler();
        this._keyHandler = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || e.defaultPrevented) return;
            e.stopPropagation();
            e.preventDefault();
            this.hide();
        };
        document.addEventListener('keydown', this._keyHandler);
    }

    private _removeKeyHandler(): void {
        if (this._keyHandler) document.removeEventListener('keydown', this._keyHandler);
        this._keyHandler = null;
    }

    /** Closes the dialog; unconfirmed live canvas changes are reverted (OK clears the snapshot first) */
    hide(): void {
        if (this._chart && this._canvasSnapshot) restoreCanvas(this._chart, this._canvasSnapshot);
        this._canvasSnapshot = null;
        const revert = this._styleRevert;
        this._styleRevert = null;
        revert?.();
        this._overlay.style.display = 'none';
        this._removeKeyHandler();
    }

    dispose(): void {
        this._unsubLang?.();
        this._unsubLang = null;
        this._removeKeyHandler();
        this._overlay.remove();
    }

    private _renderCanvas(): boolean {
        if (this._activeTab !== 'canvas' || !this._chart) return false;
        this._content.innerHTML = '';
        this._content.appendChild(buildCanvasTab({
            chart: this._chart,
            selectStyle: this._selectStyle(),
            isDark: this._theme === 'dark',
            rerender: () => this._renderContent?.(),
            sectionTitle: (text) => this._createSectionTitle(text),
        }));
        return true;
    }

    /** Alarmlar tab: line / axis label / toast / sound switches (applied live, persisted by alert-settings). */
    private _renderAlerts(): boolean {
        if (this._activeTab !== 'alerts') return false;
        this._content.innerHTML = '';
        this._content.appendChild(this._createSectionTitle(t('ALERTS')));
        const rows: Array<[AlertSettingKey, string]> = [
            ['lines', t('Show alert lines')],
            ['axisLabels', t('Show alert labels on the price axis')],
            ['toast', t('Show alert pop-up')],
            ['sound', t('Play alert sound')],
        ];
        for (const [key, text] of rows) {
            const row = document.createElement('label');
            row.className = `chart-settings-alert-${key}`;
            row.style.cssText = 'display: flex; align-items: center; gap: 12px; margin-bottom: 16px; cursor: pointer; font-size: 16px; user-select: none;';
            const box = document.createElement('input');
            box.type = 'checkbox';
            box.checked = getAlertSettings()[key];
            box.style.cssText = 'width: 18px; height: 18px; margin: 0; cursor: pointer; accent-color: #2962ff;';
            box.addEventListener('change', () => setAlertSetting(key, box.checked));
            const span = document.createElement('span');
            span.textContent = t(text);
            row.appendChild(box);
            row.appendChild(span);
            this._content.appendChild(row);
        }
        return true;
    }

    private _renderPlaceholder(): void {
        if (this._renderCanvas() || this._renderAlerts()) return;
        this._content.innerHTML = '';
        const title = document.createElement('div');
        title.textContent = this._activeTab === 'symbol' ? t('SYMBOL') : t('COMING SOON');
        title.style.cssText = `
            font-size: 13px;
            font-weight: 600;
            letter-spacing: 0.06em;
            opacity: 0.44;
            margin-bottom: 18px;
        `;

        const text = document.createElement('div');
        text.textContent = t('This section is not connected yet. For now, only the candle appearance settings are active.');
        text.style.cssText = `
            font-size: 15px;
            line-height: 1.7;
            max-width: 480px;
            opacity: 0.82;
        `;

        this._content.appendChild(title);
        this._content.appendChild(text);
    }

    private _updateSidebarState(): void {
        const isDark = this._theme === 'dark';
        for (const [id, button] of this._tabButtons.entries()) {
            const active = id === this._activeTab;
            button.style.background = active
                ? (isDark ? 'rgba(255, 255, 255, 0.05)' : 'rgba(15, 23, 42, 0.05)')
                : 'transparent';
            button.style.color = isDark ? '#f3f4f6' : '#111827';
        }
    }

    private _createSectionTitle(text: string): HTMLElement {
        const title = document.createElement('div');
        title.textContent = text;
        title.style.cssText = `
            margin-bottom: 14px;
            font-size: 12px;
            font-weight: 600;
            letter-spacing: 0.06em;
            opacity: 0.44;
        `;
        return title;
    }

    private _createBodyRow(
        labelText: string,
        checked: boolean,
        upColor: string,
        downColor: string,
        onColorChange: (up: string, down: string) => void,
        onVisibilityChange?: (visible: boolean) => void
    ): HTMLElement {
        const row = document.createElement('div');
        row.style.cssText = `
            display: grid;
            grid-template-columns: 150px 56px 56px;
            align-items: center;
            gap: 10px;
            margin-bottom: 14px;
        `;

        const left = document.createElement('div');
        left.style.cssText = `
            display: flex;
            align-items: center;
            gap: 12px;
            min-width: 0;
        `;

        const checkbox = document.createElement('button');
        checkbox.type = 'button';
        checkbox.style.cssText = `
            width: 26px;
            height: 26px;
            border-radius: 7px;
            border: 1px solid rgba(15, 23, 42, 0.14);
            background: ${checked ? '#3b3f46' : 'transparent'};
            color: ${checked ? '#ffffff' : 'transparent'};
            font-size: 16px;
            line-height: 1;
            cursor: ${onVisibilityChange ? 'pointer' : 'default'};
        `;
        checkbox.textContent = '✓';
        if (onVisibilityChange) {
            checkbox.addEventListener('click', () => {
                checked = !checked;
                checkbox.style.background = checked ? '#3b3f46' : 'transparent';
                checkbox.style.color = checked ? '#ffffff' : 'transparent';
                onVisibilityChange(checked);
            });
        }

        const label = document.createElement('div');
        label.textContent = labelText;
        label.style.cssText = `
            font-size: 16px;
            line-height: 1.2;
        `;

        left.appendChild(checkbox);
        left.appendChild(label);
        row.appendChild(left);
        row.appendChild(this._createColorChip(upColor, (next) => {
            upColor = next;
            onColorChange(upColor, downColor);
        }));
        row.appendChild(this._createColorChip(downColor, (next) => {
            downColor = next;
            onColorChange(upColor, downColor);
        }));
        return row;
    }

    private _createColorChip(value: string, onChange: (next: string) => void): HTMLElement {
        const wrap = document.createElement('label');
        wrap.style.cssText = `
            position: relative;
            width: 56px;
            height: 48px;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            border-radius: 10px;
            border: 1px solid rgba(15, 23, 42, 0.14);
            background: #ffffff;
            cursor: pointer;
            box-shadow: inset 0 0 0 1px rgba(15, 23, 42, 0.04);
        `;

        const swatch = document.createElement('span');
        swatch.style.cssText = `
            width: 32px;
            height: 32px;
            border-radius: 7px;
            background: ${value};
            display: block;
        `;

        const input = document.createElement('input');
        input.type = 'color';
        input.value = value;
        input.style.cssText = `
            position: absolute;
            inset: 0;
            opacity: 0;
            cursor: pointer;
        `;
        input.addEventListener('input', () => {
            swatch.style.background = input.value;
            onChange(input.value);
        });

        wrap.appendChild(swatch);
        wrap.appendChild(input);
        return wrap;
    }

    private _createSelectRow(labelText: string, options: string[], value: string): HTMLElement {
        const row = document.createElement('div');
        row.style.cssText = `
            display: grid;
            grid-template-columns: 150px minmax(0, 260px);
            align-items: center;
            gap: 18px;
            margin-top: 12px;
        `;

        const label = document.createElement('div');
        label.textContent = labelText;
        label.style.cssText = `
            font-size: 16px;
            line-height: 1.2;
        `;

        const select = document.createElement('select');
        select.style.cssText = this._selectStyle();
        for (const optionText of options) {
            const option = document.createElement('option');
            option.textContent = optionText;
            option.value = optionText;
            select.appendChild(option);
        }
        select.value = value;

        row.appendChild(label);
        row.appendChild(select);
        return row;
    }

    private _selectStyle(): string {
        const isDark = this._theme === 'dark';
        return `
            min-width: 180px;
            height: 40px;
            padding: 0 14px;
            border-radius: 10px;
            border: 1px solid ${isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(15, 23, 42, 0.16)'};
            background: ${isDark ? '#111827' : '#ffffff'};
            color: ${isDark ? '#f3f4f6' : '#111827'};
            font-size: 14px;
            outline: none;
        `;
    }

    private _actionButtonStyle(primary: boolean): string {
        const isDark = this._theme === 'dark';
        return `
            min-width: 106px;
            height: 42px;
            padding: 0 18px;
            border-radius: 12px;
            border: ${primary ? 'none' : `1px solid ${isDark ? 'rgba(255, 255, 255, 0.16)' : '#111827'}`};
            background: ${primary ? '#111111' : 'transparent'};
            color: ${primary ? '#ffffff' : (isDark ? '#f3f4f6' : '#111827')};
            font-size: 16px;
            font-weight: 500;
            cursor: pointer;
        `;
    }
}

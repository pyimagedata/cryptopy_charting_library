// Renderers of the derived chart types (Renko bricks, Line Break lines). Bars arrive as BarWithCoordinates whose
// data is a DerivedBar (provisional flag, direction); drawing is DOM-free apart from the canvas context.
import type { DerivedBarSeries } from '../series/derived-bar-series';
import type { DerivedBar } from '../series/derived/types';
import { BarWithCoordinates } from '../model/series';
import { BarColorTarget, bodyWidth } from './chart-style-helpers';

interface Scope {
    readonly context: CanvasRenderingContext2D;
    readonly horizontalPixelRatio: number;
    readonly verticalPixelRatio: number;
}

/** Opacity of provisional bricks / lines (the source bar is still forming) */
export const PROVISIONAL_ALPHA = 0.45;

/** Darker shade of a #rgb / #rrggbb colour (border colour); other formats are returned unchanged */
export function darken(color: string, amount = 0.35): string {
    const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color);
    if (!m) return color;
    let h = m[1];
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    const f = (i: number) => Math.round(parseInt(h.slice(i, i + 2), 16) * (1 - amount)).toString(16).padStart(2, '0');
    return '#' + f(0) + f(2) + f(4);
}

abstract class DerivedRenderer implements BarColorTarget {
    barColor: ((index: number) => string | null) | null = null;

    constructor(protected readonly _series: DerivedBarSeries) { }

    protected abstract _bodyWidth(barSpacing: number, hpr: number): number;
    protected abstract _drawWick(): boolean;
    protected _useRealOpen(): boolean { return false; }

    draw(scope: Scope, bars: BarWithCoordinates[], _bg?: string, barSpacing = 6): void {
        const { context: ctx, horizontalPixelRatio: hpr, verticalPixelRatio: vpr } = scope;
        const o = this._series.derivedOptions;
        const bw = this._bodyWidth(barSpacing, hpr);
        const w = Math.max(1, Math.floor(hpr));
        const wick = this._drawWick();
        const prevAlpha = ctx.globalAlpha;
        for (const bar of bars) {
            const d = bar.data as DerivedBar;
            const up = d.close >= d.open;
            const base = up ? o.upColor : o.downColor;
            const color = (this.barColor && this.barColor(bar.index as number)) || base;
            ctx.globalAlpha = d.provisional ? PROVISIONAL_ALPHA : 1;
            const x = Math.round(bar.x * hpr);
            // openMode 'real': the body runs from the real open to the close (colour stays the brick direction). The real open
            // is clamped to the brick's [low, high] range (= what autoscale knows), so the body never leaves the scaled area.
            let opY = bar.realOpenY !== undefined && this._useRealOpen() ? bar.realOpenY : (bar.openY ?? 0);
            if (bar.realOpenY !== undefined && this._useRealOpen() && bar.highY !== undefined && bar.lowY !== undefined) {
                opY = Math.min(Math.max(opY, Math.min(bar.highY, bar.lowY)), Math.max(bar.highY, bar.lowY));
            }
            const op = Math.round(opY * vpr);
            const cl = Math.round((bar.closeY ?? 0) * vpr);
            const top = Math.min(op, cl);
            const h = Math.max(1, Math.max(op, cl) - top);
            const bx = x - Math.floor(bw / 2);
            if (wick) {
                const hi = Math.round((bar.highY ?? 0) * vpr);
                const lo = Math.round((bar.lowY ?? 0) * vpr);
                ctx.fillStyle = color;
                ctx.fillRect(x - Math.floor(w / 2), hi, w, Math.max(1, lo - hi));
            }
            ctx.fillStyle = color;
            ctx.fillRect(bx, top, bw, h);
            if (o.borderVisible && bw > 2 * w && h > 2 * w) {
                const bc = darken(color);
                ctx.fillStyle = bc;
                ctx.fillRect(bx, top, bw, w);
                ctx.fillRect(bx, top + h - w, bw, w);
                ctx.fillRect(bx, top, w, h);
                ctx.fillRect(bx + bw - w, top, w, h);
            }
        }
        ctx.globalAlpha = prevAlpha;
    }
}

/** Renko: fixed-height bricks side by side (almost the full bar spacing), optional wicks */
export class RenkoRenderer extends DerivedRenderer {
    protected _bodyWidth(barSpacing: number, hpr: number): number {
        return Math.max(1, Math.floor(barSpacing * hpr) - Math.max(1, Math.floor(hpr)));
    }
    protected _drawWick(): boolean {
        const s = this._series.renkoSettings;
        return s.wickMode !== undefined ? s.wickMode !== 'off' : s.wicks === true;
    }
    protected _useRealOpen(): boolean {
        return this._series.renkoSettings.openMode === 'real';
    }
}

/** Line Break: candle-like bodies, never wicks */
export class LineBreakRenderer extends DerivedRenderer {
    protected _bodyWidth(barSpacing: number, hpr: number): number {
        return bodyWidth(barSpacing, hpr);
    }
    protected _drawWick(): boolean {
        return false;
    }
}

export function createDerivedRenderer(series: DerivedBarSeries): DerivedRenderer {
    return series.kind === 'renko' ? new RenkoRenderer(series) : new LineBreakRenderer(series);
}

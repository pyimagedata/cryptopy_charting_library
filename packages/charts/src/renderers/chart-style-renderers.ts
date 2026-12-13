import type { StyledSeries } from '../series/styled-series';
import { BarWithCoordinates } from '../model/series';
import { BarData, isBarData } from '../model/data';
import {
    BarColorTarget, ChartStyleId, Pt,
    bodyWidth, colorByOpenClose, colorByPrevClose, hollowCandleStyle,
    markerRadius, snapLine, splitAtBase, stepPoints, tickLength,
} from './chart-style-helpers';

interface Scope {
    readonly context: CanvasRenderingContext2D;
    readonly mediaSize: { width: number; height: number };
    readonly bitmapSize: { width: number; height: number };
    readonly horizontalPixelRatio: number;
    readonly verticalPixelRatio: number;
}

type Bars = BarWithCoordinates[];

export interface StyleRenderer {
    draw(scope: Scope, bars: Bars, backgroundColor?: string, barSpacing?: number): void;
}

abstract class BaseStyleRenderer {
    constructor(protected readonly _series: StyledSeries) { }

    protected get _o() { return this._series.styledOptions; }

    protected _prevClose(bar: BarWithCoordinates): number | null {
        const p = this._series.displayData[(bar.index as number) - 1];
        return p ? p.close : null;
    }

    protected _lineWidth(hpr: number): number {
        return Math.max(1, Math.round(this._o.lineWidth * hpr));
    }

    /** Bar centre / y values in bitmap pixels for line-like drawing (close of every bar) */
    protected _closePoints(bars: Bars, hpr: number, vpr: number): Pt[] {
        const pts: Pt[] = [];
        for (const b of bars) {
            if (b.closeY === undefined) continue;
            pts.push({ x: b.x * hpr, y: b.closeY * vpr });
        }
        return pts;
    }

    protected _strokePath(ctx: CanvasRenderingContext2D, pts: readonly Pt[], color: string, width: number): void {
        if (pts.length < 2) return;
        ctx.beginPath();
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.stroke();
    }
}

/** OHLC bars (open tick left, close tick right) */
export class BarsRenderer extends BaseStyleRenderer implements StyleRenderer, BarColorTarget {
    barColor: ((index: number) => string | null) | null = null;

    draw(scope: Scope, bars: Bars, _bg?: string, barSpacing = 6): void {
        const { context: ctx, horizontalPixelRatio: hpr, verticalPixelRatio: vpr } = scope;
        const o = this._o;
        const w = Math.max(1, Math.floor(hpr));
        const tick = tickLength(barSpacing, hpr);
        for (const bar of bars) {
            if (!isBarData(bar.data)) continue;
            const d = bar.data as BarData;
            const color = (this.barColor && this.barColor(bar.index as number)) || colorByOpenClose(d.open, d.close, { up: o.upColor, down: o.downColor });
            const x = Math.round(bar.x * hpr);
            const hi = Math.round((bar.highY ?? 0) * vpr);
            const lo = Math.round((bar.lowY ?? 0) * vpr);
            const op = Math.round((bar.openY ?? 0) * vpr);
            const cl = Math.round((bar.closeY ?? 0) * vpr);
            const left = x - Math.floor(w / 2);
            ctx.fillStyle = color;
            ctx.fillRect(left, hi, w, Math.max(w, lo - hi + w));
            if (tick > 0) {
                if (!o.hlcOnly) ctx.fillRect(left - tick, op, tick, w);
                ctx.fillRect(left + w, cl, tick, w);
            }
        }
    }
}

/** Hollow candles: hollow when close > open, colour by close vs previous close */
export class HollowCandlesRenderer extends BaseStyleRenderer implements StyleRenderer, BarColorTarget {
    barColor: ((index: number) => string | null) | null = null;

    draw(scope: Scope, bars: Bars, _bg?: string, barSpacing = 6): void {
        const { context: ctx, horizontalPixelRatio: hpr, verticalPixelRatio: vpr } = scope;
        const o = this._o;
        const bw = bodyWidth(barSpacing, hpr);
        const w = Math.max(1, Math.floor(hpr));
        for (const bar of bars) {
            if (!isBarData(bar.data)) continue;
            const d = bar.data as BarData;
            const st = hollowCandleStyle(d.open, d.close, this._prevClose(bar), { up: o.upColor, down: o.downColor });
            const color = (this.barColor && this.barColor(bar.index as number)) || st.color;
            const x = Math.round(bar.x * hpr);
            const hi = Math.round((bar.highY ?? 0) * vpr);
            const lo = Math.round((bar.lowY ?? 0) * vpr);
            const op = Math.round((bar.openY ?? 0) * vpr);
            const cl = Math.round((bar.closeY ?? 0) * vpr);
            const top = Math.min(op, cl);
            const h = Math.max(1, Math.max(op, cl) - top);
            const bx = x - Math.floor(bw / 2);
            ctx.fillStyle = color;
            // wick: above and below the body only, so a hollow body stays empty
            ctx.fillRect(x - Math.floor(w / 2), hi, w, Math.max(0, top - hi));
            ctx.fillRect(x - Math.floor(w / 2), top + h, w, Math.max(0, lo - top - h));
            if (!st.hollow || bw <= 2 * w || h <= 2 * w) {
                ctx.fillRect(bx, top, bw, h);
            } else {
                ctx.fillRect(bx, top, bw, w);
                ctx.fillRect(bx, top + h - w, bw, w);
                ctx.fillRect(bx, top, w, h);
                ctx.fillRect(bx + bw - w, top, w, h);
            }
        }
    }
}

/** Columns from the pane bottom to the close, colour by close vs previous close */
export class ColumnsRenderer extends BaseStyleRenderer implements StyleRenderer, BarColorTarget {
    barColor: ((index: number) => string | null) | null = null;

    draw(scope: Scope, bars: Bars, _bg?: string, barSpacing = 6): void {
        const { context: ctx, horizontalPixelRatio: hpr, verticalPixelRatio: vpr, bitmapSize } = scope;
        const o = this._o;
        const bw = bodyWidth(barSpacing, hpr);
        for (const bar of bars) {
            if (!isBarData(bar.data)) continue;
            const d = bar.data as BarData;
            const color = (this.barColor && this.barColor(bar.index as number)) || colorByPrevClose(d.close, this._prevClose(bar), d.open, { up: o.upColor, down: o.downColor });
            const x = Math.round(bar.x * hpr);
            const cl = Math.round((bar.closeY ?? 0) * vpr);
            ctx.fillStyle = color;
            ctx.fillRect(x - Math.floor(bw / 2), cl, bw, Math.max(1, bitmapSize.height - cl));
        }
    }
}

/** High-Low: a body from the low to the high of every bar */
export class HighLowRenderer extends BaseStyleRenderer implements StyleRenderer, BarColorTarget {
    barColor: ((index: number) => string | null) | null = null;

    draw(scope: Scope, bars: Bars, _bg?: string, barSpacing = 6): void {
        const { context: ctx, horizontalPixelRatio: hpr, verticalPixelRatio: vpr } = scope;
        const o = this._o;
        const bw = bodyWidth(barSpacing, hpr);
        for (const bar of bars) {
            if (!isBarData(bar.data)) continue;
            const d = bar.data as BarData;
            const color = (this.barColor && this.barColor(bar.index as number)) || colorByOpenClose(d.open, d.close, { up: o.upColor, down: o.downColor });
            const x = Math.round(bar.x * hpr);
            const hi = Math.round((bar.highY ?? 0) * vpr);
            const lo = Math.round((bar.lowY ?? 0) * vpr);
            ctx.fillStyle = color;
            ctx.fillRect(x - Math.floor(bw / 2), hi, bw, Math.max(1, lo - hi));
        }
    }
}

/** Close line with a top / bottom colour and fill around a base level (percentage of the price scale's visible range) */
export class BaselineRenderer extends BaseStyleRenderer implements StyleRenderer {
    draw(scope: Scope, bars: Bars): void {
        const { context: ctx, horizontalPixelRatio: hpr, verticalPixelRatio: vpr } = scope;
        const o = this._o;
        const pts = this._closePoints(bars, hpr, vpr);
        if (pts.length < 2) return;
        // base level from the price scale range (captured by StyledSeries.calculateCoordinates); pane fraction as a fallback
        const coord = this._series.baseLevelCoordinate;
        const baseY = coord !== null ? coord * vpr : scope.bitmapSize.height * (1 - o.baseLevelPct / 100);
        const lw = this._lineWidth(hpr);
        for (const seg of splitAtBase(pts, baseY)) {
            if (seg.pts.length < 2) continue;
            ctx.beginPath();
            ctx.moveTo(seg.pts[0].x, baseY);
            for (const p of seg.pts) ctx.lineTo(p.x, p.y);
            ctx.lineTo(seg.pts[seg.pts.length - 1].x, baseY);
            ctx.closePath();
            ctx.fillStyle = seg.side === 'top' ? o.topFillColor : o.bottomFillColor;
            ctx.fill();
            this._strokePath(ctx, seg.pts, seg.side === 'top' ? o.topLineColor : o.bottomLineColor, lw);
        }
        // base level guide
        const by = snapLine(baseY, 1);
        ctx.save();
        ctx.strokeStyle = 'rgba(120, 123, 134, 0.55)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4 * hpr, 4 * hpr]);
        ctx.beginPath();
        ctx.moveTo(pts[0].x, by);
        ctx.lineTo(pts[pts.length - 1].x, by);
        ctx.stroke();
        ctx.restore();
    }
}

/** Close as horizontal + vertical steps */
export class StepLineRenderer extends BaseStyleRenderer implements StyleRenderer {
    draw(scope: Scope, bars: Bars): void {
        const { context: ctx, horizontalPixelRatio: hpr, verticalPixelRatio: vpr } = scope;
        const lw = this._lineWidth(hpr);
        const steps = stepPoints(this._closePoints(bars, hpr, vpr)).map(p => ({ x: snapLine(p.x, lw), y: snapLine(p.y, lw) }));
        this._strokePath(ctx, steps, this._o.lineColor, lw);
    }
}

/** Close line plus a small circle on every bar (hidden when bars are tightly packed) */
export class LineMarkersRenderer extends BaseStyleRenderer implements StyleRenderer {
    draw(scope: Scope, bars: Bars, _bg?: string, barSpacing = 6): void {
        const { context: ctx, horizontalPixelRatio: hpr, verticalPixelRatio: vpr } = scope;
        const o = this._o;
        const pts = this._closePoints(bars, hpr, vpr);
        this._strokePath(ctx, pts, o.lineColor, this._lineWidth(hpr));
        const r = markerRadius(barSpacing) * hpr;
        if (r <= 0) return;
        ctx.fillStyle = o.lineColor;
        for (const p of pts) {
            ctx.beginPath();
            ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
            ctx.fill();
        }
    }
}

/** High / low / close lines; high-close filled with the up colour, close-low with the down colour */
export class HlcAreaRenderer extends BaseStyleRenderer implements StyleRenderer {
    draw(scope: Scope, bars: Bars): void {
        const { context: ctx, horizontalPixelRatio: hpr, verticalPixelRatio: vpr } = scope;
        const o = this._o;
        const hi: Pt[] = [];
        const cl: Pt[] = [];
        const lo: Pt[] = [];
        for (const b of bars) {
            if (b.closeY === undefined || b.highY === undefined || b.lowY === undefined) continue;
            const x = b.x * hpr;
            hi.push({ x, y: b.highY * vpr });
            cl.push({ x, y: b.closeY * vpr });
            lo.push({ x, y: b.lowY * vpr });
        }
        if (cl.length < 2) return;
        const fill = (a: Pt[], b: Pt[], color: string) => {
            ctx.beginPath();
            ctx.moveTo(a[0].x, a[0].y);
            for (let i = 1; i < a.length; i++) ctx.lineTo(a[i].x, a[i].y);
            for (let i = b.length - 1; i >= 0; i--) ctx.lineTo(b[i].x, b[i].y);
            ctx.closePath();
            ctx.fillStyle = color;
            ctx.fill();
        };
        fill(hi, cl, o.topFillColor);
        fill(cl, lo, o.bottomFillColor);
        const lw = this._lineWidth(hpr);
        this._strokePath(ctx, hi, o.upColor, lw);
        this._strokePath(ctx, lo, o.downColor, lw);
        this._strokePath(ctx, cl, o.lineColor, lw);
    }
}

export function createStyleRenderer(series: StyledSeries): StyleRenderer {
    const style: ChartStyleId = series.style;
    switch (style) {
        case 'bars': return new BarsRenderer(series);
        case 'hollow-candles': return new HollowCandlesRenderer(series);
        case 'columns': return new ColumnsRenderer(series);
        case 'high-low': return new HighLowRenderer(series);
        case 'baseline': return new BaselineRenderer(series);
        case 'step-line': return new StepLineRenderer(series);
        case 'line-markers': return new LineMarkersRenderer(series);
        case 'hlc-area': return new HlcAreaRenderer(series);
    }
}

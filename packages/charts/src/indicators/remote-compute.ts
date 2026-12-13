import { toEpochMs } from '../helpers/time';
import { BarData } from '../model/data';
import { t } from '../helpers/translations';
import { canvasSans } from '../helpers/fonts';

/**
 * Backend'de hesaplanan indikatörlerin ortak istemci tarafı.
 *
 * İndikatörün algoritması tarayıcı paketinde YOKTUR: hesap backend'de çalışır,
 * host sayfa `RemoteIndicators.defaultProvider` ile sonucu getirir, indikatör
 * sadece çizer. Backend giriş + üyelik ister: provider 401/403 için `status`
 * alanlı bir Error fırlatırsa indikatör boş kalmak yerine nedenini yazar.
 * Backend'in bilmediği sembol/timeframe için provider null döner: hiçbir şey çizilmez.
 */

export type RemoteIndicatorProvider = (
    indicatorId: string,
    symbol: string,
    exchange: string,
    timeframe: string,
    params: Record<string, unknown>,
    /** `end` = epoch ms (exclusive) while bar replay is active: only bars with open + tf <= end may be used. */
    options?: { end?: number; bars?: number[][]; chartSig?: string }
) => Promise<unknown | null>;

export class RemoteIndicators {
    static defaultProvider: RemoteIndicatorProvider | null = null;
    /**
     * The host provider can POST brick bars (`options.bars`, `[timeMs, o, h, l, c, v]`). While false, 'bars'-mode indicators
     * stay suspended on Renko / Line Break (see RemoteCompute brickMode).
     */
    static supportsBars = false;
}

/**
 * How a remote indicator behaves on Renko / Line Break:
 * 'bars' = the bricks are sent to the backend (needs RemoteIndicators.supportsBars), 'db' = computed from the DB bars as on a
 * time chart (results that do not depend on bar times), 'blocked' = suspended.
 */
export type RemoteBrickMode = 'bars' | 'db' | 'blocked';

export interface RemoteContext {
    symbol: string;
    timeframe: string;
    exchange?: string;
    /** Bar replay cursor (epoch ms, exclusive); undefined = live. Part of the request key. */
    end?: number;
    /** Chart-type signature of Renko / Line Break ('' / undefined on time charts) */
    chartSig?: string;
    /** Chart timeframe in ms (replay filter of the bricks' source bars) */
    tfMs?: number;
}

// Backend önbelleği 30 sn; aynı bağlam için bu süreden sık yeniden istenmez.
const REFRESH_MS = 30_000;
const DEBOUNCE_MS = 500;
// Replay (ctx.end set): at most one request in flight, leading throttle, latest context wins.
const REPLAY_THROTTLE_MS = 300;
/** Bars mode: newest closed bricks sent, and the minimum gap between two requests. */
const MAX_BRICKS_SENT = 5000;
const BARS_MIN_GAP_MS = 1000;

/** A brick bar as the indicators pass it (DerivedBar fields are optional here). */
export type RemoteBrick = BarData & { provisional?: boolean; srcTime?: number };

interface ClosedInfo {
    start: number;
    end: number;
    count: number;
    firstTime: number;
    lastTime: number;
    lastClose: number;
}

/**
 * Closed bricks = not provisional and (no replay end, or the source bar is closed by the cursor). Provisional bricks and
 * bricks past the replay cursor are always a suffix, so the closed ones are a prefix; the newest MAX_BRICKS_SENT are the window.
 */
function closedWindow(bars: ReadonlyArray<RemoteBrick>, end: number | undefined, tfMs: number): ClosedInfo | null {
    let hi = bars.length;
    while (hi > 0) {
        const b = bars[hi - 1];
        // unknown timeframe during replay (tfMs <= 0): nothing can be proven closed
        const closed = !b.provisional && (end === undefined || (tfMs > 0 && (b.srcTime ?? toEpochMs(b.time)) + tfMs <= end));
        if (closed) break;
        hi--;
    }
    if (hi === 0) return null;
    const start = Math.max(0, hi - MAX_BRICKS_SENT);
    return {
        start, end: hi, count: hi - start,
        firstTime: toEpochMs(bars[start].time),
        lastTime: toEpochMs(bars[hi - 1].time),
        lastClose: bars[hi - 1].close,
    };
}

/** The new window continues the previous request's window (same first brick, previous last closed brick at the same index). */
function continues(prev: ClosedInfo, bars: ReadonlyArray<RemoteBrick>, next: ClosedInfo): boolean {
    if (prev.count < MAX_BRICKS_SENT && next.start === 0) {
        return next.count >= prev.count
            && next.firstTime === prev.firstTime
            && toEpochMs(bars[next.start + prev.count - 1].time) === prev.lastTime;
    }
    // window already slides with the newest bricks: the previous last closed brick must still be inside it
    let lo = next.start;
    let hi = next.end - 1;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (toEpochMs(bars[mid].time) < prev.lastTime) lo = mid + 1;
        else hi = mid;
    }
    return next.count > 0 && toEpochMs(bars[lo].time) === prev.lastTime;
}

/** Sunucudan gelen `times` dizisini (ms) dizindeki yerine eşleyen tablo; panel indikatörleri için. */
export function timeIndexMap(times: number[]): Map<number, number> {
    const map = new Map<number, number>();
    for (let i = 0; i < times.length; i++) map.set(times[i], i);
    return map;
}

export class RemoteCompute<T> {
    private static _nextSlot = 0;
    /** Yetki reddi yazısının satırı: birden çok indikatör yazılarını üst üste bindirmesin. */
    readonly noticeSlot = RemoteCompute._nextSlot++ % 8;

    private _ctx: RemoteContext | null = null;
    private _token = 0;
    private _inFlightKey: string | null = null;
    private _lastKey = '';
    private _lastAt = 0;
    private _timer: ReturnType<typeof setTimeout> | null = null;
    private _denied: 401 | 403 | null = null;
    private _params: Record<string, unknown> = {};
    private _onDone: (() => void) | null = null;
    private _queued = false;
    /** request() arrived before any context existed; fired by the first setContext(). */
    private _pendingNoCtx = false;
    /** Bricks of the latest request() (bars mode). */
    private _bars: ReadonlyArray<RemoteBrick> | null = null;
    /** Window of the last request sent (continuation baseline). */
    private _sentInfo: ClosedInfo | null = null;
    private _lastReqAt = 0;
    /** Bars mode failure back-off: next allowed request time and the current delay (5 s doubling to 60 s, reset on success). */
    private _retryAt = 0;
    private _retryDelay = 0;
    /** Baseline before the request in flight, restored when that request fails (the old result stays displayed). */
    private _prevSentInfo: ClosedInfo | null = null;

    constructor(
        private readonly _indicatorId: string,
        /** Yeni ham sonuç geldiğinde (ya da bağlam değişip sonuç silindiğinde: null). */
        private readonly _onResult: (raw: T | null) => void,
        /** Behaviour on Renko / Line Break (see RemoteBrickMode). */
        private readonly _brickMode: RemoteBrickMode = 'blocked'
    ) {}

    get brickMode(): RemoteBrickMode {
        return this._brickMode;
    }

    /** True when the owning indicator must be suspended on Renko / Line Break (Indicator.requiresTimeBars). */
    get blocksBricks(): boolean {
        return this._brickMode === 'blocked' || (this._brickMode === 'bars' && !RemoteIndicators.supportsBars);
    }

    private _onBrickChart(): boolean {
        return !!this._ctx?.chartSig;
    }

    /** Bricks are sent to the backend (instead of the backend reading its own DB bars). */
    private _barsActive(): boolean {
        return this._onBrickChart() && this._brickMode === 'bars' && RemoteIndicators.supportsBars;
    }

    get denied(): 401 | 403 | null {
        return this._denied;
    }

    /** chart-widget her veri güncellemesinden önce çağırır. */
    setContext(ctx: RemoteContext): void {
        const changed =
            !this._ctx ||
            this._ctx.symbol !== ctx.symbol ||
            this._ctx.timeframe !== ctx.timeframe ||
            (this._ctx.exchange ?? '') !== (ctx.exchange ?? '') ||
            // entering / leaving replay clears the result (live result holds future data);
            // moving the replay cursor does NOT (old result stays until the new one lands)
            (this._ctx.chartSig ?? '') !== (ctx.chartSig ?? '') ||
            (this._ctx.end === undefined) !== (ctx.end === undefined) ||
            // cursor moved backwards: a result computed for a later end holds future data
            (this._ctx.end !== undefined && ctx.end !== undefined && ctx.end < this._ctx.end);
        this._ctx = ctx;
        if (changed) {
            // Eski sembolün/timeframe'in sonucu yenisinin üstünde çizilmesin.
            this._lastKey = '';
            this._denied = null;
            this._token++;
            this._inFlightKey = null;
            this._queued = false;
            this._sentInfo = null;
            this._retryAt = 0;
            this._retryDelay = 0;
            this._onResult(null);
        }
        if (this._pendingNoCtx && this._onDone) {
            this._pendingNoCtx = false;
            this.request(this._params, this._onDone, this._bars ?? undefined);
        }
    }

    /** Hesap parametreleri (yalnızca algoritmayı etkileyenler) ile sonucu ister; debounce'lu. */
    request(params: Record<string, unknown>, onDone: () => void, bars?: ReadonlyArray<RemoteBrick>): void {
        this._params = params;
        this._onDone = onDone;
        this._bars = bars ?? null;
        if (!this._ctx) {
            // Context not known yet (indicator calculated before chart-widget pushed it): remember and fire on setContext().
            this._pendingNoCtx = true;
            return;
        }
        if (this._barsActive()) {
            this._checkContinuation(this._ctx);
            if (this._timer !== null) clearTimeout(this._timer);
            this._timer = setTimeout(() => this._fire(), DEBOUNCE_MS);
            return;
        }
        if (this._ctx.end !== undefined) {
            // Replay: throttle instead of trailing debounce (a debounce would never fire at 10x speed).
            if (this._timer === null) this._timer = setTimeout(() => this._fire(), REPLAY_THROTTLE_MS);
            return;
        }
        if (this._timer !== null) clearTimeout(this._timer);
        this._timer = setTimeout(() => this._fire(), DEBOUNCE_MS);
    }

    /** Bars mode: the bricks no longer continue the last request (rebuilt / reset series): drop the result now. */
    private _checkContinuation(ctx: RemoteContext): void {
        const prev = this._sentInfo;
        if (!prev) return;
        const bars = this._bars;
        const next = bars ? closedWindow(bars, ctx.end, ctx.tfMs ?? 0) : null;
        if (bars && next && continues(prev, bars, next)) return;
        this._sentInfo = null;
        this._lastKey = '';
        this._token++;
        this._inFlightKey = null;
        this._queued = false;
        this._onResult(null);
    }

    private _fireBars(ctx: RemoteContext, params: Record<string, unknown>, onDone: () => void): void {
        const bars = this._bars;
        const info = bars ? closedWindow(bars, ctx.end, ctx.tfMs ?? 0) : null;
        if (!bars || !info || info.count < 3) return;
        const key = `${ctx.chartSig}|${info.count}|${info.firstTime}|${info.lastTime}|${info.lastClose}|${JSON.stringify(params)}`;
        if (this._inFlightKey !== null) {
            // at most one in flight: the latest context runs once more when it finishes
            if (this._inFlightKey !== key) this._queued = true;
            return;
        }
        if (this._lastKey === key) return; // no periodic refresh: the bricks are the whole input
        const wait = Math.max(BARS_MIN_GAP_MS - (Date.now() - this._lastReqAt), this._retryAt - Date.now());
        if (wait > 0) {
            if (this._timer === null) this._timer = setTimeout(() => this._fire(), wait);
            return;
        }
        const payload: number[][] = [];
        for (let i = info.start; i < info.end; i++) {
            const b = bars[i];
            payload.push([toEpochMs(b.time), b.open, b.high, b.low, b.close, b.volume ?? 0]);
        }
        this._prevSentInfo = this._sentInfo;
        this._sentInfo = info;
        void this._fetch(key, ctx, params, onDone, { bars: payload, chartSig: ctx.chartSig });
    }

    private _fire(): void {
        this._timer = null;
        const ctx = this._ctx;
        const onDone = this._onDone;
        if (!ctx || !onDone) return;
        const params = this._params;
        if (this._onBrickChart() && this._brickMode !== 'db') {
            // blocked (or 'bars' without host support): suspended; 'bars' with support sends the bricks
            if (this._barsActive()) this._fireBars(ctx, params, onDone);
            return;
        }
        const key = `${ctx.symbol}|${ctx.exchange ?? ''}|${ctx.timeframe}|${JSON.stringify(params)}|${ctx.end ?? ''}`;
        if (ctx.end !== undefined && this._inFlightKey !== null) {
            // at most one in flight during replay: run once more (latest context) when it finishes
            this._queued = true;
            return;
        }
        if (this._inFlightKey === key) return;
        if (this._lastKey === key && Date.now() - this._lastAt < REFRESH_MS) return;
        void this._fetch(key, ctx, params, onDone);
    }

    destroy(): void {
        if (this._timer !== null) clearTimeout(this._timer);
        this._timer = null;
        this._queued = false;
        this._pendingNoCtx = false;
        this._token++;
    }

    private async _fetch(
        key: string, ctx: RemoteContext, params: Record<string, unknown>, onDone: () => void,
        brickBody?: { bars: number[][]; chartSig?: string }
    ): Promise<void> {
        const token = ++this._token;
        this._inFlightKey = key;
        this._lastReqAt = Date.now();
        let raw: T | null = null;
        let denied: 401 | 403 | null = null;
        let failed = false;
        try {
            const provider = RemoteIndicators.defaultProvider;
            if (provider) {
                raw = (await provider(this._indicatorId, ctx.symbol, ctx.exchange ?? '', ctx.timeframe, params, brickBody ? { end: ctx.end, ...brickBody } : { end: ctx.end })) as T | null;
            }
        } catch (error) {
            const status = (error as { status?: number } | null)?.status;
            if (status === 401 || status === 403) denied = status;
            else {
                console.warn(`RemoteCompute(${this._indicatorId}): backend data could not be fetched`, error);
                failed = !!brickBody; // bars mode: keep the previous result and retry later
            }
        } finally {
            if (token === this._token) this._inFlightKey = null;
        }
        // Bağlam değişmişse (yeni istek başladı) eski istek sonucu yenisini ezmesin.
        if (token !== this._token) {
            this._drainQueue();
            return;
        }
        if (failed) {
            this._sentInfo = this._prevSentInfo;
            this._retryDelay = this._retryDelay === 0 ? 5000 : Math.min(this._retryDelay * 2, 60_000);
            this._retryAt = Date.now() + this._retryDelay;
            this._drainQueue();
            if (this._timer === null) this._timer = setTimeout(() => this._fire(), this._retryDelay);
            return;
        }
        if (brickBody) { this._retryAt = 0; this._retryDelay = 0; }
        this._denied = denied;
        this._lastKey = key;
        this._lastAt = Date.now();
        this._onResult(raw);
        onDone();
        this._drainQueue();
    }

    private _drainQueue(): void {
        if (!this._queued) return;
        this._queued = false;
        if (this._timer === null) this._timer = setTimeout(() => this._fire(), 0);
    }
}

/**
 * Panel başlığı için varsayılan değer indeksi: istenen indeks yoksa son GEÇERLİ noktayı verir.
 * Oluşan (henüz kapanmamış) son mum sunucu verisinde olmadığından en son nokta boştur.
 */
export function legendIndex(points: ReadonlyArray<{ value: number }>, index?: number): number {
    if (index !== undefined && index >= 0 && index < points.length) return index;
    for (let i = points.length - 1; i >= 0; i--) {
        if (!Number.isNaN(points[i].value)) return i;
    }
    return points.length - 1;
}

export function barTimeMs(bar: BarData): number {
    return toEpochMs(bar.time);
}

/**
 * `timeMs`'e karşılık gelen mum index'i (sourceData zamana göre artan): tam
 * eşleşme ya da sonraki en yakın mum. Tüm mumlardan önceyse -1 döner (çizilmez).
 */
export function barIndexAtTime(data: BarData[], timeMs: number): number {
    if (data.length === 0 || barTimeMs(data[0]) > timeMs) return -1;
    let lo = 0;
    let hi = data.length - 1;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (barTimeMs(data[mid]) < timeMs) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

/** Panel indikatörleri için: açıklama (legend) satırında gösterilecek yetki reddi metni (yoksa null). */
export function accessNoticeText(
    remote: { readonly denied: 401 | 403 | null },
    indicatorName: string
): string | null {
    if (remote.denied === null) return null;
    const message = remote.denied === 401 ? t('Sign in to use this indicator') : t('This indicator requires a Premium membership');
    return `${indicatorName}: ${message}`;
}

/** Yetki reddedilince grafikte nedeni gösteren kısa yazı (indikatör başına ayrı satır). */
export function drawAccessNotice(
    ctx: CanvasRenderingContext2D,
    hpr: number,
    vpr: number,
    remote: { readonly denied: 401 | 403 | null; readonly noticeSlot: number },
    indicatorName: string,
    color: string = '#FF5252'
): void {
    const denied = remote.denied;
    if (denied === null) return;
    ctx.save();
    ctx.font = `${12 * vpr}px ${canvasSans()}`;
    ctx.textBaseline = 'middle';
    ctx.fillStyle = color;
    const message = denied === 401 ? t('Sign in to use this indicator') : t('This indicator requires a Premium membership');
    ctx.fillText(`${indicatorName}: ${message}`, 70 * hpr, (120 + 16 * remote.noticeSlot) * vpr);
    ctx.restore();
}

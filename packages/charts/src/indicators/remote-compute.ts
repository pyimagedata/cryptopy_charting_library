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
    options?: { end?: number }
) => Promise<unknown | null>;

export class RemoteIndicators {
    static defaultProvider: RemoteIndicatorProvider | null = null;
}

export interface RemoteContext {
    symbol: string;
    timeframe: string;
    exchange?: string;
    /** Bar replay cursor (epoch ms, exclusive); undefined = live. Part of the request key. */
    end?: number;
}

// Backend önbelleği 30 sn; aynı bağlam için bu süreden sık yeniden istenmez.
const REFRESH_MS = 30_000;
const DEBOUNCE_MS = 500;
// Replay (ctx.end set): at most one request in flight, leading throttle, latest context wins.
const REPLAY_THROTTLE_MS = 300;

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

    constructor(
        private readonly _indicatorId: string,
        /** Yeni ham sonuç geldiğinde (ya da bağlam değişip sonuç silindiğinde: null). */
        private readonly _onResult: (raw: T | null) => void
    ) {}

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
            this._onResult(null);
        }
        if (this._pendingNoCtx && this._onDone) {
            this._pendingNoCtx = false;
            this.request(this._params, this._onDone);
        }
    }

    /** Hesap parametreleri (yalnızca algoritmayı etkileyenler) ile sonucu ister; debounce'lu. */
    request(params: Record<string, unknown>, onDone: () => void): void {
        this._params = params;
        this._onDone = onDone;
        if (!this._ctx) {
            // Context not known yet (indicator calculated before chart-widget pushed it): remember and fire on setContext().
            this._pendingNoCtx = true;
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

    private _fire(): void {
        this._timer = null;
        const ctx = this._ctx;
        const onDone = this._onDone;
        if (!ctx || !onDone) return;
        const params = this._params;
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

    private async _fetch(key: string, ctx: RemoteContext, params: Record<string, unknown>, onDone: () => void): Promise<void> {
        const token = ++this._token;
        this._inFlightKey = key;
        let raw: T | null = null;
        let denied: 401 | 403 | null = null;
        try {
            const provider = RemoteIndicators.defaultProvider;
            if (provider) {
                raw = (await provider(this._indicatorId, ctx.symbol, ctx.exchange ?? '', ctx.timeframe, params, { end: ctx.end })) as T | null;
            }
        } catch (error) {
            const status = (error as { status?: number } | null)?.status;
            if (status === 401 || status === 403) denied = status;
            else console.warn(`RemoteCompute(${this._indicatorId}): backend data could not be fetched`, error);
        } finally {
            if (token === this._token) this._inFlightKey = null;
        }
        // Bağlam değişmişse (yeni istek başladı) eski istek sonucu yenisini ezmesin.
        if (token !== this._token) {
            this._drainQueue();
            return;
        }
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

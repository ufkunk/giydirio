// Oturumlu API istemcisi (sözleşme 1.1-1.3, 1.7). Her `/api/v1` isteğinde `X-App-Version`
// gönderilir. Oturumlu isteklerde `Authorization: Bearer`. Hata gövdesi `{ error: { code,
// message, details } }`.
//
// - `401` (oturumlu istekte): jeton silinir, süren bütün oturumlu istekler iptal edilir
//   (session.handleUnauthorized). Jeton yokken oturumlu istek ağa hiç çıkmaz: IP sınırına
//   girmesin (sözleşme 1.2 gerekçesi).
// - Oturum istek yoldayken bittiyse geç gelen yanıt çağırana verilmez (iptal gibi biter): silinen
//   önbelleği geri yazmasın (S-300).
// - `426`: "Güncelle" ekranı açılır (updateGate).
// - Yanıt gövdesi şemayla katı doğrulanmaz: sözleşme 1.1 "istemci bilinmeyen alanları yok sayar"
//   (contract'taki `strictObject` yanıt şemaları sunucu testleri içindir).
//
// Hata kaydı (17.1) bu istemciyi KULLANMAZ; ayrı `fetch`'tir (clientErrors.ts).
import { API_PREFIX } from '@kombin/contract';
import { API_URL, APP_VERSION } from '../config.ts';
import {
  getSessionToken,
  handleUnauthorized,
  onSignedOut,
  onUnauthorized,
} from '../session/session.ts';
import { ApiError, NetworkError, fallbackError } from './errors.ts';
import { markUpdateRequired } from './updateGate.ts';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface ApiRequestOptions {
  method?: HttpMethod;
  /** JSON gövde. "Gövde yok" uçlarında verilmez (sözleşme 1.5). */
  body?: unknown;
  /**
   * Çok parçalı gövde (8.1 fotoğraf yükleme). `Content-Type` verilmez; sınır (boundary) dizesini
   * `fetch` kendisi yazar. `body` ile birlikte verilmez.
   */
  formData?: FormData;
  /** Varsayılan `true`. Oturumsuz uçlarda (`/meta`, `/auth/*`) `false`. */
  auth?: boolean;
  /** Ek başlıklar (`X-Install-Id`, `Idempotency-Key`; yalnız ilgili uçlarda). */
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** İstek süre sınırı (ms); varsayılan `DEFAULT_TIMEOUT_MS`. */
  timeoutMs?: number;
  /**
   * Yalnız `POST /auth/logout` ve 6.7 hesap silme: çıkışın yerel temizliği ve başka bir isteğin
   * `401`'i bu isteği iptal etmez.
   */
  keepOnSignOut?: boolean;
}

export const DEFAULT_TIMEOUT_MS = 15_000;

function sessionEndedError(): Error {
  const error = new Error('Oturum istek sürerken bitti.');
  error.name = 'AbortError';
  return error;
}

/**
 * Süren oturumlu istekler (sorgu ve mutation): ilk `401`'de ve çıkışta hepsi iptal edilir
 * (M1 küçüğü: çıkıştan sonra eski oturumun yazma isteği sürmesin, sonucu yeni oturuma düşmesin).
 * Çıkış isteğinin kendisi (`keepOnSignOut`) bu kümeye girmez.
 */
const inFlightAuthed = new Set<AbortController>();

function abortAuthedRequests(): void {
  for (const controller of inFlightAuthed) controller.abort();
  inFlightAuthed.clear();
}

onUnauthorized(abortAuthedRequests);
onSignedOut(abortAuthedRequests);

/**
 * `403 LEGAL_ACCEPTANCE_REQUIRED` (sözleşme 1.4): sözleşme sürümü oturum açıkken değişti. Kök
 * yerleşim `me`'yi yeniden çeker; S-05 ekranı `GET /me`'ye göre açılır (6.1, hâl tahmin edilmez).
 */
const legalRequiredListeners = new Set<() => void>();

export function onLegalAcceptanceRequired(listener: () => void): () => void {
  legalRequiredListeners.add(listener);
  return () => legalRequiredListeners.delete(listener);
}

/** Yalnız testler için: süren oturumlu istek sayısı. */
export function inFlightAuthedCountForTests(): number {
  return inFlightAuthed.size;
}

function parseRetryAfter(value: string | null): number | null {
  if (value === null) return null;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function toApiError(response: Response): Promise<ApiError> {
  const retryAfterSeconds = parseRetryAfter(response.headers.get('retry-after'));
  const body: unknown = await response.json().catch(() => null);
  const error = isRecord(body) ? body.error : undefined;
  if (isRecord(error) && typeof error.code === 'string' && typeof error.message === 'string') {
    return new ApiError({
      status: response.status,
      code: error.code,
      message: error.message,
      details: isRecord(error.details) ? error.details : undefined,
      retryAfterSeconds,
    });
  }
  const fallback = fallbackError(response.status);
  return new ApiError({
    status: response.status,
    code: fallback.code,
    message: fallback.message,
    retryAfterSeconds,
  });
}

function linkSignals(outer: AbortSignal | undefined, inner: AbortController): () => void {
  if (!outer) return () => undefined;
  if (outer.aborted) {
    inner.abort();
    return () => undefined;
  }
  const onAbort = () => inner.abort();
  outer.addEventListener('abort', onAbort);
  return () => outer.removeEventListener('abort', onAbort);
}

/** `path` `/api/v1`'e görelidir: `apiRequest('/me')` → `GET <API_URL>/api/v1/me`. */
export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  return (await apiRequestWithStatus<T>(path, options)).data;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const HTTP_DATE = /^[A-Z][a-z]{2}, (\d{2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/;

/**
 * HTTP `Date` başlığı → ms. YALNIZ IMF-fixdate okunur (RFC 9110 5.6.7: `Wed, 18 Dec 2026
 * 08:00:00 GMT`; Fastify/Node'un gönderdiği biçim). RFC 9110'un kabul ettiği eski biçimler
 * (RFC 850, asctime) ve her türlü başka biçim bilerek `null` döner: 12.1 K1'de `null` güvenli
 * yöndür (P-10 açılmaz). Motorun `Date.parse` desteğine güvenilmez (Hermes).
 */
export function parseHttpDate(value: string | null): number | null {
  if (value === null) return null;
  const match = HTTP_DATE.exec(value.trim());
  if (!match) return null;
  const [, day, monthName, year, hours, minutes, seconds] = match;
  const month = MONTHS.indexOf(monthName ?? '');
  if (month < 0) return null;
  const ms = Date.UTC(
    Number(year),
    month,
    Number(day),
    Number(hours),
    Number(minutes),
    Number(seconds),
  );
  // Taşan değerler (ör. 31 Feb, 25:00) Date.UTC'de kayar; geri çevrilince aynı gün değilse bozuk.
  const check = new Date(ms);
  if (
    !Number.isFinite(ms) ||
    check.getUTCDate() !== Number(day) ||
    check.getUTCMonth() !== month ||
    check.getUTCHours() !== Number(hours) ||
    check.getUTCMinutes() !== Number(minutes) ||
    check.getUTCSeconds() !== Number(seconds)
  ) {
    return null;
  }
  return ms;
}

export interface ApiResponseWithStatus<T> {
  status: number;
  data: T;
  /** Yanıtın `Date` başlığı (ms); yoksa veya okunamıyorsa `null` (12.1 K1). */
  serverDate: number | null;
  /**
   * Yanıt başlıklarının alındığı yerel an, tekdüze saatle (`performance.now()`; telefon saati
   * değişince kaymaz). Yalnız aynı saatle alınmış başka bir anla farkı anlamlıdır (12.1 K1).
   */
  receivedAt: number;
}

/**
 * `apiRequest` ile aynı, başarılı yanıtın durum kodunu da verir (ör. 12.1 "Bunu giydim": `201` yeni
 * kayıt, `200` aynı gün aynı kombinin mevcut kaydı) ve `Date` başlığını (12.1 K1).
 */
export async function apiRequestWithStatus<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<ApiResponseWithStatus<T>> {
  const {
    method = 'GET',
    body,
    formData,
    auth = true,
    headers: extraHeaders,
    signal,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    keepOnSignOut = false,
  } = options;

  const token = auth ? getSessionToken() : null;
  if (auth && token === null) {
    // Oturum yok: ağa çıkmadan oturumsuz say (TanStack Query yeniden denemez).
    throw fallbackError(401);
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-App-Version': APP_VERSION,
    ...extraHeaders,
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token !== null) headers.Authorization = `Bearer ${token}`;

  const controller = new AbortController();
  const unlink = linkSignals(signal, controller);
  if (auth && !keepOnSignOut) inFlightAuthed.add(controller);
  // Süre sınırı (Kugisaki M1 bulgu 2): yanıt başlığı ve gövdesi dahil; dolunca NetworkError.
  // AbortSignal.timeout her RN sürümünde yok; AbortController + setTimeout kullanılır.
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    let response: Response;
    try {
      response = await fetch(`${API_URL}${API_PREFIX}${path}`, {
        method,
        headers,
        body: formData ?? (body === undefined ? undefined : JSON.stringify(body)),
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted && !timedOut) throw error;
      throw new NetworkError();
    } finally {
      unlink();
    }
    const receivedAt = performance.now();
    const serverDate = parseHttpDate(response.headers.get('date'));

    if (response.status === 426) {
      markUpdateRequired();
      throw await toApiError(response);
    }
    if (response.status === 401 && auth) {
      handleUnauthorized(token);
      throw await toApiError(response);
    }
    const checkSession = () => {
      if (auth && !keepOnSignOut && getSessionToken() !== token) throw sessionEndedError();
    };
    checkSession();
    if (!response.ok) {
      const error = await toApiError(response);
      if (auth && error.status === 403 && error.code === 'LEGAL_ACCEPTANCE_REQUIRED') {
        for (const listener of legalRequiredListeners) listener();
      }
      throw error;
    }
    if (response.status === 204) {
      return { status: 204, data: undefined as T, serverDate, receivedAt };
    }

    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      if (controller.signal.aborted && !timedOut) throw error;
      throw new NetworkError();
    }
    checkSession();
    return {
      status: response.status,
      data: (text === '' ? undefined : JSON.parse(text)) as T,
      serverDate,
      receivedAt,
    };
  } finally {
    clearTimeout(timer);
    inFlightAuthed.delete(controller);
  }
}

// Yakalanmamış JavaScript hatalarını kendi API'mize gönderir: `POST /api/v1/client-errors`
// (mimari 8.4, sözleşme 17.1). Üçüncü taraf çökme aracı yoktur.
//
// - Oturumlu istemci (api/client.ts) KULLANILMAZ: ayrı `fetch`, `Authorization` ve
//   `X-Install-Id` gönderilmez. Kullanıcı kimliği, e-posta, konum, fotoğraf, kurulum kimliği ve
//   avatar kimliği/adı gövdeye girmez (maskeleme mask.ts).
// - Gövde en çok 8 KB (BODY_LIMITS); aşarsa yığın izi kısaltılır.
// - `429` alınca bu çalıştırmada gönderim durur. Aynı ekranda aynı mesaj bir kez gönderilir; çalıştırma başına
//   en çok `MAX_REPORTS_PER_RUN` kayıt (sunucu sınırı IP başına saatte 20).
// - Gönderim hatası yutulur: hata göndericisi yeni hata üretmez.
import { Platform } from 'react-native';
import { API_PREFIX, BODY_LIMITS, FIELD_LIMITS, type ClientErrorRequest } from '@kombin/contract';
import { API_URL, APP_VERSION } from '../config.ts';
import { maskMessage, maskStack, toScreenName, truncateCodePoints } from './mask.ts';

export const MAX_REPORTS_PER_RUN = 10;
const L = FIELD_LIMITS.clientError;

let disabled = false;
let sentCount = 0;
const seen = new Set<string>();
let currentSegments: readonly string[] = [];

/** Kök yerleşim her gezinmede rota şablonunu bildirir (expo-router `useSegments`). */
export function setCurrentRouteSegments(segments: readonly string[]): void {
  currentSegments = segments;
}

export function osVersionLabel(): string {
  const os = Platform.OS === 'ios' ? 'iOS' : Platform.OS === 'android' ? 'Android' : Platform.OS;
  return truncateCodePoints(`${os} ${String(Platform.Version)}`, L.osVersion.max);
}

function utf8Length(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

function describe(error: unknown): { message: string; stack: string } {
  if (error instanceof Error) {
    const message = error.message.trim() === '' ? error.name : `${error.name}: ${error.message}`;
    return { message, stack: error.stack ?? '' };
  }
  return { message: typeof error === 'string' ? error : 'Bilinmeyen hata', stack: '' };
}

/** Gönderilecek gövde (maskelenmiş, sınırlara uygun). Testler doğrudan denetler. */
export function buildClientErrorBody(
  error: unknown,
  segments: readonly string[] = currentSegments,
): ClientErrorRequest {
  const raw = describe(error);
  const message = maskMessage(raw.message) || 'Bilinmeyen hata';
  const body: ClientErrorRequest = {
    message,
    stack: maskStack(raw.stack),
    appVersion: APP_VERSION,
    osVersion: osVersionLabel(),
    screen: toScreenName(segments),
  };
  // 8 KB sınırı: yığın izini kısaltarak sığdır.
  let stackMax: number = L.stack.max;
  while (utf8Length(JSON.stringify(body)) > BODY_LIMITS.clientErrorBytes && stackMax > 0) {
    stackMax = Math.floor(stackMax / 2);
    body.stack = maskStack(raw.stack, stackMax);
  }
  return body;
}

export async function reportClientError(error: unknown): Promise<void> {
  if (disabled || sentCount >= MAX_REPORTS_PER_RUN) return;
  let body: ClientErrorRequest;
  try {
    body = buildClientErrorBody(error);
  } catch {
    return;
  }
  // Aynı ekranda aynı mesaj bir kez (döngüdeki hata kotayı tüketmesin).
  const key = `${body.screen}\n${body.message}`;
  if (seen.has(key)) return;
  seen.add(key);
  sentCount += 1;
  try {
    const response = await fetch(`${API_URL}${API_PREFIX}/client-errors`, {
      method: 'POST',
      // Yalnız bu başlıklar: Authorization ve X-Install-Id YOK (17.1).
      headers: { 'Content-Type': 'application/json', 'X-App-Version': APP_VERSION },
      body: JSON.stringify(body),
    });
    if (response.status === 429) disabled = true;
  } catch {
    // Bağlantı yok: kayıt kaybolur (kuyruk yok, mimari 8.4 kapsamı dışında).
  }
}

interface ErrorUtilsLike {
  getGlobalHandler(): (error: unknown, isFatal?: boolean) => void;
  setGlobalHandler(handler: (error: unknown, isFatal?: boolean) => void): void;
}

/** React Native'in genel hata yakalayıcısına bağlanır; önceki yakalayıcı da çalışır. */
export function installGlobalErrorHandler(
  errorUtils: ErrorUtilsLike | undefined = (globalThis as { ErrorUtils?: ErrorUtilsLike })
    .ErrorUtils,
): void {
  if (!errorUtils) return;
  const previous = errorUtils.getGlobalHandler();
  errorUtils.setGlobalHandler((error, isFatal) => {
    void reportClientError(error);
    previous(error, isFatal);
  });
}

interface HermesLike {
  enablePromiseRejectionTracker?: (options: {
    allRejections: boolean;
    onUnhandled: (id: number, rejection: unknown) => void;
    onHandled: (id: number) => void;
  }) => void;
}

/**
 * Yakalanmamış Promise redleri (Kugisaki M1 bulgu 11). Hermes'in red izleyicisine bağlanır.
 * Geliştirmede React Native kendi izleyicisini (LogBox uyarısı) kurar; onu ezmemek için yalnız
 * üretim paketinde kurulur. Hermes yoksa (ör. testler) hiçbir şey yapılmaz.
 */
export function installUnhandledRejectionHandler(
  hermes: HermesLike | undefined = (globalThis as { HermesInternal?: HermesLike }).HermesInternal,
  enabled: boolean = typeof __DEV__ === 'boolean' ? !__DEV__ : false,
): boolean {
  if (!enabled || typeof hermes?.enablePromiseRejectionTracker !== 'function') return false;
  hermes.enablePromiseRejectionTracker({
    allRejections: true,
    onUnhandled: (_id, rejection) => {
      void reportClientError(rejection);
    },
    onHandled: () => undefined,
  });
  return true;
}

/** Yalnız testler için. */
export function resetClientErrorsForTests(): void {
  disabled = false;
  sentCount = 0;
  seen.clear();
  currentSegments = [];
}

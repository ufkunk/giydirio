// Sunucu komutlarında standart girdiden metin okuma (K10, deploy.md 12.3: konteyner kökü salt okunur,
// sunucu klasörü bağlanmaz; dosya `docker compose run --rm --no-deps -T kombin-api ... < dosya` ile
// verilir). `-T` konteynerde terminal açmaz: `< dosya` unutulursa `isTTY` boştur, aşağıdaki terminal
// denetimi tutmaz ve komut girdi bekler (Ctrl+C).
import type { Readable } from 'node:stream';

/** Yasaklı kelime listesi için üst sınır (satır başına en çok ~80 bayt × ~13.000 terim). */
export const STDIN_MAX_BYTES = 1024 * 1024;

export class StdinError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StdinError';
  }
}

/**
 * Akışı sonuna kadar katı UTF-8 metin olarak okur (`decodeUtf8Strict`). Akış bir terminalse (yönlendirme yok) beklemeden hata
 * verir; komut sessizce asılı kalmasın. `maxBytes` aşılırsa okuma kesilir ve hata verir.
 */
export async function readStdinText(
  stream: Readable & { isTTY?: boolean } = process.stdin,
  maxBytes = STDIN_MAX_BYTES,
): Promise<string> {
  if (stream.isTTY) {
    throw new StdinError('Standart girdi yönlendirilmemiş (ör. `... import - < dosya`)');
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : (chunk as Buffer);
    total += buf.length;
    if (total > maxBytes) {
      stream.destroy();
      throw new StdinError(`Standart girdi ${maxBytes} baytı aşıyor`);
    }
    chunks.push(buf);
  }
  return decodeUtf8Strict(Buffer.concat(chunks));
}

/** UTF-8 BOM (Windows'ta kaydedilmiş dosya); ilk terimi bozmasın diye atılır. */
export const UTF8_BOM = String.fromCharCode(0xfeff);

/**
 * Baytları katı UTF-8 olarak çözer (Kugisaki K10 Ö-3): bozuk dizi `U+FFFD`'ye çevrilip sessizce
 * yanlış terim kaydetmek yerine hata verir. Baştaki BOM atılır.
 */
export function decodeUtf8Strict(bytes: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new StdinError('Girdi geçerli UTF-8 değil (dosyayı UTF-8 olarak kaydedin)');
  }
  return text.startsWith(UTF8_BOM) ? text.slice(1) : text;
}

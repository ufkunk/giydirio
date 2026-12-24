// Dosyalı uçların gövde okuyucusu (sözleşme 1.5, 8.1 adım 7, 8.10 adım 6). Fastify'ın gövde
// ayrıştırıcısı bu uçlarda kapalıdır; gövde ancak uç sınır ve kota denetimlerini bitirdikten sonra
// burada okunur. Dosya doğrudan hedef yola akıtılır; okunan bayt sayılır (saatlik bayt iadesi).
//
// Akışın kesilmesi ("akış kesilir", 8.1 adım 7, 8.10 adım 6): gövde `maxBodyBytes`'ı ya da dosya
// `maxFileBytes`'ı aşınca okuma hemen durur (istekten ayrılır ve duraklatılır), dosya yazımı sonlanır
// ve sonuç beklemeden `tooLarge` döner. Parçalı aktarımda (`Content-Length` yok) da gövdenin sonu
// beklenmez. Okunmayan gövde yanıttan sonra bağlantıyla birlikte kapanır (routes/wardrobe.ts onSend).
// Zaman aşımı (8.10 rev. 1.8.1, Ö-1): `idleMs` boyunca veri gelmezse ya da okuma `totalMs`'i aşarsa
// sonuç `aborted` (yarıda kesilen gövde: durum değişmez, yanıt yazılmaz).
import { createWriteStream } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import busboy from 'busboy';

export interface BodyTimeouts {
  /** Veri gelmeden geçebilecek en uzun süre (ms). */
  idleMs: number;
  /** Gövdenin tamamının okunması için üst sınır (ms). */
  totalMs: number;
}

export interface MultipartSpec {
  /** Kabul edilen tek dosya parçasının adı. */
  fileField: string;
  /** Dosyadan önce gelebilecek metin parçaları. */
  textFields: readonly string[];
  /** Dosya üst sınırı (bayt); aşılırsa `tooLarge`. */
  maxFileBytes: number;
  /** Metin parçaları toplamı (bayt). */
  maxTextBytes: number;
  /** Gövdeden okunacak en çok bayt (ayrılan miktar); aşılırsa `tooLarge`. */
  maxBodyBytes: number;
  /** Dosyanın yazılacağı yol. */
  destination: string;
  /** Gövde okuma zaman aşımları. */
  timeouts: BodyTimeouts;
}

export type MultipartOutcome =
  | {
      kind: 'ok';
      fields: Record<string, string>;
      file: { bytes: number; head: Buffer } | null;
    }
  /** Dosya `maxFileBytes`'ı ya da gövde `maxBodyBytes`'ı aştı (akış kesildi). */
  | { kind: 'tooLarge' }
  /** Biçim hatası: bilinmeyen/fazla parça, metin dosyadan sonra, bozuk multipart. */
  | { kind: 'invalid'; path: string }
  /** Gövde tamamlanmadan bitti (istemci iptali, bağlantı kopması, okuma zaman aşımı). */
  | { kind: 'aborted' }
  /**
   * Geçici dosya yazılamadı (`ENOSPC`, `EACCES`, `EMFILE` ...; Kugisaki K5 K-2). İstemcinin suçu
   * değildir: çağıran `500 INTERNAL_ERROR` döner ve hata kodunu loglar. Akış kesilir.
   */
  | { kind: 'systemError'; code: string };

/** Biçim hatasında `details.fields[].path`'e yazılacak ad (K5 K-3): istemcinin ham parça adı yazılmaz. */
export const UNKNOWN_PART_PATH = 'unknownPart';

/** `fs`/işletim sistemi hata kodu (`ENOSPC` gibi); akış ve busboy hataları (`ERR_*`) değildir. */
function fsErrorCode(err: unknown): string | null {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^E[A-Z]+$/.test(code) ? code : null;
}

export function isMultipart(contentType: string | undefined): boolean {
  return typeof contentType === 'string' && /^multipart\/form-data\s*;/i.test(contentType);
}

const HEAD_BYTES = 64;

/**
 * Gövdeyi okur. Sonuç ne olursa olsun `bytesRead` (istekten okunan ham bayt) döner; dosya yalnız
 * `ok` sonucunda hedefte kalır (diğerlerinde çağıran siler). Sonuç, dosya yazımı kapandıktan sonra
 * döner (çağıranın silmesi yarışa girmesin).
 */
export function readMultipart(
  req: IncomingMessage,
  spec: MultipartSpec,
): Promise<{ outcome: MultipartOutcome; bytesRead: number }> {
  // Bağlantı, uç gövdeyi okumaya gelmeden kapandıysa (sınır denetimleri sürerken istemci gitti).
  if (req.destroyed || (req as { aborted?: boolean }).aborted === true) {
    return Promise.resolve({ outcome: { kind: 'aborted' }, bytesRead: 0 });
  }

  return new Promise((resolve) => {
    let bytesRead = 0;
    let settled = false;
    let ended = false;
    let outcome: MultipartOutcome | null = null;
    const fields: Record<string, string> = {};
    let textBytes = 0;
    let fileSeen = false;
    let fileInfo: { bytes: number; head: Buffer } | null = null;
    let fileStream: Readable | null = null;
    let fileDone: Promise<void> = Promise.resolve();
    let idleTimer: NodeJS.Timeout | undefined;
    /** Geçici dosya yazımının sistem hatası (varsa her sonucun önüne geçer). */
    let systemError: string | null = null;
    const known = (name: string) =>
      name === spec.fileField || spec.textFields.includes(name) ? name : UNKNOWN_PART_PATH;

    let bb: busboy.Busboy;
    try {
      bb = busboy({
        headers: req.headers,
        limits: {
          files: 1,
          fileSize: spec.maxFileBytes,
          fields: spec.textFields.length,
          fieldSize: spec.maxTextBytes,
          // busboy `partsLimit`'i sınıra ULAŞINCA yayar: izin verilen parça sayısı + 1 verilir, olay
          // ancak fazladan bir parça bittiğinde gelir (o parça zaten alan/dosya denetiminde reddedilir).
          parts: spec.textFields.length + 2,
          headerPairs: 20,
        },
      });
    } catch {
      resolve({ outcome: { kind: 'invalid', path: 'body' }, bytesRead: 0 });
      return;
    }

    // Geri çağrı asenkron çalışır; `stop` o zamana kadar tanımlanmış olur.
    const totalTimer = setTimeout(() => stop({ kind: 'aborted' }), spec.timeouts.totalMs);

    const detach = () => {
      clearTimeout(idleTimer);
      clearTimeout(totalTimer);
      req.removeListener('data', onData);
      req.removeListener('aborted', onAborted);
      req.removeListener('close', onClose);
      req.removeListener('end', onEnd);
    };

    const finish = (result: MultipartOutcome) => {
      if (settled) return;
      settled = true;
      detach();
      const final = (fallback: MultipartOutcome): MultipartOutcome =>
        systemError ? { kind: 'systemError', code: systemError } : fallback;
      void fileDone.then(
        () => resolve({ outcome: final(result), bytesRead }),
        () =>
          resolve({
            outcome: final(result.kind === 'ok' ? { kind: 'aborted' } : result),
            bytesRead,
          }),
      );
    };

    const fail = (result: MultipartOutcome) => {
      outcome ??= result;
    };

    /**
     * Akışı keser: istekten ayrılır ve okumayı durdurur, dosya akışını yok eder (yazım hata ile biter,
     * `fileDone` düşer), sonucu hemen verir. Gövdenin geri kalanı okunmaz.
     */
    const stop = (result: MultipartOutcome) => {
      if (settled) return;
      req.unpipe(bb);
      req.pause();
      // Hatayla yok edilir: busboy sınırda akışı `push(null)` ile bitirmiş olabilir; hatasız
      // `destroy()`'da `pipeline` kaynağı bitmiş sayar ama `end` yayılmadığı için hedefi hiç
      // kapatmaz ve sonsuza dek bekler (tek parça gelen 2 MB + 1 bayt'lık gövdede görüldü).
      fileStream?.destroy(new Error('multipart body stopped'));
      finish(result);
    };

    const resetIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => stop({ kind: 'aborted' }), spec.timeouts.idleMs);
    };

    const onData = (chunk: Buffer) => {
      bytesRead += chunk.length;
      if (bytesRead > spec.maxBodyBytes) {
        stop({ kind: 'tooLarge' });
        return;
      }
      resetIdle();
    };
    const onAborted = () => stop({ kind: 'aborted' });
    const onClose = () => {
      // Gövde sonu gelmeden kapanan bağlantı (`req.complete` light-my-request'te yok; kendi bayrağımız).
      if (!ended) stop({ kind: 'aborted' });
    };
    const onEnd = () => {
      // Gövde tam geldi: zaman aşımı artık gövde okumasını değil yalnız diske yazmayı ölçerdi.
      ended = true;
      clearTimeout(idleTimer);
      clearTimeout(totalTimer);
    };

    bb.on('field', (name, value, info) => {
      if (!spec.textFields.includes(name) || fileSeen || name in fields) {
        fail({ kind: 'invalid', path: known(name) });
        return;
      }
      textBytes += Buffer.byteLength(value);
      if (info.valueTruncated || textBytes > spec.maxTextBytes) {
        fail({ kind: 'invalid', path: known(name) });
        return;
      }
      fields[name] = value;
    });

    bb.on('file', (name, stream) => {
      if (name !== spec.fileField || fileSeen || outcome) {
        fail({ kind: 'invalid', path: known(name) });
        stream.resume();
        return;
      }
      fileSeen = true;
      fileStream = stream;
      let bytes = 0;
      const head: Buffer[] = [];
      let headLength = 0;
      const counter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          bytes += chunk.length;
          if (headLength < HEAD_BYTES) {
            head.push(chunk.subarray(0, HEAD_BYTES - headLength));
            headLength += Math.min(chunk.length, HEAD_BYTES - headLength);
          }
          cb(null, chunk);
        },
      });
      // Dosya sınırı: akış kesilir (sonraki baytlar okunmaz).
      stream.on('limit', () => stop({ kind: 'tooLarge' }));
      // Sonuç dosya tanıtıcısı kapandıktan sonra (çağıran hemen siler; Windows açık dosyayı silmez).
      const out = createWriteStream(spec.destination);
      const closed = new Promise<void>((done) => out.once('close', () => done()));
      // Yazma tarafının sistem hatası (K5 K-2): akış hemen kesilir, sonuç `systemError`.
      out.once('error', (err) => {
        const code = fsErrorCode(err);
        if (code === null || settled) return;
        systemError = code;
        stop({ kind: 'systemError', code });
      });
      fileDone = pipeline(stream, counter, out).then(
        async () => {
          await closed;
          fileInfo = { bytes, head: Buffer.concat(head) };
        },
        async (err: unknown) => {
          await closed;
          throw err;
        },
      );
      fileDone.catch(() => fail({ kind: 'aborted' }));
    });

    bb.on('filesLimit', () => fail({ kind: 'invalid', path: spec.fileField }));
    bb.on('fieldsLimit', () => fail({ kind: 'invalid', path: 'fields' }));
    bb.on('partsLimit', () => fail({ kind: 'invalid', path: 'parts' }));
    bb.on('error', () => {
      // Bozuk veya yarıda kalmış multipart: gövde tam geldiyse biçim hatası, gelmediyse iptal.
      finish(outcome ?? (ended ? { kind: 'invalid', path: 'body' } : { kind: 'aborted' }));
    });
    bb.on('close', () => {
      void fileDone.then(
        () => finish(outcome ?? { kind: 'ok', fields, file: fileInfo }),
        () => finish(outcome ?? { kind: 'aborted' }),
      );
    });

    req.on('data', onData);
    req.on('aborted', onAborted);
    req.on('close', onClose);
    req.on('end', onEnd);
    resetIdle();
    req.pipe(bb);
  });
}

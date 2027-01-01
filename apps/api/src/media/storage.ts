// Medya klasörü (mimari 3.4, 6.2, 6.6; şema 3.3 `media_files`). Dosya adları rastgeledir ve kayıt
// kimliğinden türetilmez. Anahtarlar veritabanındaki CHECK ile aynı biçimdedir; her yol buradan
// kurulur, böylece anahtar dışarıdan gelse de klasör dışına çıkılamaz.
//
//   uploads/<32 hex>                 yüklenen dosya (işlenince veya reddedilince silinir; yedeğe girmez)
//   tmp/<32 hex>                     ara dosyalar (yedeğe girmez)
//   tmp/<alan>_<32 hex>_<boyut>.webp paylaşım işinin taşınmayı bekleyen ara dosyaları (K7)
//   items/<32 hex>_1080.webp, _320   parça fotoğrafı (storage_key = items/<32 hex>)
//   cutouts/<32 hex>_1080.webp, _320 kesik görüntü (rev. 1.8)
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { MediaSize } from '@kombin/contract';

export type MediaArea = 'items' | 'cutouts' | 'shares' | 'copies';

/** Şema `media_files_storage_key_chk`. */
export const STORAGE_KEY_PATTERN = /^(items|cutouts|shares|copies)\/[0-9a-f]{32}$/;
/** Şema `media_files_upload_key_chk`. */
export const UPLOAD_KEY_PATTERN = /^uploads\/[0-9a-f]{32}$/;

const SIZE_SUFFIX: Readonly<Record<MediaSize, string>> = {
  large: '_1080.webp',
  small: '_320.webp',
};

const AREAS = ['uploads', 'tmp', 'items', 'cutouts', 'shares', 'copies'] as const;

function randomName(): string {
  return randomBytes(16).toString('hex');
}

/** Dosya sistemi hatasının kodu (`EACCES` gibi); hata mesajı yol içerdiği için loglanmaz. */
export function fsErrorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' ? code : 'unknown';
}

export interface ScratchSweepResult {
  removed: number;
  /** Hata koduna göre silinemeyen dosya (veya okunamayan klasör) sayısı. */
  failures: Record<string, number>;
}

export class MediaStorage {
  private ready: Promise<void> | null = null;

  constructor(readonly root: string) {}

  /** Alt klasörleri oluşturur (bir kez). */
  init(): Promise<void> {
    this.ready ??= Promise.all(
      AREAS.map((area) => mkdir(path.join(this.root, area), { recursive: true })),
    ).then(() => undefined);
    return this.ready;
  }

  newUploadKey(): string {
    return `uploads/${randomName()}`;
  }

  newStorageKey(area: MediaArea): string {
    return `${area}/${randomName()}`;
  }

  /** Ara dosya yolu (`tmp/`). */
  tmpPath(): string {
    return path.join(this.root, 'tmp', randomName());
  }

  /**
   * Kalıcı dosyanın ara yolu (`tmp/<alan>_<32 hex>_<boyut>.webp`; `share.process`, K7 inceleme).
   * Ad kalıcı anahtardan türetilir: commit'ten sonraki taşıma yarıda kalırsa işin yeniden denemesi
   * satırlardan ara dosyayı bulup taşımayı tamamlar. Taşınmayan ara dosyayı saatlik süpürme siler.
   */
  stagedPath(storageKey: string, size: MediaSize): string {
    if (!STORAGE_KEY_PATTERN.test(storageKey)) throw new Error('Geçersiz medya anahtarı');
    return path.join(this.root, 'tmp', `${storageKey.replace('/', '_')}${SIZE_SUFFIX[size]}`);
  }

  /** Dosya var mı (yarış durumunda yanlış `false` dönebilir; yalnız kurtarma yolunda kullanılır). */
  async exists(filePath: string): Promise<boolean> {
    try {
      return (await stat(filePath)).isFile();
    } catch {
      return false;
    }
  }

  uploadPath(uploadKey: string): string {
    if (!UPLOAD_KEY_PATTERN.test(uploadKey)) throw new Error('Geçersiz yükleme anahtarı');
    return path.join(this.root, uploadKey);
  }

  variantPath(storageKey: string, size: MediaSize): string {
    if (!STORAGE_KEY_PATTERN.test(storageKey)) throw new Error('Geçersiz medya anahtarı');
    return path.join(this.root, `${storageKey}${SIZE_SUFFIX[size]}`);
  }

  /**
   * Ara dosyayı kalıcı yerine taşır (aynı kök, aynı dosya sistemi: `rename` atomiktir).
   * `share.process` ürettiği dosyaları önce `tmp/`'ye yazar ve ancak satırlar commit edildikten sonra
   * taşır; çökmede kalan ara dosyayı saatlik süpürme siler (K7 K-4). `cli/review-account.ts` ise
   * transaction'ın sonunda, commit'ten hemen önce taşır. `item.process` ve `item.cutout` bu yolu
   * kullanmaz: doğrudan kalıcı klasöre yazar.
   */
  async move(from: string, to: string): Promise<void> {
    await rename(from, to);
  }

  /** Dosyayı siler; yoksa hata vermez ve `false` döner. */
  async remove(filePath: string): Promise<boolean> {
    try {
      await rm(filePath);
      return true;
    } catch (err) {
      if (fsErrorCode(err) === 'ENOENT') return false;
      throw err;
    }
  }

  /**
   * `media_deletion_queue` satırının dosyaları (iki boyut ve varsa yüklenen dosya). En az biri
   * gerçekten silindiyse `true`; hiçbiri yoksa `false` (yanlış klasör belirtisi olabilir).
   */
  async purge(storageKey: string, uploadKey: string | null): Promise<boolean> {
    const large = await this.remove(this.variantPath(storageKey, 'large'));
    const small = await this.remove(this.variantPath(storageKey, 'small'));
    const upload = uploadKey !== null && (await this.remove(this.uploadPath(uploadKey)));
    return large || small || upload;
  }

  /**
   * Kalıcı alandaki varyant dosyaları (`media.reconcile`, K8): anahtar, boyut ve değişme anı. Biçime
   * uymayan adlar (elle bırakılmış dosya) listelenmez, dolayısıyla süpürmeye de girmez.
   */
  async listVariants(
    area: MediaArea,
  ): Promise<{ storageKey: string; size: MediaSize; bytes: number; mtime: Date }[]> {
    const dir = path.join(this.root, area);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return [];
    }
    const result: { storageKey: string; size: MediaSize; bytes: number; mtime: Date }[] = [];
    for (const name of names) {
      const match = /^([0-9a-f]{32})_(1080|320)\.webp$/.exec(name);
      if (!match) continue;
      try {
        const info = await stat(path.join(dir, name));
        if (!info.isFile()) continue;
        result.push({
          storageKey: `${area}/${match[1]}`,
          size: match[2] === '1080' ? 'large' : 'small',
          bytes: info.size,
          mtime: info.mtime,
        });
      } catch {
        // Arada silinmiş olabilir.
      }
    }
    return result;
  }

  /**
   * `uploads/` ve `tmp/` altında `olderThan`'dan eski dosyaları siler (19.2 `cleanup.hourly` (3)).
   * `keep` içindeki yükleme anahtarları (hâlâ bir medya satırına bağlı) silinmez.
   * Bir dosyanın hatası öbürlerini durdurmaz, sayılır; arada silinmiş dosya (`ENOENT`) hata değildir.
   */
  async sweepScratch(olderThan: Date, keep: ReadonlySet<string>): Promise<ScratchSweepResult> {
    let removed = 0;
    const failures: Record<string, number> = {};
    const countFailure = (err: unknown) => {
      const code = fsErrorCode(err);
      if (code !== 'ENOENT') failures[code] = (failures[code] ?? 0) + 1;
    };
    for (const area of ['uploads', 'tmp'] as const) {
      const dir = path.join(this.root, area);
      let names: string[];
      try {
        names = await readdir(dir);
      } catch (err) {
        countFailure(err);
        continue;
      }
      for (const name of names) {
        if (area === 'uploads' && keep.has(`uploads/${name}`)) continue;
        const full = path.join(dir, name);
        try {
          const info = await stat(full);
          if (info.isFile() && info.mtime < olderThan) {
            await this.remove(full);
            removed++;
          }
        } catch (err) {
          countFailure(err);
        }
      }
    }
    return { removed, failures };
  }
}

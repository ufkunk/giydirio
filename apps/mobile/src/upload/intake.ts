// Seçimden kuyruğa (G-04 ön denetim, G-05 izin; requirements KOMBIN-GARDIROP-01, g3-gardirop-6/7).
//
// 1. Galeri seçicisi (en çok 50; fazlası kırpılır, "İlk 50'si eklendi" kutusu).
// 2. Telefonda hazırlama (prepare.ts): tür, 25 MB, özet, küçültme.
// 3. Bağlantı varsa ön denetim: `POST /duplicate-check` + `GET /stats`. Kopya (gardıropta veya
//    telefondaki kuyrukta) varsa ya da kota yetmiyorsa ön denetim görünümü açılır; yoksa doğrudan
//    kuyruğa. Boş yer = limit − total − telefonda henüz gönderilmemiş (K-2).
// 4. Bağlantı yoksa denetimsiz kuyruğa (`duplicateChecked: false`); motor ilk gönderimden önce
//    denetler (sayfa 8), kotayı sunucu `409 WARDROBE_FULL` ile bildirir.
import { onlineManager } from '@tanstack/react-query';
import { File } from 'expo-file-system';
import { useSyncExternalStore } from 'react';
import { appQueryClient } from '../query/queryClient.ts';
import { registerUserDataCleaner } from '../session/userData.ts';
import { WARDROBE_KEYS, duplicateCheck, fetchStats } from '../wardrobe/api.ts';
import { UPLOAD_TEXTS } from '../wardrobe/texts.ts';
import {
  discardPickedAssets,
  pickPhotos,
  prepareSelection,
  type PickResult,
  type PickedAsset,
} from './prepare.ts';
import { rateLimitWaitMs } from './engine.ts';
import { uploadQueue } from './queue.ts';
import type { PreparedPhoto, RejectedEntry } from './types.ts';

export type IntakeState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'denied' }
  | { readonly kind: 'preparing' }
  | {
      readonly kind: 'precheck';
      /** Seçilen (50'ye kırpılmış) fotoğraf sayısı: "50 fotoğraftan 12'si yüklenecek". */
      readonly selected: number;
      readonly photos: readonly PreparedPhoto[];
      readonly rejected: readonly RejectedEntry[];
      /** Gardıropta veya telefondaki kuyrukta zaten olanlar (satır kimlikleri). */
      readonly duplicateIds: readonly string[];
      /** Kotada kalan yer (`null` = bilinmiyor, sınırsız say). */
      readonly room: number | null;
      readonly batchLimit: boolean;
    };

export interface IntakeDeps {
  pick(): Promise<PickResult>;
  prepare(assets: readonly PickedAsset[]): Promise<{
    photos: PreparedPhoto[];
    rejected: RejectedEntry[];
  }>;
  duplicateCheck(hashes: readonly string[]): Promise<string[]>;
  stats(): Promise<{ total: number; limit: number }>;
  isOnline(): boolean;
  queue: Pick<typeof uploadQueue, 'enqueue' | 'pendingLocalCount' | 'queuedHashes'>;
  deleteFile(uri: string): void;
  /** Kullanılmayan seçimin seçici önbellek kopyaları (orijinaller, EXIF/GPS) silinir. */
  discardPicked?(assets: readonly PickedAsset[]): void;
}

export type StartResult = 'queued' | 'precheck' | 'denied' | 'cancelled';

export class Intake {
  private state: IntakeState = { kind: 'idle' };
  private readonly listeners = new Set<() => void>();
  /** Her `start` ve iptalde artar: eski seçimin geç gelen sonucu yok sayılır. */
  private run = 0;

  constructor(private readonly deps: IntakeDeps) {}

  getSnapshot = (): IntakeState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(state: IntakeState): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }

  /**
   * "Kıyafet ekle" / "Gardırobunu yükle". `onOpen`: seçim yapıldı veya izin yok; çağıran yükleme
   * ekranını (G-04/G-05) açar, hazırlama orada görünür.
   */
  async start(onOpen?: () => void): Promise<StartResult> {
    const run = ++this.run;
    let picked: PickResult;
    try {
      picked = await this.deps.pick();
    } catch {
      picked = { status: 'cancelled' };
    }
    if (run !== this.run) {
      // Bu arada × ile kapatıldı: seçim kullanılmaz, seçicinin önbellek kopyaları silinir.
      if (picked.status === 'picked') this.deps.discardPicked?.(picked.assets);
      return 'cancelled';
    }
    if (picked.status === 'denied') {
      this.set({ kind: 'denied' });
      onOpen?.();
      return 'denied';
    }
    if (picked.status === 'cancelled' || picked.assets.length === 0) {
      if (this.state.kind === 'denied') this.set({ kind: 'idle' });
      return 'cancelled';
    }
    this.set({ kind: 'preparing' });
    onOpen?.();
    let prepared: Awaited<ReturnType<IntakeDeps['prepare']>>;
    try {
      prepared = await this.deps.prepare(picked.assets);
    } catch {
      if (run === this.run) this.set({ kind: 'idle' });
      return 'cancelled';
    }
    if (run !== this.run) {
      // Hazırlanırken ekrandan çıkıldı: hazırlanan kopyalar silinir, hiçbiri yüklenmez.
      for (const photo of prepared.photos) this.safeDelete(photo.fileUri);
      return 'cancelled';
    }
    const selected = picked.assets.length;

    if (!this.deps.isOnline()) {
      this.enqueueAll(prepared.photos, prepared.rejected, [], picked.overLimit, false);
      return 'queued';
    }

    let existing: Set<string>;
    let room: number | null = null;
    // Kuyruğa istek gönderilirken de yanıt gelince de bakılır (motorla aynı, rev. 16.42).
    const queuedAtSend = this.deps.queue.queuedHashes();
    try {
      const [hashes, stats] = await Promise.all([
        this.deps.duplicateCheck(prepared.photos.map((photo) => photo.sourceHash)),
        this.deps.stats().catch(() => null),
      ]);
      existing = new Set(hashes);
      if (stats) {
        room = Math.max(0, stats.limit - stats.total - this.deps.queue.pendingLocalCount());
      }
    } catch (error) {
      if (run !== this.run) {
        for (const photo of prepared.photos) this.safeDelete(photo.fileUri);
        return 'cancelled';
      }
      // Bağlantı koptu veya sunucu hatası: denetim motorda, ilk gönderimden önce yeniden yapılır
      // (`429`'da `Retry-After` dolunca).
      this.enqueueAll(
        prepared.photos,
        prepared.rejected,
        [],
        picked.overLimit,
        false,
        rateLimitWaitMs(error),
      );
      return 'queued';
    }
    if (run !== this.run) {
      for (const photo of prepared.photos) this.safeDelete(photo.fileUri);
      return 'cancelled';
    }

    const queued = new Set([...queuedAtSend, ...this.deps.queue.queuedHashes()]);
    const duplicateIds = prepared.photos
      .filter((photo) => existing.has(photo.sourceHash) || queued.has(photo.sourceHash))
      .map((photo) => photo.id);
    const overQuota = room !== null && prepared.photos.length > room;
    if (duplicateIds.length === 0 && !overQuota) {
      this.enqueueAll(prepared.photos, prepared.rejected, [], picked.overLimit, true);
      return 'queued';
    }
    this.set({
      kind: 'precheck',
      selected,
      photos: prepared.photos,
      rejected: prepared.rejected,
      duplicateIds,
      room,
      batchLimit: picked.overLimit,
    });
    return 'precheck';
  }

  /** Ön denetim kararlarına göre yüklenecekler ve kota yüzünden eklenmeyenler. */
  static plan(
    state: Extract<IntakeState, { kind: 'precheck' }>,
    added: ReadonlySet<string>,
  ): { upload: PreparedPhoto[]; skipped: PreparedPhoto[]; full: PreparedPhoto[] } {
    const duplicates = new Set(state.duplicateIds);
    const skipped = state.photos.filter((p) => duplicates.has(p.id) && !added.has(p.id));
    const wanted = state.photos.filter((p) => !duplicates.has(p.id) || added.has(p.id));
    const room = state.room ?? wanted.length;
    return { upload: wanted.slice(0, room), skipped, full: wanted.slice(room) };
  }

  /** "N fotoğrafı yükle". `added`: "Yine de ekle" seçilen kopyalar (varsayılan "Ekleme"). */
  confirm(added: ReadonlySet<string>): void {
    if (this.state.kind !== 'precheck') return;
    const state = this.state;
    const { upload, skipped, full } = Intake.plan(state, added);
    for (const photo of [...skipped, ...full]) this.safeDelete(photo.fileUri);
    this.enqueueAll(
      upload,
      state.rejected,
      full.map((photo) => ({ id: photo.id, fileName: photo.fileName, reason: UPLOAD_TEXTS.full })),
      state.batchLimit,
      true,
    );
  }

  /** × Kapat: hiçbirini yüklemeden çıkar; hazırlanan kopyalar silinir. */
  cancel(): void {
    if (this.state.kind === 'idle') return;
    if (this.state.kind === 'precheck') {
      for (const photo of this.state.photos) this.safeDelete(photo.fileUri);
    }
    // Süren seçim/hazırlama sonucu yok sayılır.
    this.run += 1;
    this.set({ kind: 'idle' });
  }

  private enqueueAll(
    photos: readonly PreparedPhoto[],
    rejected: readonly RejectedEntry[],
    fullRejected: readonly RejectedEntry[],
    batchLimitNotice: boolean,
    duplicateChecked: boolean,
    waitMs: number | null = null,
  ): void {
    this.deps.queue.enqueue(photos, {
      duplicateChecked,
      rejected,
      fullRejected,
      batchLimitNotice,
      waitMs,
    });
    this.set({ kind: 'idle' });
  }

  private safeDelete(uri: string): void {
    try {
      this.deps.deleteFile(uri);
    } catch {
      // Silinemeyen geçici kopya bir sonraki temizlikte (çıkış) gider.
    }
  }
}

export const intake = new Intake({
  pick: pickPhotos,
  prepare: prepareSelection,
  discardPicked: discardPickedAssets,
  duplicateCheck,
  stats: () =>
    appQueryClient.fetchQuery({ queryKey: WARDROBE_KEYS.stats, queryFn: () => fetchStats() }),
  isOnline: () => onlineManager.isOnline(),
  queue: uploadQueue,
  deleteFile: (uri) => {
    const file = new File(uri);
    if (file.exists) file.delete();
  },
});

// Kuyruğa verilmemiş seçim oturumla birlikte biter; sonraki oturuma taşınmaz.
registerUserDataCleaner(() => intake.cancel());

export function useIntake(): IntakeState {
  return useSyncExternalStore(intake.subscribe, intake.getSnapshot, intake.getSnapshot);
}

// G3 gardırop metinleri. Kaynak: requirements KOMBIN-GARDIROP-01..05 (rev. 16.5-16.15) ve onaylı G3
// maketleri (`docs/tasarim/kombin/g3-gardirop-*`). Gereksinimde olmayan, yalnız maketteki
// "Gereksinimde yazmayan etiket" ya da bu uygulamada eklenen metinler requirements "Ek: Onaylı
// arayüz metinleri (Y1j)" ile onaylıdır (karar 38 "biz" ağzı).
import { ERROR_CODES } from '@kombin/contract';

export const WARDROBE_TEXTS = {
  title: 'Gardırobum',
  quota: (total: number, limit: number) => `${total} / ${limit} parça`,
  addClothes: 'Kıyafet ekle',
  more: 'Daha fazla',
  emptyTitle: 'Gardırobun boş',
  emptyBody:
    'Kıyafetlerinin fotoğraflarını galeriden toplu seç. Birkaç dakikada gardırobun hazır olur.',
  emptyAction: 'Gardırobunu yükle',
  full: ERROR_CODES.WARDROBE_FULL.message,
  filter: 'Süzgeç',
  all: 'Tümü',
  dirtyChip: 'Kirliler',
  untaggedChip: 'Etiket bekliyor',
  untaggedBanner: (count: number) => `${count} parça etiket bekliyor`,
  tagAction: 'Etiketle',
  filterEmpty: 'Bu süzgece uyan parça yok',
  filterClear: 'Süzgeci temizle',
  noDirty: 'Kirli parçan yok',
  noUntagged: 'Etiket bekleyen parça yok',
  dirtyCount: (count: number) => `${count} kirli parça`,
  markAllClean: 'Tümünü temiz yap',
  markAllCleanTitle: 'Tümünü temiz yap?',
  markAllCleanBody: (count: number) => `${count} kirli parçanın hepsi temiz olarak işaretlenecek.`,
  markAllCleanConfirm: 'Temiz yap',
  likedOutfits: 'Beğendiğim kombinler',
  cleaned: (count: number) => `${count} parça temiz yapıldı.`,
  dirtied: (count: number) => `${count} parça kirli yapıldı.`,
  selectionGone: 'Seçtiğin parçalardan biri artık yok. Liste yenilendi, yeniden seç.',
  cancel: 'Vazgeç',
  selectedCount: (count: number) => `${count} seçildi`,
  makeDirty: 'Kirli yap',
  makeClean: 'Temiz yap',
  error: ERROR_CODES.INTERNAL_ERROR.message,
  retry: 'Tekrar dene',
  remove: 'Kaldır',
  offline: 'Bağlantı yok.',
  // Kart durumları (README 6.7).
  processing: 'İşleniyor',
  failed: 'Yüklenemedi.',
  failedNoFile: 'Yüklenemedi. Fotoğraf bu telefonda yok.',
  dirtyBadge: 'Kirli',
  untaggedBadge: 'Etiket bekliyor',
  cleaning: 'Arka plan temizleniyor',
  // G-02 süzgeç.
  filterClearShort: 'Temizle',
  /** Maket "Uygula (23 parça)"; sözleşmede süzgeçli sayım ucu yok, sayı yazılmaz. */
  filterApply: 'Uygula',
  sectionCategory: 'Kategori',
  sectionColor: 'Renk',
  sectionSeason: 'Mevsim',
  sectionState: 'Durum',
  clean: 'Temiz',
  dirty: 'Kirli',
} as const;

export const DETAIL_TEXTS = {
  title: 'Parça ayrıntısı',
  notFound: ERROR_CODES.NOT_FOUND.message,
  backToWardrobe: 'Gardıroba dön',
  useOriginal: 'Orijinal fotoğrafı kullan',
  useCutout: 'Temizlenmiş hâlini kullan',
  /** Yönetici kararı (akis.md bölüm 6 madde 18), requirements rev. 16.13'te gereksinimde. */
  avatarCard: 'Avatarda kart olarak görünür.',
  cleanupFailed: 'Arka planı temizlenemedi. Parça olduğu gibi kullanılıyor.',
  dirtyLabel: 'Kirli',
  nowClean: 'Şu an temiz.',
  nowDirty: 'Kirli. Önerilere girmez.',
  tags: 'Etiketler',
  edit: 'Düzenle',
  tag: 'Etiketle',
  category: 'Kategori',
  color: 'Renk',
  season: 'Mevsim',
  activity: 'Aktivite',
  notSelected: 'Seçilmedi',
  anyActivity: 'Her aktiviteye uygun',
  untaggedBoxTitle: 'Etiket bekliyor.',
  untaggedBoxBody: ' Kategori, renk ve mevsim seçilene kadar önerilere girmez.',
  delete: 'Sil',
  deleteTitle: 'Parça silinsin mi?',
  deleteBody:
    'Fotoğrafı ve paylaşımlarındaki küçük görseli silinir. Paylaşımlarının fotoğrafları kalır. Bu işlem geri alınamaz.',
  deleteBodyProcessing: 'Fotoğrafı silinir. Bu işlem geri alınamaz.',
  deleted: 'Parça silindi.',
  fullReason: 'Parça silip yer açınca tekrar deneyebilirsin.',
  more: 'Daha fazla',
  cancel: 'Vazgeç',
  retry: 'Tekrar dene',
  remove: 'Kaldır',
  processing: 'İşleniyor',
  failed: 'Yüklenemedi.',
  failedNoFile: 'Yüklenemedi. Fotoğraf bu telefonda yok.',
  cleaning: 'Arka plan temizleniyor',
  offline: 'Bağlantı yok.',
} as const;

export const TAGGING_TEXTS = {
  title: 'Etiketle',
  /** Maket "Gereksinimde yazmayan etiket" (Y1j onaylı). */
  editTitle: 'Etiketleri düzenle',
  progress: (index: number, total: number) => `${index} / ${total}`,
  category: 'Kategori',
  color: 'Renk · 1-2 seç',
  season: 'Mevsim · birden çok seçebilirsin',
  activity: 'Aktivite · isteğe bağlı',
  activityHelp: 'Boş bırakırsan her aktiviteye uygun sayılır.',
  suggested: 'Önerilen',
  maxColors: 'En çok 2 renk seçebilirsin.',
  skip: 'Atla',
  saveNext: 'Kaydet ve sonraki',
  save: 'Kaydet',
  saving: 'Kaydediliyor',
  doneTitle: 'Etiketleme bitti',
  doneTagged: (count: number) => `${count} parça etiketlendi.`,
  doneSkipped: (count: number) =>
    `${count} parça hâlâ etiket bekliyor; gardıroptan istediğin zaman etiketleyebilirsin.`,
  waitingMore: 'Yüklenen parçaların hepsini etiketledin. Kalanlar yüklendikçe burada görünecek.',
  backToWardrobe: 'Gardıroba dön',
  tagSkipped: 'Atlananları etiketle',
  /** G-06'da parça yokken (ör. hepsi etiketli) gösterilen boş hâl. */
  nothingToTag: 'Etiket bekleyen parça yok',
  // G-07 toplu etiket (başlık ve düğme adları maket "Gereksinimde yazmayan etiket"; Y1j onaylı).
  bulkTitle: (count: number) => `${count} parçaya etiket ver`,
  bulkApply: (count: number) => `${count} parçaya uygula`,
  bulkKeep: ' · seçmezsen değişmez',
  add: 'Ekle',
  remove: 'Çıkar',
  bulkUpdated: (count: number) => `${count} parça güncellendi.`,
  lastSeason: (count: number) =>
    `${count} parçanın başka mevsimi kalmıyor. Bu parça "Etiket bekliyor"a döner ve önerilere girmez.`,
} as const;

const UNIT_SUFFIX = ['ı', 'i', 'si', 'ü', 'ü', 'i', 'sı', 'si', 'i', 'u'] as const;
const TENS_SUFFIX = ['ı', 'u', 'si', 'u', 'ı', 'si', 'ı', 'i', 'i', 'ı'] as const;

/**
 * Sayının okunuşuna göre 3. tekil iyelik eki: 12'si, 47'si, 3'ü, 10'u, 40'ı, 100'ü. Ses uyumu son
 * okunan basamağa bağlıdır (iki → si, on → u, yüz → ü, bin → i).
 */
export function possessiveSuffix(count: number): string {
  const n = Math.abs(Math.trunc(count));
  if (n === 0) return 'ı';
  if (n % 10 !== 0) return UNIT_SUFFIX[n % 10] ?? 'i';
  if (n % 100 !== 0) return TENS_SUFFIX[(n % 100) / 10] ?? 'i';
  if (n % 1000 !== 0) return 'ü';
  return 'i';
}

/** Eksik zorunlu alanları sayan neden (requirements KOMBIN-GARDIROP-02 rev. 16.5). */
export function missingReason(missing: {
  category: boolean;
  color: boolean;
  season: boolean;
}): string | null {
  const names: string[] = [];
  if (missing.category) names.push('kategori');
  if (missing.color) names.push('renk');
  if (missing.season) names.push('mevsim');
  if (names.length === 0) return null;
  const joined =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(', ')} ve ${names[names.length - 1] ?? ''}`;
  return `Kaydetmek için ${joined} seç.`;
}

export const UPLOAD_TEXTS = {
  title: 'Yükleme',
  uploaded: (done: number, total: number) => `${done} / ${total} yüklendi`,
  failedCount: (count: number) => `${count} yüklenemedi`,
  rejectedCount: (count: number) => `${count} eklenmedi`,
  hint: 'En iyi sonuç için kıyafeti düz bir yüzeye serip önden çek.',
  sectionRunning: 'Sürüyor',
  sectionFailed: (count: number) => `Yüklenemedi (${count})`,
  sectionRejected: (count: number) => `Eklenmedi (${count})`,
  sectionDuplicates: (count: number) => `Gardırobunda zaten var (${count})`,
  sectionFull: (count: number) => `Eklenmedi · Gardırobun dolu (${count})`,
  uploading: 'Yükleniyor',
  queued: 'Sırada',
  /** Maket "Gereksinimde yazmayan etiket" (Y1j onaylı). */
  moreQueued: (count: number) => `${count} fotoğraf sırada`,
  processingLimit: ERROR_CODES.UPLOAD_PROCESSING_LIMIT.message,
  rateLimited: 'Çok fazla istek gönderdin. Biraz sonra kendiliğinden devam edecek.',
  failedRetry: 'Yüklenemedi. Tekrar dene.',
  failedNoFile: 'Yüklenemedi. Fotoğraf bu telefonda yok.',
  full: 'Gardırobun dolu',
  retryAll: 'Tümünü tekrar dene',
  retry: 'Tekrar dene',
  remove: 'Kaldır',
  startTagging: 'Etiketlemeye başla',
  failureLimit: ERROR_CODES.UPLOAD_FAILURE_LIMIT.message,
  paused: ERROR_CODES.UPLOADS_PAUSED.message,
  wardrobeFull: ERROR_CODES.WARDROBE_FULL.message,
  notAdded: (count: number) => `${count} fotoğraf eklenmedi.`,
  fullReason: 'Parça silip yer açınca tekrar deneyebilirsin.',
  waitingConnection: 'Bağlantı gelince kendiliğinden sürecek.',
  waitingConnectionBadge: 'Bağlantı bekleniyor',
  duplicatePending: 'Gardırobunda olup olmadığı bağlantı gelince denetlenecek.',
  duplicate: 'Bu fotoğraf gardırobunda zaten var',
  skipDuplicate: 'Ekleme',
  addAnyway: 'Yine de ekle',
  continue: 'Devam et',
  duplicatesStrip: (count: number) => `${count} fotoğraf gardırobunda var`,
  check: 'Kontrol et',
  batchLimit: "Bir seferde en fazla 50 fotoğraf ekleyebilirsin. İlk 50'si eklendi.",
  tooBig: "25 MB'tan büyük olduğu için eklenmedi",
  unsupported: ERROR_CODES.UNSUPPORTED_IMAGE_TYPE.message,
  willUpload: (count: number, total: number) =>
    `${total} fotoğraftan ${count}'${possessiveSuffix(count)} yüklenecek`,
  uploadN: (count: number) => `${count} fotoğrafı yükle`,
  stripRunning: (done: number, total: number) => `Gardırop yükleniyor · ${done} / ${total}`,
  stripDone: (done: number, total: number) => `Yükleme bitti · ${done} / ${total}`,
  /** Seçilen fotoğraflar kuyruğa hazırlanırken (küçültme, özet) tek başına gösterilir. */
  preparing: 'Fotoğraflar hazırlanıyor…',
  permissionTitle: 'Galerine erişim izni yok',
  permissionBody:
    "Kıyafet fotoğraflarını seçebilmen için Giydirio'nun fotoğraflarına erişmesine izin ver. İzni telefonunun ayarlarından açabilirsin.",
  openSettings: 'Ayarları aç',
  cancel: 'Vazgeç',
  /** Kuyruk boşken yükleme ekranı (hazır parça kuyruktan çıkıp gardıroba geçer). */
  emptyQueue: 'Yüklenmeyi bekleyen fotoğraf yok.',
  /** Maket g3-gardirop-6/8 "⋯ 36 fotoğraf daha". */
  moreFiles: (count: number) => `⋯ ${count} fotoğraf daha`,
  addTitle: 'Kıyafet ekle',
  close: 'Kapat',
  offline: 'Bağlantı yok.',
} as const;

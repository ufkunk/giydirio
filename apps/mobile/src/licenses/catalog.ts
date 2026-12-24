// Açık kaynak lisans kataloğu (KOMBIN-YASAL-06; Y-09 / Y-10). Bütün metinler uygulama paketinin
// içindedir (`licenseData.json`, derlemede `scripts/build-licenses.mjs` üretir); ekran hiçbir ağ
// isteği yapmaz, bağlantı yokken de tam açılır.
// - Dosya ilk açılışta okunup denetlenir; katalog bellekte tutulur (Y-10 anında açılır). Okuma ya
//   da biçim denetimi başarısızsa hata hâli: "Bir şeyler ters gitti, tekrar dene."
//   + "Tekrar dene" dosyayı yeniden okur (ağa gitmez).
// - Okuma 300 ms'den uzun sürerse satır iskeleti görünür (genel kural); kısa sürerse görünmez.
// - Arka plan temizleme modeli ayrı bölümdür (`model.ts`; model seçilene kadar `null`, bölüm yok).
// - Gradle / CocoaPods ile inen yerel kütüphaneler `nativeLicenseData.json`'dadır (derlemede
//   `scripts/scan-native-licenses.mjs` üretir; Y1b). Yalnız çalışılan platformun bölümü JS
//   listesine katılır ve aynı "Kütüphaneler ve diğer bileşenler" bölümünde, aynı sırayla görünür.
//   Bölüm `null` ise (platform henüz taranmadı) yerel satır yoktur.
// - Android bölümünün `google` listesi (Google Play Hizmetleri; karar 55) ayrı "GOOGLE
//   BİLEŞENLERİ" bölümüdür, listenin en sonunda; iPhone'da hiç yoktur.
import { useCallback, useEffect, useState } from 'react';
import { Platform } from 'react-native';
import licenseData from './licenseData.json';
import nativeLicenseData from './nativeLicenseData.json';
import { CLEANUP_MODEL } from './model.ts';

export interface LicenseComponent {
  /** Satır ve Y-10 anahtarı: `ad@sürüm` (model için `model:` öneki). */
  readonly key: string;
  readonly name: string;
  readonly version: string;
  /** SPDX lisans adı (ör. "MIT"). */
  readonly license: string;
  readonly copyright: string;
  /** NOTICE metni (yoksa boş; Y-10'da bölüm çizilmez). */
  readonly notice: string;
  /** Lisansın tam metni, özgün dilinde, satır sonları korunmuş. */
  readonly text: string;
}

/**
 * Google bileşeni (karar 55, S-260; Y-09 "GOOGLE BİLEŞENLERİ", yalnız Android): açık kaynak değil,
 * lisans metni/telif/NOTICE yok. `license` satırdaki şartların adıdır; `termsUrl` Y-10 "ŞARTLAR"
 * kartında düz metin ve "Tarayıcıda aç" adresi. Ad ve adres POM'dan gelir
 * ([Doğrulanacak]: ilk gerçek Gradle koşusunda; `scripts/native-licenses-lib.mjs`).
 */
export interface GoogleComponent {
  /** `google:ad@sürüm` (JS/yerel satırlarla çakışmaz). */
  readonly key: string;
  readonly name: string;
  readonly version: string;
  readonly license: string;
  readonly termsUrl: string;
}

export interface LicenseCatalog {
  readonly model: LicenseComponent | null;
  readonly components: readonly LicenseComponent[];
  /** Boşsa Y-09'da bölüm çizilmez (iPhone'da her zaman boş). */
  readonly google: readonly GoogleComponent[];
}

export const SKELETON_DELAY_MS = 300;

type Source = () => Promise<unknown>;

// Paketteki dosyalar (JS listesi yaklaşık 40 KB + platformun yerel bölümü); biçim ilk açılışta
// denetlenir. Birleştirme hatası da okuma hatası gibi hata hâlini gösterir.
const defaultSource: Source = () =>
  Promise.resolve().then(() =>
    withNativeLicenses(licenseData as unknown, nativeLicenseData as unknown, Platform.OS),
  );

let source: Source = defaultSource;
let cached: LicenseCatalog | null = null;
/** Kaynak/model değişince artar: eski bir okumanın sonucu yeni kaynağın önbelleğine yazılmaz. */
let generation = 0;

type ModelEntry = Omit<LicenseComponent, 'key'> | null;
let modelOverride: ModelEntry | undefined;

/** Yalnız testler için: paketteki dosyanın okunamaz olduğu durum (gereksinim testi kancası). */
export function setLicenseSourceForTests(next: Source | null): void {
  source = next ?? defaultSource;
  cached = null;
  generation += 1;
}

/** Yalnız testler için: model seçilmiş bir derlemenin görünümü (`undefined` → `model.ts`). */
export function setLicenseModelForTests(model: ModelEntry | undefined): void {
  modelOverride = model;
  cached = null;
  generation += 1;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `scripts/build-licenses.mjs` `sortKey` ile aynı: `@` atılır, büyük/küçük harf duyarsız. */
function sortKey(name: string): string {
  return name.replace(/^@/, '').toLowerCase();
}

function compareRows(a: Record<string, unknown>, b: Record<string, unknown>): number {
  return (
    sortKey(String(a.name)).localeCompare(sortKey(String(b.name)), 'en') ||
    String(a.version).localeCompare(String(b.version), 'en', { numeric: true })
  );
}

/**
 * JS listesine (`licenseData.json`) platformun yerel bölümünü katar: metin kimlikleri kaydırılır,
 * satırlar aynı sırayla (ad, sonra sürüm) yeniden dizilir. Yerel dosyanın biçimi bozuksa hata atar;
 * bölüm `null` ise JS listesi olduğu gibi döner. JS listesi burada denetlenmez (`parseLicenseData`).
 */
export function withNativeLicenses(base: unknown, native: unknown, os: string): unknown {
  if (!isRecord(native) || native.format !== 1) throw new Error('Lisans dosyası okunamadı.');
  const section = native[os];
  if (section === null || section === undefined) return base;
  if (
    !isRecord(section) ||
    !Array.isArray(section.components) ||
    !Array.isArray(section.texts) ||
    !section.components.every(isRecord) ||
    (section.google !== undefined && !Array.isArray(section.google))
  ) {
    throw new Error('Lisans dosyası okunamadı.');
  }
  if (!isRecord(base) || !Array.isArray(base.components) || !Array.isArray(base.texts)) {
    return base;
  }
  // Google bileşenleri yalnız Android'de (karar 55); başka platform bölümünde olsa da gösterilmez.
  const google = os === 'android' && Array.isArray(section.google) ? section.google : [];
  const withGoogle = google.length > 0 ? { ...base, google } : base;
  if (section.components.length === 0) return withGoogle;
  const offset = base.texts.length;
  const extra = (section.components as Record<string, unknown>[]).map((row) => ({
    ...row,
    textId: typeof row.textId === 'number' ? row.textId + offset : row.textId,
  }));
  const components = [...(base.components as unknown[]), ...extra].sort((a, b) =>
    isRecord(a) && isRecord(b) ? compareRows(a, b) : 0,
  );
  return { ...withGoogle, components, texts: [...base.texts, ...section.texts] };
}

/**
 * Google şart adresi yalnız `https://developer.android.com/...` olabilir (tarayıcıda açılır).
 * `scripts/native-licenses-lib.mjs` `GOOGLE_TERMS_URL_APP` ile birebir aynı tutulur (tarayıcı
 * çıktısını bununla denetler).
 */
const GOOGLE_TERMS_URL = /^https:\/\/developer\.android\.com\/[^\s]*$/;

function parseGoogle(raw: unknown): GoogleComponent[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error('Lisans dosyası okunamadı.');
  return raw.map((row): GoogleComponent => {
    if (!isRecord(row)) throw new Error('Lisans dosyası okunamadı.');
    const { name, version, terms, termsUrl } = row;
    if (
      typeof name !== 'string' ||
      typeof version !== 'string' ||
      typeof terms !== 'string' ||
      typeof termsUrl !== 'string' ||
      name === '' ||
      terms === '' ||
      !GOOGLE_TERMS_URL.test(termsUrl)
    ) {
      throw new Error('Lisans dosyası okunamadı.');
    }
    return { key: `google:${name}@${version}`, name, version, license: terms, termsUrl };
  });
}

/** Paketteki JSON'u denetleyip kataloğa çevirir; biçim bozuksa hata atar (eksik liste gösterilmez). */
export function parseLicenseData(raw: unknown): LicenseCatalog {
  const data = raw;
  if (!isRecord(data) || data.format !== 1) throw new Error('Lisans dosyası okunamadı.');
  const { components, texts } = data;
  if (!Array.isArray(components) || !Array.isArray(texts) || components.length === 0) {
    throw new Error('Lisans dosyası okunamadı.');
  }
  const parsed = components.map((row): LicenseComponent => {
    if (!isRecord(row)) throw new Error('Lisans dosyası okunamadı.');
    const { name, version, license, copyright, notice, textId } = row;
    const text = typeof textId === 'number' ? (texts[textId] as unknown) : undefined;
    if (
      typeof name !== 'string' ||
      typeof version !== 'string' ||
      typeof license !== 'string' ||
      typeof text !== 'string' ||
      name === '' ||
      text === ''
    ) {
      throw new Error('Lisans dosyası okunamadı.');
    }
    return {
      key: `${name}@${version}`,
      name,
      version,
      license,
      copyright: typeof copyright === 'string' ? copyright : '',
      notice: typeof notice === 'string' ? notice : '',
      text,
    };
  });
  const model = modelOverride === undefined ? CLEANUP_MODEL : modelOverride;
  return {
    model: model ? { ...model, key: `model:${model.name}@${model.version}` } : null,
    components: parsed,
    google: parseGoogle(data.google),
  };
}

export async function loadLicenseCatalog(): Promise<LicenseCatalog> {
  if (cached) return cached;
  const started = generation;
  const catalog = parseLicenseData(await source());
  if (started === generation) cached = catalog;
  return catalog;
}

export function findLicense(catalog: LicenseCatalog, key: string): LicenseComponent | null {
  if (catalog.model && catalog.model.key === key) return catalog.model;
  return catalog.components.find((component) => component.key === key) ?? null;
}

export function findGoogleComponent(catalog: LicenseCatalog, key: string): GoogleComponent | null {
  return catalog.google.find((component) => component.key === key) ?? null;
}

export type CatalogState =
  | { readonly status: 'loading'; readonly showSkeleton: boolean }
  | { readonly status: 'error' }
  | { readonly status: 'ready'; readonly catalog: LicenseCatalog };

export function useLicenseCatalog(): { state: CatalogState; retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<CatalogState>(() =>
    cached ? { status: 'ready', catalog: cached } : { status: 'loading', showSkeleton: false },
  );

  useEffect(() => {
    if (cached) {
      setState({ status: 'ready', catalog: cached });
      return;
    }
    let active = true;
    setState({ status: 'loading', showSkeleton: false });
    const timer = setTimeout(() => {
      if (active)
        setState((current) =>
          current.status === 'loading' ? { ...current, showSkeleton: true } : current,
        );
    }, SKELETON_DELAY_MS);
    loadLicenseCatalog().then(
      (catalog) => {
        if (active) setState({ status: 'ready', catalog });
      },
      () => {
        if (active) setState({ status: 'error' });
      },
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [attempt]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  return { state, retry };
}

// Y1c: iOS gizlilik manifesti (`app.json` → `expo.ios.privacyManifests` → derlemede
// `PrivacyInfo.xcprivacy`). Kaynak: `docs/kombin/magaza-gizlilik-beyani.md` bölüm 3 (Maki Zenin,
// KOMBIN-YASAL-05) ve App Store etiketleri (bölüm 2). Manifest bu belgeyle ve kurulu yerel
// bağımlılıkların kendi manifestleriyle tutarlı kalmalı:
// - toplanan veri türleri bölüm 3.2 ile birebir (tür + "bağlı mı"), takip yok, amaç yalnız
//   App Functionality;
// - gerekçe isteyen API'ler: bağımlılıkların (React Native, Expo modülleri, AsyncStorage)
//   `PrivacyInfo.xcprivacy` dosyalarındaki her kategori ve gerekçe uygulama manifestinde de var
//   (CocoaPods statik bağlamada pod manifestleri birleşmeyebilir; Expo'nun önerisi birleşimi
//   uygulama düzeyinde yazmaktır);
// - Android tarafındaki "kesin konum toplanmaz" dayanağı (`blockedPermissions`) yerinde.
// Belge Tomodachi deposundadır; Kombin deposu tek başına klonlanınca belge karşılaştırması atlanır,
// sabit liste (bölüm 3.2'nin kopyası) yine denetlenir.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_ROOT = join(__dirname, '..');
const DOC_PATH = join(APP_ROOT, '../../../docs/kombin/magaza-gizlilik-beyani.md');

type CollectedDataType = {
  NSPrivacyCollectedDataType: string;
  NSPrivacyCollectedDataTypeLinked: boolean;
  NSPrivacyCollectedDataTypeTracking: boolean;
  NSPrivacyCollectedDataTypePurposes: string[];
};
type AccessedApiType = {
  NSPrivacyAccessedAPIType: string;
  NSPrivacyAccessedAPITypeReasons: string[];
};
type PrivacyManifest = {
  NSPrivacyTracking?: boolean;
  NSPrivacyTrackingDomains?: string[];
  NSPrivacyCollectedDataTypes?: CollectedDataType[];
  NSPrivacyAccessedAPITypes?: AccessedApiType[];
};
type AppJson = {
  expo: {
    ios?: { privacyManifests?: PrivacyManifest };
    android?: { blockedPermissions?: string[] };
    plugins?: (string | [string, Record<string, unknown>])[];
  };
  [key: string]: unknown;
};

const appJson = JSON.parse(readFileSync(join(APP_ROOT, 'app.json'), 'utf8')) as AppJson;
const manifest: PrivacyManifest = appJson.expo.ios?.privacyManifests ?? {};
const collected = manifest.NSPrivacyCollectedDataTypes ?? [];
const accessed = manifest.NSPrivacyAccessedAPITypes ?? [];

/** Gizlilik beyanı bölüm 3.2 (rev. 1.1): tür → "bağlı mı". */
const EXPECTED_COLLECTED: Record<string, boolean> = {
  NSPrivacyCollectedDataTypeEmailAddress: true,
  NSPrivacyCollectedDataTypeName: true,
  NSPrivacyCollectedDataTypeUserID: true,
  NSPrivacyCollectedDataTypeDeviceID: true,
  NSPrivacyCollectedDataTypeCoarseLocation: true,
  NSPrivacyCollectedDataTypePhotosorVideos: true,
  NSPrivacyCollectedDataTypeOtherUserContent: true,
  NSPrivacyCollectedDataTypeProductInteraction: true,
  NSPrivacyCollectedDataTypeOtherDataTypes: true,
  NSPrivacyCollectedDataTypeCrashData: false,
  NSPrivacyCollectedDataTypeOtherDiagnosticData: false,
};

/** Bölüm 2.3: toplanmayanlardan beyanda bilerek olmaması gerekenler. */
const NOT_COLLECTED = [
  'NSPrivacyCollectedDataTypePreciseLocation',
  'NSPrivacyCollectedDataTypeSearchHistory',
  'NSPrivacyCollectedDataTypeAdvertisingData',
  'NSPrivacyCollectedDataTypeContacts',
  'NSPrivacyCollectedDataTypePhoneNumber',
  'NSPrivacyCollectedDataTypeSensitiveInfo',
];

/** Apple'ın geçerli veri türü tanımlayıcıları (yazım hatası denetimi). */
const APPLE_DATA_TYPES = new Set(
  [
    'Name',
    'EmailAddress',
    'PhoneNumber',
    'PhysicalAddress',
    'OtherUserContactInfo',
    'Health',
    'Fitness',
    'PaymentInfo',
    'CreditInfo',
    'OtherFinancialInfo',
    'PreciseLocation',
    'CoarseLocation',
    'SensitiveInfo',
    'Contacts',
    'EmailsOrTextMessages',
    'PhotosorVideos',
    'AudioData',
    'GameplayContent',
    'CustomerSupport',
    'OtherUserContent',
    'BrowsingHistory',
    'SearchHistory',
    'UserID',
    'DeviceID',
    'PurchaseHistory',
    'ProductInteraction',
    'AdvertisingData',
    'OtherUsageData',
    'CrashData',
    'PerformanceData',
    'OtherDiagnosticData',
    'EnvironmentScanning',
    'Hands',
    'Head',
    'OtherDataTypes',
  ].map((type) => `NSPrivacyCollectedDataType${type}`),
);

/** Apple'ın gerekçe kodları, kategori başına (yanlış kategoriye kod yazılmasın). */
const APPLE_REASONS: Record<string, string[]> = {
  NSPrivacyAccessedAPICategoryFileTimestamp: ['DDA9.1', 'C617.1', '3B52.1', '0A2A.1'],
  NSPrivacyAccessedAPICategorySystemBootTime: ['35F9.1', '8FFB.1', '3D61.1'],
  NSPrivacyAccessedAPICategoryDiskSpace: ['85F4.1', 'E174.1', '7D9E.1', 'B728.1'],
  NSPrivacyAccessedAPICategoryActiveKeyboards: ['3EC4.1', '54BD.1'],
  NSPrivacyAccessedAPICategoryUserDefaults: ['CA92.1', '1C8F.1', 'C56D.1', 'AC6B.1'],
};

const reasonsOf = (category: string) =>
  accessed.find((item) => item.NSPrivacyAccessedAPIType === category)
    ?.NSPrivacyAccessedAPITypeReasons ?? [];

// ---------------------------------------------------------------------------------------------
// Kurulu bağımlılıkların manifestleri

function packageDir(name: string): string | null {
  for (const base of [join(APP_ROOT, 'node_modules'), join(APP_ROOT, '../../node_modules')]) {
    const dir = join(base, name);
    if (existsSync(join(dir, 'package.json'))) return dir;
  }
  return null;
}

const SKIP_DIRS = new Set(['node_modules', 'android', '__tests__', '.git']);

function findManifests(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) findManifests(join(dir, entry.name), out);
    } else if (entry.name === 'PrivacyInfo.xcprivacy') {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

type DependencyManifest = {
  file: string;
  apis: { category: string; reasons: string[] }[];
  /** Dosyadaki `NSPrivacyAccessedAPIType` anahtarı sayısı (ayrıştırıcı hepsini yakalamalı). */
  declaredApiCount: number;
  collectsData: boolean;
  tracking: boolean;
};

function parsePlistManifest(file: string): DependencyManifest {
  const xml = readFileSync(file, 'utf8');
  const apis: DependencyManifest['apis'] = [];
  const api =
    /<key>NSPrivacyAccessedAPIType<\/key>\s*<string>([^<]+)<\/string>\s*<key>NSPrivacyAccessedAPITypeReasons<\/key>\s*<array>([\s\S]*?)<\/array>/g;
  for (const match of xml.matchAll(api)) {
    const reasons = [...(match[2] ?? '').matchAll(/<string>([^<]+)<\/string>/g)].map(
      (m) => m[1] ?? '',
    );
    apis.push({ category: match[1] ?? '', reasons });
  }
  const collectedBlock =
    /<key>NSPrivacyCollectedDataTypes<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(xml);
  return {
    file,
    apis,
    declaredApiCount: (xml.match(/NSPrivacyAccessedAPIType<\/key>/g) ?? []).length,
    collectsData: /NSPrivacyCollectedDataType</.test(collectedBlock?.[1] ?? ''),
    tracking: /<key>NSPrivacyTracking<\/key>\s*<true\s*\/>/.test(xml),
  };
}

const appPackage = JSON.parse(readFileSync(join(APP_ROOT, 'package.json'), 'utf8')) as {
  dependencies: Record<string, string>;
};
const dependencyManifests: DependencyManifest[] = Object.keys(appPackage.dependencies)
  .map(packageDir)
  .filter((dir): dir is string => dir !== null)
  .flatMap((dir) => findManifests(dir))
  .map(parsePlistManifest);

// ---------------------------------------------------------------------------------------------

describe('iOS gizlilik manifesti (app.json → PrivacyInfo.xcprivacy)', () => {
  it('takip yok: NSPrivacyTracking false, takip alan adı listesi boş', () => {
    expect(manifest.NSPrivacyTracking).toBe(false);
    expect(manifest.NSPrivacyTrackingDomains).toEqual([]);
  });

  it('toplanan veri türleri gizlilik beyanı bölüm 3.2 ile birebir (tür ve "bağlı mı")', () => {
    const actual = Object.fromEntries(
      collected.map((item) => [
        item.NSPrivacyCollectedDataType,
        item.NSPrivacyCollectedDataTypeLinked,
      ]),
    );
    expect(actual).toEqual(EXPECTED_COLLECTED);
    expect(collected).toHaveLength(Object.keys(EXPECTED_COLLECTED).length); // tekrar yok
  });

  it('her türde takip false ve amaç yalnız App Functionality (bölüm 2: başka amaç seçilmez)', () => {
    for (const item of collected) {
      expect(item.NSPrivacyCollectedDataTypeTracking).toBe(false);
      expect(item.NSPrivacyCollectedDataTypePurposes).toEqual([
        'NSPrivacyCollectedDataTypePurposeAppFunctionality',
      ]);
    }
  });

  it('veri türü adları Apple tanımlayıcısıdır; toplanmayanlar (kesin konum, arama geçmişi...) yok', () => {
    for (const item of collected) {
      expect(APPLE_DATA_TYPES.has(item.NSPrivacyCollectedDataType)).toBe(true);
    }
    const types = collected.map((item) => item.NSPrivacyCollectedDataType);
    for (const type of NOT_COLLECTED) expect(types).not.toContain(type);
  });

  it('gerekçe kodları kendi kategorisinin Apple listesinde; kategori tekrarı yok', () => {
    const categories = accessed.map((item) => item.NSPrivacyAccessedAPIType);
    expect(new Set(categories).size).toBe(categories.length);
    for (const item of accessed) {
      const allowed = APPLE_REASONS[item.NSPrivacyAccessedAPIType];
      expect(allowed).toBeDefined();
      expect(item.NSPrivacyAccessedAPITypeReasons.length).toBeGreaterThan(0);
      for (const reason of item.NSPrivacyAccessedAPITypeReasons) expect(allowed).toContain(reason);
    }
  });

  it('beklenen gerekçeli API kategorileri: UserDefaults, dosya zaman damgası, disk alanı, açılış süresi', () => {
    expect(reasonsOf('NSPrivacyAccessedAPICategoryUserDefaults')).toContain('CA92.1');
    expect(reasonsOf('NSPrivacyAccessedAPICategoryFileTimestamp')).toContain('C617.1');
    expect(reasonsOf('NSPrivacyAccessedAPICategoryDiskSpace')).toContain('E174.1');
    expect(reasonsOf('NSPrivacyAccessedAPICategorySystemBootTime')).toContain('35F9.1');
    expect(reasonsOf('NSPrivacyAccessedAPICategoryActiveKeyboards')).toEqual([]);
  });
});

describe('bağımlılıkların kendi gizlilik manifestleri', () => {
  it('ayrıştırıcı her manifestteki bütün API girdilerini yakalar (biçim farkı sessizce atlanmaz)', () => {
    const mismatched = dependencyManifests
      .filter((dep) => dep.apis.length !== dep.declaredApiCount)
      .map((dep) => `${dep.file}: ${dep.apis.length}/${dep.declaredApiCount}`);
    expect(mismatched).toEqual([]);
    for (const dep of dependencyManifests) {
      for (const api of dep.apis) expect(api.reasons.length).toBeGreaterThan(0);
    }
  });

  it('React Native ve Expo modüllerinin manifestleri bulunur (tarama boş geçmez)', () => {
    expect(dependencyManifests.length).toBeGreaterThanOrEqual(3);
    const files = dependencyManifests.map((m) => m.file.replace(/\\/g, '/'));
    expect(files.some((f) => f.includes('/react-native/'))).toBe(true);
    expect(files.some((f) => f.includes('/expo-file-system/'))).toBe(true);
  });

  it('bağımlılıkların her gerekçeli API kategorisi ve gerekçesi uygulama manifestinde de var', () => {
    const missing: string[] = [];
    for (const dep of dependencyManifests) {
      for (const api of dep.apis) {
        const ours = reasonsOf(api.category);
        for (const reason of api.reasons) {
          if (!ours.includes(reason)) missing.push(`${api.category} ${reason} (${dep.file})`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('hiçbir bağımlılık takip yapmıyor ve kendi başına veri toplamıyor (varsa beyan güncellenir)', () => {
    const offenders = dependencyManifests
      .filter((dep) => dep.tracking || dep.collectsData)
      .map((dep) => dep.file);
    expect(offenders).toEqual([]);
  });
});

describe('Android ve iOS konum ayarı beyanla tutarlı (bölüm 0 "Konum hassasiyeti")', () => {
  it('Android kesin konum izni engelli; iOS azaltılmış doğruluk varsayılan', () => {
    expect(appJson.expo.android?.blockedPermissions).toContain(
      'android.permission.ACCESS_FINE_LOCATION',
    );
    const location = appJson.expo.plugins?.find(
      (plugin): plugin is [string, Record<string, unknown>] =>
        Array.isArray(plugin) && plugin[0] === 'expo-location',
    );
    expect(location?.[1].isIosReducedAccuracyByDefault).toBe(true);
    expect(location?.[1].locationFullAccuracyPermission).toBe(false);
  });
});

const doc = existsSync(DOC_PATH) ? readFileSync(DOC_PATH, 'utf8') : null;
const withDoc = doc ? it : it.skip;

describe('gizlilik beyanı belgesiyle karşılaştırma (yalnız Tomodachi çalışma alanında)', () => {
  const section = (from: string, to: string) => {
    const text = doc ?? '';
    const start = text.indexOf(from);
    const end = text.indexOf(to, start + 1);
    return start < 0 ? '' : text.slice(start, end < 0 ? undefined : end);
  };

  withDoc('bölüm 3.2 tablosu manifestteki türlerle ve "bağlı mı" değerleriyle aynı', () => {
    const rows = [
      ...section('### 3.2', '### 3.3').matchAll(
        /\|\s*`(NSPrivacyCollectedDataType\w+)`\s*\|\s*(true|false)\s*\|/g,
      ),
    ];
    expect(rows.length).toBeGreaterThan(0);
    const fromDoc = Object.fromEntries(rows.map((row) => [row[1], row[2] === 'true']));
    expect(fromDoc).toEqual(EXPECTED_COLLECTED);
  });

  withDoc('bölüm 3.1: takip false, takip alan adları boş', () => {
    const top = section('### 3.1', '### 3.2');
    expect(top).toMatch(/`NSPrivacyTracking`\s*\|\s*`false`/);
    expect(top).toMatch(/`NSPrivacyTrackingDomains`\s*\|\s*boş dizi/);
  });

  withDoc(
    'bölüm 3.3: belgedeki her kategori (kullanılmayan hariç) ve gerekçe kodu manifestte var',
    () => {
      const rows = section('### 3.3', '**Y1c')
        .split('\n')
        .filter((line) => line.startsWith('| `NSPrivacy'));
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        const category = /`(NSPrivacyAccessedAPICategory\w+)`/.exec(row)?.[1] ?? '';
        const codes = [...row.matchAll(/`([0-9A-F]{4}\.\d)`/g)].map((m) => m[1]);
        if (/Kullanılmıyor/.test(row)) {
          expect(reasonsOf(category)).toEqual([]);
          continue;
        }
        expect(codes.length).toBeGreaterThan(0);
        for (const code of codes) expect(reasonsOf(category)).toContain(code);
      }
    },
  );
});

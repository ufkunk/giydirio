// Jest ortak sahteleri. Yerel modüller (güvenli depo, AsyncStorage, ağ durumu) bellekte taklit
// edilir; testler gerçek cihaz deposuna dokunmaz.
/* eslint-disable @typescript-eslint/no-require-imports */

jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
    getItemAsync: jest.fn((key: string) => Promise.resolve(store.get(key) ?? null)),
    setItemAsync: jest.fn((key: string, value: string) => {
      store.set(key, value);
      return Promise.resolve();
    }),
    deleteItemAsync: jest.fn((key: string) => {
      store.delete(key);
      return Promise.resolve();
    }),
    __store: store,
  };
});

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

jest.mock('expo-network', () => ({
  getNetworkStateAsync: jest.fn(() =>
    Promise.resolve({ isConnected: true, isInternetReachable: true }),
  ),
  addNetworkStateListener: jest.fn(() => ({ remove: jest.fn() })),
  useNetworkState: jest.fn(() => ({ isConnected: true, isInternetReachable: true })),
}));

// Dosya sistemi (yükleme kuyruğunun yerel kopyaları): bellek içi küme. `__files` testlerden okunur.
jest.mock('expo-file-system', () => {
  const files = new Set<string>();
  const uriOf = (parts: unknown[]) =>
    parts
      .map((part) =>
        typeof part === 'string' ? part : (part as { uri: string }).uri.replace(/\/$/, ''),
      )
      .join('/');
  class File {
    readonly uri: string;
    constructor(...parts: unknown[]) {
      this.uri = uriOf(parts);
    }
    get exists() {
      return files.has(this.uri);
    }
    get size() {
      return 1024;
    }
    delete() {
      files.delete(this.uri);
    }
    create() {
      files.add(this.uri);
    }
    /** Adında "bozuk" geçen dosya okunamaz; diğerlerinin özeti adresinden türetilir. */
    digest() {
      if (this.uri.includes('bozuk')) return Promise.reject(new Error('okunamadı'));
      let hash = 0;
      for (const char of this.uri) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
      return Promise.resolve(hash.toString(16).padStart(64, '0'));
    }
    move(target: { uri: string }) {
      files.delete(this.uri);
      files.add(target.uri);
      return Promise.resolve();
    }
  }
  class Directory {
    readonly uri: string;
    constructor(...parts: unknown[]) {
      this.uri = uriOf(parts);
    }
    get exists() {
      return [...files].some((file) => file.startsWith(`${this.uri}/`));
    }
    create() {}
    delete() {
      for (const file of [...files]) if (file.startsWith(`${this.uri}/`)) files.delete(file);
    }
    list() {
      return [...files]
        .filter(
          (file) =>
            file.startsWith(`${this.uri}/`) && !file.slice(this.uri.length + 1).includes('/'),
        )
        .map((file) => new File(file));
    }
  }
  return {
    File,
    Directory,
    Paths: { document: { uri: 'file:///doc' }, cache: { uri: 'file:///cache' } },
    __files: files,
  };
});

jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: jest.fn(() => Promise.resolve({ canceled: true, assets: null })),
  // P-11 "Fotoğraf çek": izin yalnız düğmeye dokununca istenir (varsayılan verildi).
  launchCameraAsync: jest.fn(() => Promise.resolve({ canceled: true, assets: null })),
  requestCameraPermissionsAsync: jest.fn(() =>
    Promise.resolve({ status: 'granted', granted: true, canAskAgain: true }),
  ),
}));

// Konum: varsayılan "izin sorulmadı", konum İstanbul'un biraz dışı (yuvarlama denetimi için kesirli).
jest.mock('expo-location', () => ({
  Accuracy: { Lowest: 1, Low: 2, Balanced: 3, High: 4 },
  getForegroundPermissionsAsync: jest.fn(() =>
    Promise.resolve({ status: 'undetermined', granted: false, canAskAgain: true }),
  ),
  requestForegroundPermissionsAsync: jest.fn(() =>
    Promise.resolve({ status: 'granted', granted: true, canAskAgain: true }),
  ),
  getCurrentPositionAsync: jest.fn(() =>
    Promise.resolve({ coords: { latitude: 41.012345, longitude: 28.987654 } }),
  ),
  getLastKnownPositionAsync: jest.fn(() => Promise.resolve(null)),
}));

jest.mock('expo-crypto', () => {
  let counter = 0;
  return {
    randomUUID: jest.fn(() => {
      counter += 1;
      return `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
    }),
  };
});

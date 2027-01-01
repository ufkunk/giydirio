// Kalıcı yükleme kuyruğu motoru (mimari 8.5; sözleşme 8.1 "İstemci kuyruk davranışı", 8.8 "Kaldır").
// Bağımlılıklar sahtedir: disk (bellek içi), dosyalar (küme), ağ (elle çözülen sözler), saat (Jest).
import type { WardrobeItem } from '@kombin/contract';
import { ApiError, NetworkError } from '../src/api/errors';
import {
  DEFAULT_RETRY_AFTER_SECONDS,
  NETWORK_BACKOFF_MS,
  POLL_INTERVAL_MS,
  UPLOAD_QUEUE_STORAGE_KEY,
  UploadEngine,
  type EngineDeps,
} from '../src/upload/engine';
import { localFileName } from '../src/upload/localFile';
import type { PreparedPhoto, QueueEntry } from '../src/upload/types';
import { removeFailed } from '../src/wardrobe/failedItem';

const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function photo(n: number): PreparedPhoto {
  return {
    id: uuid(n),
    fileName: `IMG_${n}.jpg`,
    fileUri: `file:///doc/kombin-uploads/${uuid(n)}.jpg`,
    sourceHash: String(n).padStart(64, '0'),
  };
}

export function serverItem(
  id: string,
  clientUploadId: string,
  status: WardrobeItem['status'] = 'PROCESSING',
): WardrobeItem {
  return {
    id,
    clientUploadId,
    status,
    photo: null,
    cleanupStatus: null,
    preferredView: 'CUTOUT',
    activeView: null,
    cutout: null,
    category: null,
    colors: [],
    seasons: [],
    activities: [],
    suggestedColor: null,
    isTagged: false,
    isDirty: false,
    createdAt: '2026-12-16T08:00:00.000Z',
    updatedAt: '2026-12-16T08:00:00.000Z',
  };
}

function apiError(status: number, code: string, retryAfterSeconds: number | null = null) {
  return new ApiError({
    status,
    code,
    message: `${code} metni`,
    retryAfterSeconds,
  });
}

interface Pending {
  entry: QueueEntry;
  resolve: (item: WardrobeItem) => void;
  reject: (error: unknown) => void;
}

function createHarness() {
  const store = new Map<string, string>();
  const files = new Set<string>();
  const pending: Pending[] = [];
  const state = { online: true, session: OWNER as string | null };
  let serverCounter = 1000;
  const deps: EngineDeps & {
    upload: jest.Mock;
    duplicateCheck: jest.Mock;
    fetchItems: jest.Mock;
    deleteItem: jest.Mock;
    onServerChange: jest.Mock;
  } = {
    storage: {
      getItem: (key) => Promise.resolve(store.get(key) ?? null),
      setItem: (key, value) => {
        store.set(key, value);
        return Promise.resolve();
      },
      removeItem: (key) => {
        store.delete(key);
        return Promise.resolve();
      },
    },
    now: () => Date.now(),
    isOnline: () => state.online,
    sessionOwner: () => state.session,
    upload: jest.fn(
      (entry: QueueEntry) =>
        new Promise<WardrobeItem>((resolve, reject) => pending.push({ entry, resolve, reject })),
    ),
    duplicateCheck: jest.fn(() => Promise.resolve([])),
    fetchItems: jest.fn(() => Promise.resolve([])),
    deleteItem: jest.fn(() => Promise.resolve()),
    locateFile: (name) => `file:///doc/kombin-uploads/${name}`,
    fileExists: (uri) => files.has(uri),
    deleteFile: (uri) => {
      files.delete(uri);
    },
    deleteAllFiles: () => files.clear(),
    listFiles: () => [...files],
    deleteTempFiles: jest.fn(),
    onServerChange: jest.fn(),
  };
  const engine = new UploadEngine(deps);
  return {
    engine,
    deps,
    store,
    files,
    pending,
    state,
    /** Yeni fotoğrafları kuyruğa ekler (yerel kopyaları "diske" yazar). */
    add(numbers: number[], duplicateChecked = true) {
      const photos = numbers.map(photo);
      for (const p of photos) files.add(p.fileUri);
      engine.enqueue(photos, { duplicateChecked });
      return photos;
    },
    /** Süren ilk isteği kabul eder (`202`). */
    accept(index = 0) {
      const [request] = pending.splice(index, 1);
      if (!request) throw new Error('süren istek yok');
      serverCounter += 1;
      request.resolve(serverItem(uuid(serverCounter), request.entry.id));
    },
    fail(error: unknown, index = 0) {
      const [request] = pending.splice(index, 1);
      if (!request) throw new Error('süren istek yok');
      request.reject(error);
    },
    stored() {
      const raw = store.get(UPLOAD_QUEUE_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as { owner: string; data: { entries: QueueEntry[] } }) : null;
    },
  };
}

async function flush() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-16T09:00:00.000Z') });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('kalıcılık ve kullanıcıya bağlılık', () => {
  it('kuyruk sahibinin kimliğiyle diske yazılır; aynı sahip açılışta kaldığı yerden sürer', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1, 2, 3]);
    await h.engine.flushForTests();
    expect(h.stored()?.owner).toBe(OWNER);
    expect(h.stored()?.data.entries).toHaveLength(3);

    // Uygulama kapanıp açıldı: gönderilmemişler "Yüklenemedi" listesinde yeniden denenebilir.
    const reopened = new UploadEngine({ ...h.deps });
    await reopened.load(OWNER);
    const entries = reopened.getSnapshot().entries;
    expect(entries).toHaveLength(3);
    expect(entries.every((entry) => entry.state === 'failed' && entry.failure === 'retry')).toBe(
      true,
    );
    expect(h.files.size).toBe(3);
    expect(reopened.retryAll()).toBe(3);
    expect(reopened.getSnapshot().entries.filter((e) => e.state === 'uploading')).toHaveLength(2);
  });

  it('başka kullanıcının veya etiketsiz kuyruğu açılışta silinir (kayıt + yerel kopyalar)', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1, 2]);
    await h.engine.flushForTests();

    const other = new UploadEngine({ ...h.deps, sessionOwner: () => OTHER });
    await other.load(OTHER);
    expect(other.getSnapshot().entries).toHaveLength(0);
    expect(h.store.has(UPLOAD_QUEUE_STORAGE_KEY)).toBe(false);
    expect(h.files.size).toBe(0);

    const h2 = createHarness();
    await h2.engine.load(OWNER);
    h2.add([5]);
    await h2.engine.flushForTests();
    const untagged = new UploadEngine({ ...h2.deps });
    await untagged.load(null);
    expect(untagged.getSnapshot().entries).toHaveLength(0);
    expect(h2.files.size).toBe(0);
  });

  it('clear() (çıkış / farklı kullanıcı) kuyruğu, kaydı ve kopyaları siler; süren yanıt yok sayılır', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1, 2, 3]);
    expect(h.pending).toHaveLength(2);
    await h.engine.clear();
    expect(h.engine.getSnapshot().entries).toHaveLength(0);
    expect(h.store.has(UPLOAD_QUEUE_STORAGE_KEY)).toBe(false);
    expect(h.files.size).toBe(0);
    h.accept();
    await flush();
    expect(h.engine.getSnapshot().entries).toHaveLength(0);
    expect(h.deps.onServerChange).not.toHaveBeenCalled();
  });

  it('oturum sahibi kuyruğun sahibi değilse gönderilmez', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.state.session = null;
    h.files.add(photo(1).fileUri);
    h.engine.enqueue([photo(1)], { duplicateChecked: true });
    // Oturum yokken eklenen fotoğraf kuyruğa alınmaz, kopyası silinir.
    expect(h.engine.getSnapshot().entries).toHaveLength(0);
    expect(h.files.size).toBe(0);

    h.state.session = OWNER;
    h.add([2]);
    expect(h.pending).toHaveLength(1);
    // 401: istemci oturumu yanıt dönmeden düşürür (session.handleUnauthorized); satır sırada kalır.
    h.state.session = null;
    h.fail(apiError(401, 'UNAUTHORIZED'));
    await flush();
    expect(h.engine.getSnapshot().entries[0]?.state).toBe('queued');
    // Başka bir kullanıcı (temizleyiciden önce) kuyruğu sürdüremez.
    h.state.session = OTHER;
    h.engine.resume();
    await flush();
    expect(h.deps.upload).toHaveBeenCalledTimes(1);
    // Aynı kullanıcı yeniden girince aynı anahtarla sürer.
    h.state.session = OWNER;
    h.engine.resume();
    expect(h.deps.upload).toHaveBeenCalledTimes(2);
    expect((h.deps.upload.mock.calls[1]?.[0] as QueueEntry).id).toBe(uuid(2));
  });
});

describe('A24: uygulama klasörünün yolu değişti (iOS güncellemesi)', () => {
  const OLD_DIR = 'file:///var/containers/ESKI/Library/Caches/kombin-uploads/';

  /** Satırlar eski klasör yoluyla kayıtlı, dosyalar yeni klasörde. */
  async function moved(numbers: number[], uriOf = (n: number) => `${OLD_DIR}${uuid(n)}.jpg`) {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.state.online = false;
    h.add(numbers);
    await h.engine.flushForTests();
    const record = h.stored()!;
    const entries = record.data.entries.map((entry, i) => ({
      ...entry,
      fileUri: uriOf(numbers[i]!),
    }));
    h.store.set(
      UPLOAD_QUEUE_STORAGE_KEY,
      JSON.stringify({ ...record, data: { ...record.data, entries } }),
    );
    h.state.online = true;
    return h;
  }

  it('satır yeni klasörde bulunur, gönderilir ve kayda yeni yol yazılır', async () => {
    const h = await moved([1]);
    const reopened = new UploadEngine(h.deps);
    await reopened.load(OWNER);
    expect(h.files.has(photo(1).fileUri)).toBe(true);
    expect(reopened.retry(uuid(1))).toBe(true);
    expect(h.pending[0]?.entry.fileUri).toBe(photo(1).fileUri);
    await reopened.flushForTests();
    expect(h.stored()?.data.entries[0]?.fileUri).toBe(photo(1).fileUri);
  });

  it('dosya yeni klasörde de yoksa satır "Yüklenemedi" kalır, gönderilmez', async () => {
    const h = await moved([1]);
    h.files.clear();
    const reopened = new UploadEngine(h.deps);
    await reopened.load(OWNER);
    const entry = reopened.getSnapshot().entries[0]!;
    expect(entry.state).toBe('failed');
    expect(reopened.hasLocalFile(entry)).toBe(false);
    expect(reopened.retry(entry.id)).toBe(false);
    expect(h.deps.upload).not.toHaveBeenCalled();
  });

  it('"Kaldır" dosyayı yeni yoldan siler', async () => {
    const h = await moved([1, 2]);
    const reopened = new UploadEngine(h.deps);
    await reopened.load(OWNER);
    await reopened.remove(uuid(1));
    expect([...h.files]).toEqual([photo(2).fileUri]);
  });

  it('başka sahibin satırları yeni yoldan silinir (toplu silmeye dayanmadan)', async () => {
    const h = await moved([1, 2]);
    const other = new UploadEngine({ ...h.deps, deleteAllFiles: () => undefined });
    await other.load(OTHER);
    expect(h.files.size).toBe(0);
  });

  it.each([
    ['null', null],
    ['..', `${OLD_DIR}..`],
    ['kaçışlı ayraç', `${OLD_DIR}..%2Fgizli.jpg`],
    ['ters eğik çizgi', `${OLD_DIR}..\\gizli.jpg`],
    ['boş', ''],
  ])('yol %s: satırın kopyası yok sayılır, klasör dışına çıkılmaz', async (_name, fileUri) => {
    const h = await moved([1], () => fileUri as string);
    const locateFile = jest.fn(h.deps.locateFile);
    const reopened = new UploadEngine({ ...h.deps, locateFile });
    await reopened.load(OWNER);
    expect(reopened.getSnapshot().entries).toMatchObject([{ id: uuid(1), fileUri: null }]);
    expect(locateFile).not.toHaveBeenCalled();
  });
});

describe('A19 K-D: kayıt okunamıyor (disk hatası)', () => {
  /** Kayıtta bir satır var; yeni motorun okumaları `fail` iken hata verir. */
  async function unreadable() {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.state.online = false;
    h.add([1]);
    await h.engine.flushForTests();
    const disk = { fail: true };
    const engine = new UploadEngine({
      ...h.deps,
      storage: {
        ...h.deps.storage,
        getItem: (key) =>
          disk.fail ? Promise.reject(new Error('disk')) : h.deps.storage.getItem(key),
      },
    });
    await engine.load(OWNER);
    return { h, engine, disk, record: h.store.get(UPLOAD_QUEUE_STORAGE_KEY) };
  }

  it('dosya ve kayıt durur; sonraki resume okur, hazırlanan seçimi silmez', async () => {
    const { h, engine, disk, record } = await unreadable();
    engine.resume();
    await flush();
    expect(h.files.has(photo(1).fileUri)).toBe(true);
    expect(h.store.get(UPLOAD_QUEUE_STORAGE_KEY)).toBe(record);
    h.files.add(photo(9).fileUri);
    disk.fail = false;
    engine.resume();
    await flush();
    expect(engine.getSnapshot().entries).toMatchObject([{ id: uuid(1), state: 'failed' }]);
    expect(h.files.has(photo(9).fileUri)).toBe(true);
  });

  it('A24: okuma durumu değişince aboneler haber alır; yeniden okurken `unreadable` kalır', async () => {
    const { h, disk } = await unreadable();
    const engine = new UploadEngine({
      ...h.deps,
      storage: {
        ...h.deps.storage,
        getItem: (key) =>
          disk.fail ? Promise.reject(new Error('disk')) : h.deps.storage.getItem(key),
      },
    });
    const seen: string[] = [];
    engine.subscribe(() => seen.push(engine.getReadState()));
    const first = engine.load(OWNER);
    expect(engine.getReadState()).toBe('reading');
    await first;
    expect(seen).toEqual(['unreadable']);
    disk.fail = false;
    engine.resume();
    expect(engine.getReadState()).toBe('unreadable');
    await flush();
    expect(engine.getReadState()).toBe('ready');
    expect(seen.at(-1)).toBe('ready');
    // Sahip etiketi okunamadı.
    await engine.load(undefined);
    expect(seen.at(-1)).toBe('unreadable');
    await engine.clear();
    expect(seen.at(-1)).toBe('ready');
  });

  it('arada eklenen seçim eski kaydın üzerine yazmaz, okununca ona katılır', async () => {
    const { h, engine, disk, record } = await unreadable();
    h.files.add(photo(2).fileUri);
    engine.enqueue([photo(2)], { duplicateChecked: true });
    await flush();
    await engine.flushForTests();
    expect(engine.getSnapshot().entries).toHaveLength(1);
    expect(h.store.get(UPLOAD_QUEUE_STORAGE_KEY)).toBe(record);
    disk.fail = false;
    engine.resume();
    await flush();
    await engine.flushForTests();
    expect(engine.getSnapshot().entries).toMatchObject([
      { id: uuid(1), state: 'failed' },
      { id: uuid(2), state: 'queued' },
    ]);
    expect(h.stored()?.data.entries).toHaveLength(2);
    expect(h.files.size).toBe(2);
  });
});

describe('A25: içeriği bozuk kayıt', () => {
  type Stored = { data: { entries: unknown[] } };
  const withRow = (row: unknown) => (record: Stored) =>
    JSON.stringify({
      ...record,
      data: { ...record.data, entries: [...record.data.entries, row] },
    });
  it.each<[string, (record: Stored) => string]>([
    ['geçersiz JSON', (record) => JSON.stringify(record).slice(0, -1)],
    ['null satır', withRow(null)],
    ['metin satır', withRow('satır')],
    ['dizi satır', withRow([])],
    ['sürüm 2', (record) => JSON.stringify({ ...record, version: 2 })],
    ['sürüm eksik', (record) => JSON.stringify({ ...record, version: undefined })],
  ])('%s: bütünüyle silinir, yeni fotoğraf gönderilir', async (_name, corrupt) => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.state.online = false;
    h.add([1]);
    await h.engine.flushForTests();
    h.store.set(UPLOAD_QUEUE_STORAGE_KEY, corrupt(h.stored()!));
    const reopened = new UploadEngine(h.deps);
    await reopened.load(OWNER);
    expect(reopened.getReadState()).toBe('ready');
    expect(reopened.getSnapshot().entries).toHaveLength(0);
    expect(h.store.has(UPLOAD_QUEUE_STORAGE_KEY)).toBe(false);
    expect(h.files.size).toBe(0);
    h.files.add(photo(2).fileUri);
    reopened.enqueue([photo(2)], { duplicateChecked: true });
    await reopened.flushForTests();
    expect(h.stored()?.data.entries).toMatchObject([{ id: uuid(2) }]);
    h.state.online = true;
    reopened.resume();
    expect(h.pending.map((request) => request.entry.id)).toEqual([uuid(2)]);
  });

  it.each<[string, (row: QueueEntry) => object]>([
    ['boş nesne', () => ({})],
    ['kimlik eksik', (row) => ({ ...row, id: undefined })],
    ['durum eksik', (row) => ({ ...row, state: undefined })],
    ['dosya yolu eksik', (row) => ({ ...row, fileUri: undefined })],
  ])('iç alanı eksik satır (%s) kaydı bozmaz: sağlam satırlar gönderilir', async (_name, strip) => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.state.online = false;
    h.add([1, 3]);
    await h.engine.flushForTests();
    const record = h.stored()!;
    const [first, last] = record.data.entries;
    const partial = strip({ ...first!, id: uuid(2), fileUri: photo(2).fileUri });
    h.store.set(
      UPLOAD_QUEUE_STORAGE_KEY,
      JSON.stringify({ ...record, data: { ...record.data, entries: [first, partial, last] } }),
    );
    h.state.online = true;
    const reopened = new UploadEngine(h.deps);
    await reopened.load(OWNER);
    await reopened.flushForTests();
    const healthy = [uuid(1), uuid(3)].map((id) => expect.objectContaining({ id }) as unknown);
    expect(reopened.getSnapshot().entries).toEqual(expect.arrayContaining(healthy));
    expect(h.stored()?.data.entries).toEqual(expect.arrayContaining(healthy));
    expect([...h.files]).toEqual([photo(1).fileUri, photo(3).fileUri]);
    expect(reopened.retry(uuid(1))).toBe(true);
    expect(reopened.retry(uuid(3))).toBe(true);
    expect(h.pending.map((request) => request.entry.id)).toEqual([uuid(1), uuid(3)]);
  });
});

describe('A25: kuyruk kaydı silinemedi (disk hatası)', () => {
  /** Kayıtta bir satır varken çıkış yapıldı; `disk.fail` iken silme hata verir. */
  async function signedOutWithLeftover() {
    const h = createHarness();
    const disk = { fail: true };
    const removeItem = jest.fn((key: string) =>
      disk.fail ? Promise.reject(new Error('disk')) : h.deps.storage.removeItem(key),
    );
    const engine = new UploadEngine({ ...h.deps, storage: { ...h.deps.storage, removeItem } });
    await engine.load(OWNER);
    h.state.online = false;
    h.files.add(photo(1).fileUri);
    engine.enqueue([photo(1)], { duplicateChecked: true });
    await engine.flushForTests();
    h.state.session = null;
    await engine.clear();
    expect(h.stored()?.data.entries).toHaveLength(1);
    expect(h.files.size).toBe(0);
    expect(engine.getReadState()).toBe('ready');
    return { h, engine, disk, removeItem };
  }

  it('çıkış tamamlanır; her resume yeniden dener, silinince bırakır', async () => {
    const { h, engine, disk, removeItem } = await signedOutWithLeftover();
    engine.resume();
    await engine.flushForTests();
    expect(removeItem).toHaveBeenCalledTimes(2);
    disk.fail = false;
    engine.resume();
    await engine.flushForTests();
    expect(h.store.has(UPLOAD_QUEUE_STORAGE_KEY)).toBe(false);
    engine.resume();
    await engine.flushForTests();
    expect(removeItem).toHaveBeenCalledTimes(3);
  });

  it('yeni oturumun kaydı eskisinin yerini alır; yeniden deneme onu silmez', async () => {
    const { h, engine, disk, removeItem } = await signedOutWithLeftover();
    h.state.session = OTHER;
    disk.fail = false;
    // Yeniden deneme sıradayken yeni seçim yazılır.
    engine.resume();
    h.files.add(photo(2).fileUri);
    engine.enqueue([photo(2)], { duplicateChecked: true });
    engine.resume();
    await engine.flushForTests();
    engine.resume();
    await engine.flushForTests();
    expect(removeItem).toHaveBeenCalledTimes(2);
    expect(h.stored()).toMatchObject({ owner: OTHER, data: { entries: [{ id: uuid(2) }] } });
    expect(h.stored()?.data.entries).toHaveLength(1);
  });

  it('aynı oturumda yeniden okunursa aynı kişinin kuyruğuna da karışmaz', async () => {
    const { h, engine } = await signedOutWithLeftover();
    h.state.session = OWNER;
    await engine.load(OWNER);
    expect(engine.getSnapshot().entries).toHaveLength(0);
    // Silme hâlâ hata veriyor: üzerine boş kuyruk yazılır.
    engine.resume();
    await engine.flushForTests();
    expect(h.stored()).toMatchObject({ owner: OWNER, data: { entries: [] } });
  });

  it('açılışta başka sahibin kaydı silinemezse de yeniden denenir', async () => {
    const { h, disk, removeItem } = await signedOutWithLeftover();
    const engine = new UploadEngine({ ...h.deps, storage: { ...h.deps.storage, removeItem } });
    await engine.load(null);
    expect(h.stored()).not.toBeNull();
    disk.fail = false;
    engine.resume();
    await engine.flushForTests();
    expect(h.stored()).toBeNull();
  });
});

describe('gönderim', () => {
  it('aynı anda en çok 2 yükleme; her fotoğraf kendi Idempotency-Key (satır kimliği) ile', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1, 2, 3, 4]);
    expect(h.deps.upload).toHaveBeenCalledTimes(2);
    h.accept();
    await flush();
    expect(h.deps.upload).toHaveBeenCalledTimes(3);
    const keys = h.deps.upload.mock.calls.map(([entry]) => (entry as QueueEntry).id);
    expect(keys).toEqual([uuid(1), uuid(2), uuid(3)]);
    expect(h.engine.getSnapshot().progress).toEqual({ total: 4, uploaded: 1 });
  });

  it('bağlantı yokken bekler ("Yüklenemedi" olmaz); bağlantı gelince sürer', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.state.online = false;
    h.add([1]);
    expect(h.deps.upload).not.toHaveBeenCalled();
    expect(h.engine.getSnapshot().entries[0]?.state).toBe('queued');
    h.state.online = true;
    h.engine.resume();
    expect(h.deps.upload).toHaveBeenCalledTimes(1);
  });

  it('ağ hatasında satır sırada kalır, kısa beklemeden sonra aynı anahtarla yeniden gönderilir', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1]);
    h.fail(new NetworkError());
    await flush();
    expect(h.engine.getSnapshot().entries[0]?.state).toBe('queued');
    jest.advanceTimersByTime(NETWORK_BACKOFF_MS);
    expect(h.deps.upload).toHaveBeenCalledTimes(2);
    expect((h.deps.upload.mock.calls[1]?.[0] as QueueEntry).id).toBe(uuid(1));
  });

  it.each(['RATE_LIMITED', 'UPLOAD_PROCESSING_LIMIT'])(
    '429 %s: Retry-After kadar bekler, aynı anahtarla sürer, "Yüklenemedi"ye alınmaz',
    async (code) => {
      const h = createHarness();
      await h.engine.load(OWNER);
      h.add([1]);
      h.fail(apiError(429, code, 12));
      await flush();
      const entry = h.engine.getSnapshot().entries[0];
      expect(entry?.state).toBe('waiting');
      expect(entry?.waitReason).toBe(code === 'RATE_LIMITED' ? 'rate' : 'processing');
      jest.advanceTimersByTime(11_000);
      expect(h.deps.upload).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(1_000);
      expect(h.deps.upload).toHaveBeenCalledTimes(2);
      expect((h.deps.upload.mock.calls[1]?.[0] as QueueEntry).id).toBe(uuid(1));
    },
  );

  it('Retry-After yoksa 30 sn beklenir', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1]);
    h.fail(apiError(429, 'UPLOAD_PROCESSING_LIMIT'));
    await flush();
    jest.advanceTimersByTime(DEFAULT_RETRY_AFTER_SECONDS * 1000 - 1);
    expect(h.deps.upload).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    expect(h.deps.upload).toHaveBeenCalledTimes(2);
  });

  it('429 UPLOAD_FAILURE_LIMIT: kuyruk durur, kalanlar "Yüklenemedi"; Tekrar dene Retry-After dolana kadar pasif', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1, 2, 3, 4]);
    h.fail(apiError(429, 'UPLOAD_FAILURE_LIMIT', 3600));
    await flush();
    const snapshot = h.engine.getSnapshot();
    expect(snapshot.stop?.code).toBe('UPLOAD_FAILURE_LIMIT');
    // 1 reddedilen + 2 sıradaki "Yüklenemedi"; süren istek kendi yanıtıyla sonuçlanır.
    expect(snapshot.entries.filter((e) => e.state === 'failed')).toHaveLength(3);
    expect(h.engine.retryAvailability()).toMatchObject({ enabled: false, reason: 'limit' });
    expect(h.engine.retry(uuid(1))).toBe(false);
    expect(h.engine.retryAll()).toBe(0);
    jest.advanceTimersByTime(3600 * 1000);
    expect(h.engine.retryAvailability().enabled).toBe(true);
    expect(h.engine.retry(uuid(1))).toBe(true);
  });

  it('503 UPLOADS_PAUSED: kuyruk durur, Tekrar dene açık kalır', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1, 2, 3]);
    h.fail(apiError(503, 'UPLOADS_PAUSED', 3600));
    await flush();
    expect(h.engine.getSnapshot().stop?.code).toBe('UPLOADS_PAUSED');
    expect(h.engine.getSnapshot().entries.filter((e) => e.state === 'failed')).toHaveLength(2);
    expect(h.engine.retryAvailability().enabled).toBe(true);
    expect(h.deps.upload).toHaveBeenCalledTimes(2);
    expect(h.engine.retryAll()).toBe(2);
    expect(h.engine.getSnapshot().stop).toBeNull();
  });

  it('409 WARDROBE_FULL: kalanlar "Gardırobun dolu"; yer açılınca (stats) Tekrar dene açılır', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1, 2, 3]);
    h.fail(apiError(409, 'WARDROBE_FULL'));
    await flush();
    const failed = h.engine.getSnapshot().entries.filter((e) => e.state === 'failed');
    expect(failed.map((e) => e.failure)).toEqual(['full', 'full']);
    expect(h.engine.retryAvailability()).toMatchObject({ enabled: false, reason: 'full' });
    h.engine.notifyCapacity(300, 300);
    expect(h.engine.retryAvailability().enabled).toBe(false);
    h.engine.notifyCapacity(298, 300);
    expect(h.engine.retryAvailability().enabled).toBe(true);
  });

  it.each([
    [413, 'PAYLOAD_TOO_LARGE'],
    [422, 'IMAGE_TOO_LARGE'],
    [422, 'UNSUPPORTED_IMAGE_TYPE'],
  ])('%i %s: o dosya adıyla "Eklenmedi", diğerleri sürer, sayaca girmez', async (status, code) => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1, 2, 3]);
    h.fail(apiError(status, code));
    await flush();
    const snapshot = h.engine.getSnapshot();
    expect(snapshot.rejected).toEqual([
      { id: uuid(1), fileName: 'IMG_1.jpg', reason: `${code} metni` },
    ]);
    expect(snapshot.entries.map((e) => e.id)).toEqual([uuid(2), uuid(3)]);
    expect(snapshot.progress.total).toBe(2);
    expect(snapshot.stop).toBeNull();
    expect(h.deps.upload).toHaveBeenCalledTimes(3);
    expect(h.files.has(photo(1).fileUri)).toBe(false);
  });

  it('kabul edilen parça READY olunca satır biter ve kopya silinir; FAILED olursa "Yüklenemedi"', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1, 2]);
    h.accept();
    h.accept();
    await flush();
    const sent = h.engine.getSnapshot().entries;
    expect(sent.every((e) => e.state === 'sent')).toBe(true);
    const [first, second] = sent;
    h.deps.fetchItems.mockResolvedValueOnce([
      serverItem(first!.serverItemId!, first!.id, 'READY'),
      serverItem(second!.serverItemId!, second!.id, 'FAILED'),
    ]);
    jest.advanceTimersByTime(POLL_INTERVAL_MS);
    await flush();
    const after = h.engine.getSnapshot();
    expect(after.entries).toHaveLength(1);
    expect(after.entries[0]).toMatchObject({ id: uuid(2), state: 'failed', failure: 'retry' });
    expect(h.files.has(photo(1).fileUri)).toBe(false);
    expect(h.files.has(photo(2).fileUri)).toBe(true);
    expect(after.progress.uploaded).toBe(1);
  });

  it('bağlantısız seçim ilk gönderimden önce kopya denetiminden geçer; eşleşen bekletilir', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.deps.duplicateCheck.mockResolvedValueOnce([photo(1).sourceHash]);
    h.add([1, 2], false);
    await flush();
    const snapshot = h.engine.getSnapshot();
    expect(snapshot.entries.find((e) => e.id === uuid(1))?.state).toBe('duplicate');
    expect(h.deps.upload).toHaveBeenCalledTimes(1);
    expect((h.deps.upload.mock.calls[0]?.[0] as QueueEntry).id).toBe(uuid(2));
    h.engine.resolveDuplicates({ [uuid(1)]: 'skip' });
    expect(h.engine.getSnapshot().entries.map((e) => e.id)).toEqual([uuid(2)]);
  });
});

describe.each([
  [403, 'LEGAL_ACCEPTANCE_REQUIRED'],
  [426, 'APP_UPDATE_REQUIRED'],
])('A20: %i %s kapısı', (status, code) => {
  const HOUR = 60 * 60 * 1000;
  const gate = () => apiError(status, code);
  const states = (engine: UploadEngine) => engine.getSnapshot().entries.map((e) => e.state);

  async function advance(ms: number) {
    jest.advanceTimersByTime(ms);
    await flush();
  }

  /** Üç fotoğraf; süren iki istek de kapı yanıtı alır. */
  async function blocked() {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1, 2, 3]);
    h.fail(gate());
    h.fail(gate());
    await flush();
    return h;
  }

  it('satırlar sırada, fotoğraflar telefonda kalır; kendiliğinden istek gitmez, resume ile aynı anahtarla sürer', async () => {
    const h = await blocked();
    expect(states(h.engine)).toEqual(['queued', 'queued', 'queued']);
    expect(h.engine.getSnapshot()).toMatchObject({ stop: null, unseenFailures: false });
    expect(h.files.size).toBe(3);
    await advance(HOUR);
    expect(h.deps.upload).toHaveBeenCalledTimes(2);

    h.engine.resume();
    for (let i = 0; i < 3; i += 1) {
      h.accept();
      await flush();
    }
    const keys = h.deps.upload.mock.calls.map(([entry]) => (entry as QueueEntry).id);
    expect(keys).toEqual([uuid(1), uuid(2), uuid(1), uuid(2), uuid(3)]);
    expect(states(h.engine)).toEqual(['sent', 'sent', 'sent']);
    expect(h.engine.getSnapshot().progress).toEqual({ total: 3, uploaded: 3 });
  });

  it('engel sürüyorsa her resume yalnız birer kez dener, yine bekler', async () => {
    const h = await blocked();
    h.engine.resume();
    h.fail(gate());
    h.fail(gate());
    await advance(HOUR);
    expect(h.deps.upload).toHaveBeenCalledTimes(4);
    expect(states(h.engine)).toEqual(['queued', 'queued', 'queued']);
  });

  it('uygulama yeniden açılınca "Yüklenemedi"ye düşmez, kendiliğinden sürer; engel kalkınca eski kural döner', async () => {
    const h = await blocked();
    await h.engine.flushForTests();
    const reopened = new UploadEngine(h.deps);
    await reopened.load(OWNER);
    expect(states(reopened)).toEqual(['uploading', 'uploading', 'queued']);
    h.accept();
    await flush();
    await reopened.flushForTests();

    const third = new UploadEngine(h.deps);
    await third.load(OWNER);
    expect(states(third)).toEqual(['sent', 'failed', 'failed']);
  });

  it('kopya denetiminde de bekler, sonra denetimden geçerek sürer', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.deps.duplicateCheck.mockRejectedValueOnce(gate());
    h.add([1], false);
    await flush();
    await advance(HOUR);
    expect(h.deps.duplicateCheck).toHaveBeenCalledTimes(1);
    expect(h.deps.upload).not.toHaveBeenCalled();
    expect(states(h.engine)).toEqual(['queued']);
    h.engine.resume();
    await flush();
    expect(h.deps.duplicateCheck).toHaveBeenCalledTimes(2);
    expect(h.deps.upload).toHaveBeenCalledTimes(1);
  });

  it('durum yoklaması da durur, resume ile sürer', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1]);
    h.accept();
    await flush();
    const entry = h.engine.getSnapshot().entries[0]!;
    h.deps.fetchItems.mockRejectedValueOnce(gate());
    await advance(POLL_INTERVAL_MS);
    for (let i = 0; i < 10; i += 1) await advance(POLL_INTERVAL_MS);
    expect(h.deps.fetchItems).toHaveBeenCalledTimes(1);
    expect(states(h.engine)).toEqual(['sent']);
    h.deps.fetchItems.mockResolvedValueOnce([serverItem(entry.serverItemId!, entry.id, 'READY')]);
    h.engine.resume();
    await advance(0);
    expect(h.engine.getSnapshot().entries).toHaveLength(0);
  });

  it('engel kalktıktan sonra gelen eski ret kuyruğu yeniden durdurmaz', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1, 2]);
    h.fail(gate());
    await flush();
    h.engine.resume();
    h.fail(gate());
    await flush();
    expect(h.deps.upload).toHaveBeenCalledTimes(4);
    expect(states(h.engine)).toEqual(['uploading', 'uploading']);
  });
});

it('A20: diğer 403 (ör. askı) bugünkü gibi "Yüklenemedi"ye düşer', async () => {
  const h = createHarness();
  await h.engine.load(OWNER);
  h.add([1]);
  h.fail(apiError(403, 'FORBIDDEN'));
  await flush();
  expect(h.engine.getSnapshot().entries[0]).toMatchObject({ state: 'failed', failure: 'retry' });
});

describe('A21: istek sürerken kuyruk durdu, sonra o istek beklemeli hata aldı', () => {
  const LIMIT = () => apiError(429, 'UPLOAD_FAILURE_LIMIT', 3600);
  const entryOf = (engine: UploadEngine, n: number) => engine.entryForUpload(uuid(n));

  /** 1 kuyruğu durdurur; 2'nin isteği hâlâ sürer. */
  async function stopped(stopError = LIMIT()) {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1, 2]);
    h.fail(stopError);
    await flush();
    expect(entryOf(h.engine, 2)?.state).toBe('uploading');
    return h;
  }

  it.each<[string, () => unknown]>([
    ['ağ hatası', () => new NetworkError()],
    ['401', () => apiError(401, 'UNAUTHORIZED')],
    ['403 yasal kabul', () => apiError(403, 'LEGAL_ACCEPTANCE_REQUIRED')],
    ['426', () => apiError(426, 'APP_UPDATE_REQUIRED')],
    ['429 RATE_LIMITED', () => apiError(429, 'RATE_LIMITED', 12)],
    ['429 UPLOAD_PROCESSING_LIMIT', () => apiError(429, 'UPLOAD_PROCESSING_LIMIT', 12)],
  ])(
    '%s: satır "Yüklenemedi"ye düşer, sınır açılınca aynı anahtarla sürer',
    async (_name, error) => {
      const h = await stopped();
      h.fail(error());
      await flush();
      expect(entryOf(h.engine, 2)).toMatchObject({
        state: 'failed',
        failure: 'retry',
        waitReason: null,
      });
      expect(h.engine.getSnapshot().unseenFailures).toBe(true);
      expect(h.files.size).toBe(2);
      jest.advanceTimersByTime(3600 * 1000);
      expect(h.deps.upload).toHaveBeenCalledTimes(2);
      expect(h.engine.retry(uuid(2))).toBe(true);
      expect(h.deps.upload).toHaveBeenCalledTimes(3);
      expect((h.deps.upload.mock.calls[2]?.[0] as QueueEntry).id).toBe(uuid(2));
    },
  );

  it('gardırop doluyken "Gardırobun dolu" satırı olur; yer açılınca yeniden denenir', async () => {
    const h = await stopped(apiError(409, 'WARDROBE_FULL'));
    h.fail(new NetworkError());
    await flush();
    expect(entryOf(h.engine, 2)).toMatchObject({ state: 'failed', failure: 'full' });
    h.engine.notifyCapacity(298, 300);
    jest.advanceTimersByTime(NETWORK_BACKOFF_MS);
    expect(h.engine.retryAll()).toBe(2);
    expect(h.deps.upload).toHaveBeenCalledTimes(4);
  });

  it('kapı ve durma birlikte kayıtlıyken açılış: hiçbir satır sırada kalmaz, kendiliğinden istek gitmez', async () => {
    const h = await stopped();
    h.fail(apiError(426, 'APP_UPDATE_REQUIRED'));
    await flush();
    await h.engine.flushForTests();
    const record = JSON.parse(h.store.get(UPLOAD_QUEUE_STORAGE_KEY)!) as {
      data: { gateHeld?: boolean; stop: unknown; entries: QueueEntry[] };
    };
    expect(record.data).toMatchObject({ gateHeld: true, stop: { code: 'UPLOAD_FAILURE_LIMIT' } });
    // Eski sürümün yazdığı kayıt: durmuş kuyrukta sırada kalmış satır.
    record.data.entries = record.data.entries.map((entry) => ({ ...entry, state: 'queued' }));
    h.store.set(UPLOAD_QUEUE_STORAGE_KEY, JSON.stringify(record));

    const reopened = new UploadEngine(h.deps);
    await reopened.load(OWNER);
    await flush();
    expect(reopened.getSnapshot()).toMatchObject({ gateHeld: false, unseenFailures: true });
    expect(reopened.getSnapshot().entries.map((e) => e.state)).toEqual(['failed', 'failed']);
    expect(h.deps.upload).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(3600 * 1000);
    expect(reopened.retryAll()).toBe(2);
    expect(h.deps.upload).toHaveBeenCalledTimes(4);
  });
});

describe('A21: kuyruk durmuşken kopya kararı', () => {
  /** 1 kopya kararı bekler; 2 kuyruğu durdurur. */
  async function duplicateInStopped(error: unknown) {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.deps.duplicateCheck.mockResolvedValueOnce([photo(1).sourceHash]);
    h.add([1, 2], false);
    await flush();
    h.fail(error);
    await flush();
    expect(h.engine.entryForUpload(uuid(1))?.state).toBe('duplicate');
    h.engine.markSeen();
    return h;
  }

  it.each([
    [503, 'UPLOADS_PAUSED', 'retry'],
    [429, 'UPLOAD_FAILURE_LIMIT', 'retry'],
    [409, 'WARDROBE_FULL', 'full'],
  ])(
    '%i %s: "Yine de ekle" satırı "Yüklenemedi" olur; yeniden deneme kararı taşır, aynı anahtarla gider',
    async (status, code, failure) => {
      const h = await duplicateInStopped(apiError(status, code, 3600));
      h.engine.resolveDuplicates({ [uuid(1)]: 'add' });
      expect(h.engine.entryForUpload(uuid(1))).toMatchObject({
        state: 'failed',
        failure,
        duplicateChecked: true,
      });
      expect(h.engine.getSnapshot()).toMatchObject({ stop: { code }, unseenFailures: true });

      // Uygulama kapanıp açılsa da karar durur.
      await h.engine.flushForTests();
      const reopened = new UploadEngine(h.deps);
      await reopened.load(OWNER);
      if (code === 'WARDROBE_FULL') reopened.notifyCapacity(298, 300);
      if (code === 'UPLOAD_FAILURE_LIMIT') jest.advanceTimersByTime(3600 * 1000);
      expect(h.deps.upload).toHaveBeenCalledTimes(1);
      expect(reopened.retry(uuid(1))).toBe(true);
      await flush();
      expect(h.deps.duplicateCheck).toHaveBeenCalledTimes(1);
      expect(h.deps.upload).toHaveBeenCalledTimes(2);
      expect((h.deps.upload.mock.calls[1]?.[0] as QueueEntry).id).toBe(uuid(1));
      h.accept();
      await flush();
      expect(reopened.entryForUpload(uuid(1))?.state).toBe('sent');
    },
  );

  it('"Ekleme" satırı ve kopyayı kaldırır', async () => {
    const h = await duplicateInStopped(apiError(503, 'UPLOADS_PAUSED'));
    h.engine.resolveDuplicates({ [uuid(1)]: 'skip' });
    expect(h.engine.entryForUpload(uuid(1))).toBeUndefined();
    expect(h.files.has(photo(1).fileUri)).toBe(false);
    expect(h.engine.getSnapshot().unseenFailures).toBe(false);
  });

  it('durmamış kuyrukta "Yine de ekle" hemen gönderilir', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.deps.duplicateCheck.mockResolvedValueOnce([photo(1).sourceHash]);
    h.add([1], false);
    await flush();
    h.engine.resolveDuplicates({ [uuid(1)]: 'add' });
    expect(h.engine.entryForUpload(uuid(1))?.state).toBe('uploading');
    expect(h.deps.duplicateCheck).toHaveBeenCalledTimes(1);
  });
});

it.each([
  [503, 'UPLOADS_PAUSED', 'retry'],
  [429, 'UPLOAD_FAILURE_LIMIT', 'retry'],
  [409, 'WARDROBE_FULL', 'full'],
])(
  'A21: kapıda bekleyen kayıt, kuyruk %i %s ile durduktan sonra okunursa satırı sırada kalmaz',
  async (status, code, failure) => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1]);
    h.fail(apiError(426, 'APP_UPDATE_REQUIRED'));
    await flush();
    await h.engine.flushForTests();

    const disk = { fail: true };
    const engine = new UploadEngine({
      ...h.deps,
      storage: {
        ...h.deps.storage,
        getItem: (key) =>
          disk.fail ? Promise.reject(new Error('disk')) : h.deps.storage.getItem(key),
      },
    });
    await engine.load(OWNER);
    h.files.add(photo(2).fileUri);
    engine.enqueue([photo(2)], { duplicateChecked: true });
    h.fail(apiError(status, code, 3600));
    await flush();
    disk.fail = false;
    engine.resume();
    await flush();
    expect(engine.getSnapshot()).toMatchObject({
      stop: { code },
      entries: [
        { id: uuid(1), state: 'failed', failure },
        { id: uuid(2), state: 'failed', failure },
      ],
    });
  },
);

describe('A23: kopya denetiminde 429', () => {
  it.each<[string, number | null, number]>([
    ['Retry-After kadar', 120, 120],
    ['başlık yoksa 30 sn', null, DEFAULT_RETRY_AFTER_SECONDS],
  ])('%s beklenir, sonra denetlenip yüklenir', async (_name, header, seconds) => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.deps.duplicateCheck.mockRejectedValueOnce(apiError(429, 'RATE_LIMITED', header));
    h.add([1], false);
    await flush();
    jest.advanceTimersByTime(seconds * 1000 - 1);
    // Öne gelme / bağlantı olayı da beklemeyi delmez.
    h.engine.resume();
    await flush();
    expect(h.deps.duplicateCheck).toHaveBeenCalledTimes(1);
    expect(h.engine.entryForUpload(uuid(1))?.state).toBe('queued');
    jest.advanceTimersByTime(1);
    await flush();
    expect(h.deps.duplicateCheck).toHaveBeenCalledTimes(2);
    expect(h.deps.upload).toHaveBeenCalledTimes(1);
  });

  it('ağ hatasında kısa bekleme değişmez', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.deps.duplicateCheck.mockRejectedValueOnce(new NetworkError());
    h.add([1], false);
    await flush();
    jest.advanceTimersByTime(NETWORK_BACKOFF_MS);
    await flush();
    expect(h.deps.duplicateCheck).toHaveBeenCalledTimes(2);
  });

  it('seçim sırasındaki denetim 429 aldıysa motor hemen yeniden sormaz', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.files.add(photo(1).fileUri);
    h.engine.enqueue([photo(1)], { duplicateChecked: false, waitMs: 60_000 });
    jest.advanceTimersByTime(59_999);
    await flush();
    expect(h.deps.duplicateCheck).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    await flush();
    expect(h.deps.duplicateCheck).toHaveBeenCalledTimes(1);
  });
});

describe('A23: süren uzun bekleme kısalmaz', () => {
  it.each<[string, unknown]>([
    ['ağ hatası', new NetworkError()],
    ['daha kısa 429', apiError(429, 'RATE_LIMITED', 10)],
  ])('kopya denetimi %s alınca', async (_name, error) => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([9]);
    let reject!: (reason: unknown) => void;
    h.deps.duplicateCheck.mockReturnValueOnce(
      new Promise<string[]>((_resolve, fail) => (reject = fail)),
    );
    h.add([1], false);
    // Denetim sürerken yükleme 60 sn'lik bekleme aldı.
    h.fail(apiError(429, 'RATE_LIMITED', 60));
    await flush();
    reject(error);
    await flush();
    jest.advanceTimersByTime(59_999);
    await flush();
    expect(h.deps.duplicateCheck).toHaveBeenCalledTimes(1);
    expect(h.deps.upload).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    await flush();
    expect(h.deps.duplicateCheck).toHaveBeenCalledTimes(2);
    expect(h.deps.upload).toHaveBeenCalledTimes(3);
  });

  it.each<[string, unknown]>([
    ['ağ hatası', new NetworkError()],
    ['daha kısa 429', apiError(429, 'UPLOAD_PROCESSING_LIMIT', 30)],
  ])('öteki yükleme %s alınca', async (_name, error) => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1, 2]);
    h.fail(apiError(429, 'RATE_LIMITED', 60));
    await flush();
    h.fail(error);
    await flush();
    jest.advanceTimersByTime(59_999);
    expect(h.deps.upload).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(1);
    expect(h.deps.upload).toHaveBeenCalledTimes(4);
  });
});

describe('A23: kopya denetimi sunucu hatası (rev. 16.42)', () => {
  const stateOf = (engine: UploadEngine, n: number) => engine.entryForUpload(uuid(n))?.state;

  it.each<[string, unknown]>([
    ['500', apiError(500, 'INTERNAL_ERROR')],
    ['503', apiError(503, 'SERVICE_UNAVAILABLE')],
    ['diğer 4xx', apiError(400, 'VALIDATION_ERROR')],
    ['diğer 403', apiError(403, 'FORBIDDEN')],
    ['geçersiz 200 yanıtı', new Error('Beklenmeyen yanıt.')],
  ])(
    '%s: denetlenenler "Yüklenemedi", kuyruk durmaz; "Tümünü tekrar dene" yeniden denetler',
    async (_name, error) => {
      const h = createHarness();
      await h.engine.load(OWNER);
      h.state.online = false;
      h.add([1, 2], false);
      h.add([3]);
      h.deps.duplicateCheck.mockRejectedValueOnce(error);
      h.state.online = true;
      h.engine.resume();
      await flush();
      expect([1, 2, 3].map((n) => stateOf(h.engine, n))).toEqual(['failed', 'failed', 'uploading']);
      expect(h.engine.getSnapshot()).toMatchObject({ stop: null, unseenFailures: true });
      expect(h.engine.entryForUpload(uuid(1))).toMatchObject({
        failure: 'retry',
        duplicateChecked: false,
      });
      // Kendiliğinden yeniden denenmez; bekleme de başlamaz.
      jest.advanceTimersByTime(3600 * 1000);
      await flush();
      expect(h.deps.duplicateCheck).toHaveBeenCalledTimes(1);
      expect(h.deps.upload).toHaveBeenCalledTimes(1);

      h.deps.duplicateCheck.mockRejectedValueOnce(error);
      expect(h.engine.retryAll()).toBe(2);
      await flush();
      expect([1, 2].map((n) => stateOf(h.engine, n))).toEqual(['failed', 'failed']);

      h.deps.duplicateCheck.mockResolvedValueOnce([photo(1).sourceHash]);
      expect(h.engine.retryAll()).toBe(2);
      await flush();
      expect(h.deps.duplicateCheck).toHaveBeenCalledTimes(3);
      expect([1, 2].map((n) => stateOf(h.engine, n))).toEqual(['duplicate', 'uploading']);
    },
  );

  it.each<[string, unknown]>([
    ['ağ hatası / zaman aşımı', new NetworkError()],
    ['401', apiError(401, 'UNAUTHORIZED')],
    ['JSON olmayan 200', new SyntaxError('Unexpected token <')],
    ['kesilen istek', Object.assign(new Error('x'), { name: 'AbortError' })],
  ])('%s: satır sırada bekler ve sürer', async (_name, error) => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.deps.duplicateCheck.mockRejectedValueOnce(error);
    h.add([1], false);
    await flush();
    expect(stateOf(h.engine, 1)).toBe('queued');
    jest.advanceTimersByTime(NETWORK_BACKOFF_MS);
    await flush();
    expect(stateOf(h.engine, 1)).toBe('uploading');
  });
});

describe('A23: kuyruktaki aynı fotoğraf kopyadır (rev. 16.42)', () => {
  type Harness = ReturnType<typeof createHarness>;
  const stateOf = (h: Harness, n: number) => h.engine.entryForUpload(uuid(n))?.state;

  /** `n` kimliğiyle, 1 numaralı fotoğrafın içeriği (ayrı seçim). */
  function addSame(h: Harness, n: number, duplicateChecked = false) {
    const same = { ...photo(n), sourceHash: photo(1).sourceHash };
    h.files.add(same.fileUri);
    h.engine.enqueue([same], { duplicateChecked });
  }

  async function offlinePicks(ids: number[]) {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.state.online = false;
    for (const n of ids) addSame(h, n);
    h.state.online = true;
    return h;
  }

  it('bağlantısız üç ayrı seçim: ilki yüklenir, sonrakiler sorulur; "Yine de ekle" bir daha sorulmaz', async () => {
    const h = await offlinePicks([1, 2, 3]);
    h.engine.resume();
    await flush();
    expect([1, 2, 3].map((n) => stateOf(h, n))).toEqual(['uploading', 'duplicate', 'duplicate']);
    h.engine.resolveDuplicates({ [uuid(2)]: 'add', [uuid(3)]: 'skip' });
    await flush();
    expect([1, 2, 3].map((n) => stateOf(h, n))).toEqual(['uploading', 'uploading', undefined]);
    h.fail(apiError(500, 'INTERNAL_ERROR'), 1);
    await flush();
    expect(h.engine.retry(uuid(2))).toBe(true);
    await flush();
    expect(stateOf(h, 2)).toBe('uploading');
    expect(h.deps.duplicateCheck).toHaveBeenCalledTimes(1);
  });

  it('gardıropta da varsa hepsi sorulur', async () => {
    const h = await offlinePicks([1, 2]);
    h.deps.duplicateCheck.mockResolvedValueOnce([photo(1).sourceHash]);
    h.engine.resume();
    await flush();
    expect([1, 2].map((n) => stateOf(h, n))).toEqual(['duplicate', 'duplicate']);
  });

  it.each([
    ['telefonda', true, 'duplicate'],
    ['kaybolmuş', false, 'uploading'],
  ])('önceki satır "Yüklenemedi", fotoğrafı %s', async (_name, hasFile, expected) => {
    const h = createHarness();
    await h.engine.load(OWNER);
    addSame(h, 1, true);
    h.fail(apiError(500, 'INTERNAL_ERROR'));
    await flush();
    if (!hasFile) h.files.delete(photo(1).fileUri);
    expect(h.engine.queuedHashes().has(photo(1).sourceHash)).toBe(hasFile);
    addSame(h, 2);
    await flush();
    expect(stateOf(h, 2)).toBe(expected);
  });

  it('denetim sürerken önceki satır yüklenip kuyruktan kalkarsa yine sorulur', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    addSame(h, 1, true);
    let answer!: (hashes: string[]) => void;
    h.deps.duplicateCheck.mockReturnValueOnce(
      new Promise<string[]>((resolve) => (answer = resolve)),
    );
    addSame(h, 2);
    const [request] = h.pending.splice(0, 1);
    request!.resolve(serverItem(uuid(1001), uuid(1), 'READY'));
    await flush();
    expect(stateOf(h, 1)).toBeUndefined();
    answer([]);
    await flush();
    expect(stateOf(h, 2)).toBe('duplicate');
  });

  it('istek gönderilirken fotoğrafı yok, yanıt gelince var: yanıt anındaki eşleşme de sayılır', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    addSame(h, 1, true);
    h.fail(apiError(500, 'INTERNAL_ERROR'));
    await flush();
    h.files.delete(photo(1).fileUri);
    let answer!: (hashes: string[]) => void;
    h.deps.duplicateCheck.mockReturnValueOnce(
      new Promise<string[]>((resolve) => (answer = resolve)),
    );
    addSame(h, 2);
    h.files.add(photo(1).fileUri);
    answer([]);
    await flush();
    expect(stateOf(h, 2)).toBe('duplicate');
  });
});

describe('A22: kopya denetimi yapılmadan "Yüklenemedi"ye düşen satır', () => {
  type Harness = ReturnType<typeof createHarness>;

  /** Bağlantısız seçildi, uygulama kapanıp açıldı. */
  async function reopened(h: Harness) {
    h.state.online = false;
    h.add([1], false);
    await h.engine.flushForTests();
    const engine = new UploadEngine(h.deps);
    await engine.load(OWNER);
    h.state.online = true;
    return engine;
  }

  /** Denetim sürerken başka bir yükleme kuyruğu durdurdu; denetimin yanıtı sonra geldi. */
  async function stoppedWhileChecking(h: Harness) {
    h.add([9]);
    let answer!: (hashes: string[]) => void;
    h.deps.duplicateCheck.mockReturnValueOnce(
      new Promise<string[]>((resolve) => (answer = resolve)),
    );
    h.add([1], false);
    expect(h.deps.duplicateCheck).toHaveBeenCalledTimes(1);
    h.fail(apiError(503, 'UPLOADS_PAUSED'));
    await flush();
    answer([photo(1).sourceHash]);
    await flush();
    return h.engine;
  }

  /** Günlük sınır doluyken bağlantısız seçildi, sonra sınır açıldı ve bağlantı geldi. */
  async function pickedAtLimit(h: Harness) {
    h.add([9]);
    h.fail(apiError(429, 'UPLOAD_FAILURE_LIMIT', 3600));
    await flush();
    h.state.online = false;
    h.add([1], false);
    jest.advanceTimersByTime(3600 * 1000);
    h.state.online = true;
    return h.engine;
  }

  const paths: [string, (h: Harness) => Promise<UploadEngine>][] = [
    ['uygulamanın yeniden açılması', reopened],
    ['denetim sürerken durma', stoppedWhileChecking],
    ['günlük sınır doluyken bağlantısız seçim', pickedAtLimit],
  ];

  async function failedUnchecked(run: (h: Harness) => Promise<UploadEngine>) {
    const h = createHarness();
    await h.engine.load(OWNER);
    const engine = await run(h);
    expect(engine.entryForUpload(uuid(1))?.state).toBe('failed');
    h.deps.duplicateCheck.mockClear();
    h.deps.upload.mockClear();
    return { h, engine };
  }

  it.each(paths)(
    '%s: "Tekrar dene" önce kopya sorusunu sorar; "Yine de ekle" kararı sonraki denemelerde korunur',
    async (_name, run) => {
      const { h, engine } = await failedUnchecked(run);
      h.deps.duplicateCheck.mockResolvedValue([photo(1).sourceHash]);
      expect(engine.retry(uuid(1))).toBe(true);
      await flush();
      expect(h.deps.upload).not.toHaveBeenCalled();
      expect(h.deps.duplicateCheck).toHaveBeenCalledTimes(1);
      expect(engine.entryForUpload(uuid(1))?.state).toBe('duplicate');

      engine.resolveDuplicates({ [uuid(1)]: 'add' });
      expect(h.deps.upload).toHaveBeenCalledTimes(1);
      h.fail(apiError(500, 'INTERNAL_ERROR'));
      await flush();
      expect(engine.entryForUpload(uuid(1))?.state).toBe('failed');
      expect(engine.retry(uuid(1))).toBe(true);
      await flush();
      expect(h.deps.duplicateCheck).toHaveBeenCalledTimes(1);
      expect(h.deps.upload).toHaveBeenCalledTimes(2);
      expect((h.deps.upload.mock.calls[1]?.[0] as QueueEntry).id).toBe(uuid(1));
    },
  );

  it.each(paths)(
    '%s: eşleşme yoksa "Tümünü tekrar dene" denetimden sonra sessizce yükler',
    async (_name, run) => {
      const { h, engine } = await failedUnchecked(run);
      h.deps.duplicateCheck.mockResolvedValue([]);
      expect(engine.retryAll()).toBeGreaterThan(0);
      await flush();
      expect(h.deps.duplicateCheck).toHaveBeenCalledWith([photo(1).sourceHash]);
      expect(engine.entryForUpload(uuid(1))?.state).toBe('uploading');
    },
  );
});

describe('A22: süresi dolmuş günlük sınır durma sayılmaz', () => {
  const LIMIT_MS = 3600 * 1000;
  const LIMIT = () => apiError(429, 'UPLOAD_FAILURE_LIMIT', LIMIT_MS / 1000);
  /** Zamanlayıcı çalıştı ya da (telefon uyurken) saat ilerledi ama henüz çalışmadı. */
  const waits: [string, () => void][] = [
    ['zamanlayıcı çalıştı', () => jest.advanceTimersByTime(LIMIT_MS)],
    ['zamanlayıcı çalışmadı', () => jest.setSystemTime(Date.now() + LIMIT_MS)],
  ];

  it.each(waits)('%s: "Yine de ekle" hemen gönderilir', async (_name, wait) => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.deps.duplicateCheck.mockResolvedValueOnce([photo(1).sourceHash]);
    h.add([1, 2], false);
    await flush();
    h.fail(LIMIT());
    await flush();
    wait();
    h.engine.resolveDuplicates({ [uuid(1)]: 'add' });
    expect(h.engine.entryForUpload(uuid(1))?.state).toBe('uploading');
    // Sınırda "Yüklenemedi" olan satır kendiliğinden gitmez.
    expect(h.engine.entryForUpload(uuid(2))?.state).toBe('failed');
    expect(h.deps.upload).toHaveBeenCalledTimes(2);
  });

  it.each(waits)('%s: süren istek ağ hatası alırsa satır bekler ve sürer', async (_name, wait) => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1, 2]);
    h.fail(LIMIT());
    await flush();
    wait();
    h.fail(new NetworkError());
    await flush();
    expect(h.engine.entryForUpload(uuid(2))?.state).toBe('queued');
    jest.advanceTimersByTime(NETWORK_BACKOFF_MS);
    expect(h.engine.entryForUpload(uuid(2))?.state).toBe('uploading');
    expect(h.engine.entryForUpload(uuid(1))?.state).toBe('failed');
  });

  it('kapıda bekleyen satır, sınır dolduktan sonraki açılışta kendiliğinden sürer', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1, 2]);
    h.fail(LIMIT());
    await flush();
    jest.advanceTimersByTime(LIMIT_MS);
    h.fail(apiError(426, 'APP_UPDATE_REQUIRED'));
    await flush();
    expect(h.engine.entryForUpload(uuid(2))?.state).toBe('queued');
    await h.engine.flushForTests();

    const reopened = new UploadEngine(h.deps);
    await reopened.load(OWNER);
    expect(reopened.entryForUpload(uuid(2))?.state).toBe('uploading');
    expect(reopened.entryForUpload(uuid(1))?.state).toBe('failed');
    expect(reopened.getSnapshot().stop).toBeNull();
  });
});

describe('Kaldır (onaysız; 204 ve 404 başarı)', () => {
  async function failedEntry(h: ReturnType<typeof createHarness>, withServerRecord: boolean) {
    await h.engine.load(OWNER);
    h.add([1]);
    if (withServerRecord) {
      h.accept();
      await flush();
      const entry = h.engine.getSnapshot().entries[0]!;
      h.deps.fetchItems.mockResolvedValueOnce([
        serverItem(entry.serverItemId!, entry.id, 'FAILED'),
      ]);
      jest.advanceTimersByTime(POLL_INTERVAL_MS);
      await flush();
    } else {
      h.fail(apiError(500, 'INTERNAL_ERROR'));
      await flush();
    }
    return h.engine.getSnapshot().entries[0]!;
  }

  it('sunucuya ulaşmamış satır: uç çağrılmaz, satır ve kopya silinir (bağlantı gerekmez)', async () => {
    const h = createHarness();
    const entry = await failedEntry(h, false);
    expect(entry.state).toBe('failed');
    h.state.online = false;
    await expect(h.engine.remove(entry.id)).resolves.toBe('removed');
    expect(h.deps.deleteItem).not.toHaveBeenCalled();
    expect(h.engine.getSnapshot().entries).toHaveLength(0);
    expect(h.files.size).toBe(0);
  });

  it('sunucu kaydı varsa önce DELETE; 204 başarı', async () => {
    const h = createHarness();
    const entry = await failedEntry(h, true);
    await expect(h.engine.remove(entry.id)).resolves.toBe('removed');
    expect(h.deps.deleteItem).toHaveBeenCalledWith(entry.serverItemId);
    expect(h.engine.getSnapshot().entries).toHaveLength(0);
  });

  it('404 de başarı sayılır', async () => {
    const h = createHarness();
    const entry = await failedEntry(h, true);
    h.deps.deleteItem.mockRejectedValueOnce(apiError(404, 'NOT_FOUND'));
    await expect(h.engine.remove(entry.id)).resolves.toBe('removed');
    expect(h.engine.getSnapshot().entries).toHaveLength(0);
  });

  it('bağlantı yoksa satır kalır ("offline")', async () => {
    const h = createHarness();
    const entry = await failedEntry(h, true);
    h.deps.deleteItem.mockRejectedValueOnce(new NetworkError());
    await expect(h.engine.remove(entry.id)).resolves.toBe('offline');
    expect(h.engine.getSnapshot().entries).toHaveLength(1);
    expect(h.files.size).toBe(1);
  });

  it('günlük sınırda da Kaldır açıktır', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1, 2, 3]);
    h.fail(apiError(429, 'UPLOAD_FAILURE_LIMIT', 3600));
    await flush();
    expect(h.engine.retryAvailability().enabled).toBe(false);
    await expect(h.engine.remove(uuid(1))).resolves.toBe('removed');
    expect(h.engine.getSnapshot().entries.find((e) => e.id === uuid(1))).toBeUndefined();
  });

  it('ızgaradaki FAILED parça (fotoğraf telefonda yok): yalnız sunucu kaydı silinir', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    await expect(h.engine.removeServerItem(uuid(77))).resolves.toBe('removed');
    expect(h.deps.deleteItem).toHaveBeenCalledWith(uuid(77));
    h.deps.deleteItem.mockRejectedValueOnce(apiError(500, 'INTERNAL_ERROR'));
    await expect(h.engine.removeServerItem(uuid(78))).resolves.toBe('error');
  });

  it("Ö-1: yeniden deneme aynı anahtarla yeni kayıt (B) eklediyse eski A'nın Kaldır'ı B'yi silmez", async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1]);
    h.accept();
    await flush();
    const first = h.engine.getSnapshot().entries[0]!;
    const oldId = first.serverItemId!;
    h.deps.fetchItems.mockResolvedValueOnce([serverItem(oldId, first.id, 'FAILED')]);
    jest.advanceTimersByTime(POLL_INTERVAL_MS);
    await flush();
    // "Tümünü tekrar dene": sunucu A'yı silip aynı anahtarla B'yi ekler.
    expect(h.engine.retry(first.id)).toBe(true);
    h.accept();
    await flush();
    const newId = h.engine.getSnapshot().entries[0]!.serverItemId!;
    expect(newId).not.toBe(oldId);

    // Izgarada hâlâ duran eski A kartının "Kaldır"ı.
    h.deps.deleteItem.mockRejectedValueOnce(apiError(404, 'NOT_FOUND'));
    await expect(removeFailed(h.engine, serverItem(oldId, first.id, 'FAILED'))).resolves.toBe(
      'removed',
    );
    expect(h.deps.deleteItem).toHaveBeenCalledTimes(1);
    expect(h.deps.deleteItem).toHaveBeenCalledWith(oldId);
    const entry = h.engine.getSnapshot().entries[0];
    expect(entry).toMatchObject({ id: first.id, serverItemId: newId, state: 'sent' });
    expect(h.files.has(photo(1).fileUri)).toBe(true);
  });

  it('Ö-1: sunucu kaydı silinen satırın kendisi kaldırılır', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1]);
    h.accept();
    await flush();
    const entry = h.engine.getSnapshot().entries[0]!;
    h.deps.fetchItems.mockResolvedValueOnce([serverItem(entry.serverItemId!, entry.id, 'FAILED')]);
    jest.advanceTimersByTime(POLL_INTERVAL_MS);
    await flush();
    await expect(
      removeFailed(h.engine, serverItem(entry.serverItemId!, entry.id, 'FAILED')),
    ).resolves.toBe('removed');
    expect(h.engine.getSnapshot().entries).toHaveLength(0);
    expect(h.files.size).toBe(0);
  });
});

describe('K-1 günlük sınırın açılışı', () => {
  it('açılış zamanı başka bir geri çekilme zamanlayıcısıyla ezilmez', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1, 2, 3]);
    h.fail(apiError(429, 'UPLOAD_FAILURE_LIMIT', 3600));
    await flush();
    // Süren ikinci istek ağ hatasıyla biter: kısa geri çekilme zamanlayıcısı kurulur.
    h.fail(new NetworkError());
    await flush();
    const listener = jest.fn();
    h.engine.subscribe(listener);
    jest.advanceTimersByTime(NETWORK_BACKOFF_MS);
    listener.mockClear();
    jest.advanceTimersByTime(3600 * 1000 - NETWORK_BACKOFF_MS);
    expect(listener).toHaveBeenCalled();
    expect(h.engine.retryAvailability().enabled).toBe(true);
  });

  it('kayıtlı durma açılışta yüklenince açılış zamanına uyandırma kurulur', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1, 2]);
    h.fail(apiError(429, 'UPLOAD_FAILURE_LIMIT', 600));
    await flush();
    await h.engine.flushForTests();

    const reopened = new UploadEngine({ ...h.deps });
    await reopened.load(OWNER);
    expect(reopened.retryAvailability().enabled).toBe(false);
    const listener = jest.fn();
    reopened.subscribe(listener);
    jest.advanceTimersByTime(600 * 1000 - 1);
    expect(listener).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(listener).toHaveBeenCalled();
    expect(reopened.retryAvailability().enabled).toBe(true);
  });
});

describe('K-2 / K-4 yerel kopyalar', () => {
  it('aynı sahipte açılışta kayıtsız kopyalar ve seçici ara dosyaları silinir, kayıtlılar kalır', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1]);
    await h.engine.flushForTests();
    const stray = 'file:///doc/kombin-uploads/sahipsiz.jpg';
    h.files.add(stray);
    const reopened = new UploadEngine({ ...h.deps });
    await reopened.load(OWNER);
    expect(h.files.has(stray)).toBe(false);
    expect(h.files.has(photo(1).fileUri)).toBe(true);
    expect(h.deps.deleteTempFiles).toHaveBeenCalled();
  });

  it('aynı dosya farklı yol biçimiyle listelenirse (iOS /private/var, file:/) silinmez', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.add([1]);
    await h.engine.flushForTests();
    const recorded = photo(1).fileUri;
    const name = localFileName(recorded);
    const variants = [
      `file:///private/var/mobile/Caches/kombin-uploads/${name}`,
      `file:/var/mobile/Caches/kombin-uploads/${name}`,
    ];
    const deleteFile = jest.fn(h.deps.deleteFile);
    const stray = 'file:/var/mobile/Caches/kombin-uploads/sahipsiz.jpg';
    const reopened = new UploadEngine({
      ...h.deps,
      deleteFile,
      listFiles: () => [...variants, stray],
    });
    await reopened.load(OWNER);
    expect(deleteFile).toHaveBeenCalledTimes(1);
    expect(deleteFile).toHaveBeenCalledWith(stray);
    expect(h.files.has(recorded)).toBe(true);
    expect(reopened.getSnapshot().entries).toHaveLength(1);
  });

  it('kopyası kaybolan satır (sistem önbelleği sildi) yüklenmez, "Yüklenemedi" olur', async () => {
    const h = createHarness();
    await h.engine.load(OWNER);
    h.state.online = false;
    h.add([1]);
    h.files.delete(photo(1).fileUri);
    h.state.online = true;
    h.engine.resume();
    expect(h.deps.upload).not.toHaveBeenCalled();
    const entry = h.engine.getSnapshot().entries[0]!;
    expect(entry.state).toBe('failed');
    expect(h.engine.hasLocalFile(entry)).toBe(false);
  });
});

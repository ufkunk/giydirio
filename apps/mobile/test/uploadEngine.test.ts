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
  uploadFileName,
  type EngineDeps,
} from '../src/upload/engine';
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
    const name = uploadFileName(recorded);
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

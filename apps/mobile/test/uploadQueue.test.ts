// Uygulamanın tek yükleme kuyruğu (upload/queue.ts) kullanıcı verisi temizleyicisine bağlı mı
// (mimari 8.5): farklı kullanıcı girişinde ve çıkışta silinir, aynı kullanıcıda korunur. Ayrıca
// galeri seçiminden kuyruğa ön denetim (upload/intake.ts; G-04 K-1, K-2, Ö-2).
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ApiError, NetworkError } from '../src/api/errors';
import { NETWORK_BACKOFF_MS, UPLOAD_QUEUE_STORAGE_KEY } from '../src/upload/engine';
import { Intake, type IntakeDeps } from '../src/upload/intake';
import { uploadQueue } from '../src/upload/queue';
import type { PreparedPhoto, QueueEntry, StoredQueue } from '../src/upload/types';
import { appQueryClient } from '../src/query/queryClient';
import { completeSignIn, signOutLocally } from '../src/session/userData';
import { SECURE_KEYS } from '../src/session/secureStorage';
import { duplicateCheck, fetchStats } from '../src/wardrobe/api';
import { INSTALL_MARKER_URI, USER_ID, resetApp, sessionBody } from './appHarness';
import { fileSet, jsonResponse, mockFetch, secureStoreMap } from './helpers';

const OTHER_ID = '9d8c7b6a-5f4e-4d3c-8b2a-1a0b9c8d7e6f';
const FILE = 'file:///doc/kombin-uploads/x.jpg';

function storedQueue(owner: string): StoredQueue {
  const entry: QueueEntry = {
    id: '00000000-0000-4000-8000-0000000000aa',
    batchId: '00000000-0000-4000-8000-0000000000aa',
    fileName: 'IMG_1.jpg',
    fileUri: FILE,
    sourceHash: 'a'.repeat(64),
    state: 'queued',
    serverItemId: null,
    failure: null,
    waitReason: null,
    duplicateChecked: true,
    createdAt: 0,
  };
  return {
    version: 1,
    owner,
    data: {
      entries: [entry],
      rejected: [],
      stop: null,
      progress: { total: 1, uploaded: 0 },
      fullRejected: [],
      batchLimitNotice: false,
      unseenFailures: false,
    },
  };
}

async function seedQueue(owner: string) {
  await AsyncStorage.setItem(UPLOAD_QUEUE_STORAGE_KEY, JSON.stringify(storedQueue(owner)));
  fileSet().add(FILE);
  secureStoreMap().set(SECURE_KEYS.cacheOwner, owner);
  await uploadQueue.load(owner);
}

beforeEach(async () => {
  await resetApp();
});

afterEach(() => {
  appQueryClient.clear();
  jest.restoreAllMocks();
});

describe('kuyruk ve kullanıcı değişimi', () => {
  it('açılışta kayıt sahibiyle yüklenir (kapanmadan kalan satır "Yüklenemedi"de yeniden denenebilir)', async () => {
    await seedQueue(USER_ID);
    const entries = uploadQueue.getSnapshot().entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ state: 'failed', failure: 'retry' });
    expect(uploadQueue.hasLocalFile(entries[0]!)).toBe(true);
  });

  it('farklı kullanıcı girişi (401 sonrası) kuyruğu, kaydı ve yerel kopyaları siler', async () => {
    await seedQueue(USER_ID);
    jest.spyOn(global, 'fetch').mockImplementation(() => Promise.reject(new TypeError('x')));
    await completeSignIn(appQueryClient, sessionBody(OTHER_ID) as never);
    expect(uploadQueue.getSnapshot().entries).toHaveLength(0);
    expect(await AsyncStorage.getItem(UPLOAD_QUEUE_STORAGE_KEY)).toBeNull();
    expect(fileSet().has(FILE)).toBe(false);
  });

  it('aynı kullanıcı yeniden girerse kuyruk korunur', async () => {
    await seedQueue(USER_ID);
    jest.spyOn(global, 'fetch').mockImplementation(() => Promise.reject(new TypeError('x')));
    await completeSignIn(appQueryClient, sessionBody(USER_ID) as never);
    expect(uploadQueue.getSnapshot().entries).toHaveLength(1);
    expect(fileSet().has(FILE)).toBe(true);
  });

  it('çıkışta kuyruk ve kopyalar silinir', async () => {
    await seedQueue(USER_ID);
    await signOutLocally(appQueryClient);
    expect(uploadQueue.getSnapshot().entries).toHaveLength(0);
    expect(await AsyncStorage.getItem(UPLOAD_QUEUE_STORAGE_KEY)).toBeNull();
    expect([...fileSet()]).toEqual([INSTALL_MARKER_URI]);
  });

  it('başka kullanıcının kaydı açılışta yüklenmez ve silinir', async () => {
    await AsyncStorage.setItem(UPLOAD_QUEUE_STORAGE_KEY, JSON.stringify(storedQueue(OTHER_ID)));
    fileSet().add(FILE);
    await uploadQueue.load(USER_ID);
    expect(uploadQueue.getSnapshot().entries).toHaveLength(0);
    expect(await AsyncStorage.getItem(UPLOAD_QUEUE_STORAGE_KEY)).toBeNull();
    expect(fileSet().has(FILE)).toBe(false);
  });
});

describe('ön denetim (Intake)', () => {
  function photos(count: number): PreparedPhoto[] {
    return Array.from({ length: count }, (_, i) => ({
      id: `p${i + 1}`,
      fileName: `IMG_${i + 1}.jpg`,
      fileUri: `file:///tmp/p${i + 1}.jpg`,
      sourceHash: String(i + 1).padStart(64, '0'),
    }));
  }

  function createIntake(options: {
    prepared: PreparedPhoto[];
    existing?: string[];
    stats?: { total: number; limit: number };
    online?: boolean;
    pendingLocal?: number;
    queued?: string[];
    overLimit?: boolean;
  }) {
    const enqueue = jest.fn();
    const deleted: string[] = [];
    const deps: IntakeDeps = {
      pick: () =>
        Promise.resolve({
          status: 'picked',
          assets: options.prepared.map((p) => ({
            uri: p.fileUri,
            fileName: p.fileName,
            fileSize: 1,
            mimeType: 'image/jpeg',
          })),
          overLimit: options.overLimit ?? false,
        }),
      prepare: () => Promise.resolve({ photos: options.prepared, rejected: [] }),
      duplicateCheck: () => Promise.resolve(options.existing ?? []),
      stats: () => Promise.resolve(options.stats ?? { total: 0, limit: 300 }),
      isOnline: () => options.online ?? true,
      queue: {
        enqueue,
        pendingLocalCount: () => options.pendingLocal ?? 0,
        queuedHashes: () => new Set(options.queued ?? []),
      },
      deleteFile: (uri) => deleted.push(uri),
    };
    return { intake: new Intake(deps), enqueue, deleted };
  }

  it('kopya yok ve kota yetiyor: ön denetim ekranı açılmadan doğrudan kuyruğa (denetlenmiş)', async () => {
    const { intake, enqueue } = createIntake({ prepared: photos(3), overLimit: true });
    await expect(intake.start()).resolves.toBe('queued');
    expect(enqueue).toHaveBeenCalledWith(
      photos(3),
      expect.objectContaining({ duplicateChecked: true, batchLimitNotice: true }),
    );
  });

  it('gardıropta veya telefondaki kuyrukta olan fotoğraf: ön denetim; varsayılan "Ekleme"', async () => {
    const list = photos(3);
    const { intake, enqueue, deleted } = createIntake({
      prepared: list,
      existing: [list[0]!.sourceHash],
      queued: [list[1]!.sourceHash],
    });
    await expect(intake.start()).resolves.toBe('precheck');
    const state = intake.getSnapshot();
    expect(state.kind === 'precheck' && state.duplicateIds).toEqual(['p1', 'p2']);
    intake.confirm(new Set(['p2']));
    expect(enqueue.mock.calls[0]?.[0].map((p: PreparedPhoto) => p.id)).toEqual(['p2', 'p3']);
    expect(deleted).toEqual([list[0]!.fileUri]);
    expect(intake.getSnapshot().kind).toBe('idle');
  });

  it('A23: denetim sürerken kuyruktan kalkan aynı fotoğraf da kopya sayılır', async () => {
    const list = photos(1);
    const { intake } = createIntake({ prepared: list });
    const { deps } = intake as unknown as { deps: IntakeDeps };
    let queued = [list[0]!.sourceHash];
    deps.queue.queuedHashes = () => new Set(queued);
    deps.duplicateCheck = () => {
      queued = [];
      return Promise.resolve([]);
    };
    await expect(intake.start()).resolves.toBe('precheck');
  });

  /** Gerçek istemci ve kuyruk: kopya denetimi 200 ile `body` döner. */
  async function checkedWith(body: string) {
    let current = body;
    mockFetch(() => jsonResponse(404, { error: { code: 'NOT_FOUND', message: '' } }));
    await completeSignIn(appQueryClient, sessionBody() as never);
    const { requests } = mockFetch((request) => {
      if (request.url.endsWith('/duplicate-check')) return new Response(current, { status: 200 });
      return jsonResponse(500, { error: { code: 'INTERNAL_ERROR', message: '' } });
    });
    const [photo] = photos(1);
    fileSet().add(photo!.fileUri);
    uploadQueue.enqueue([photo!], { duplicateChecked: false });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
    await settle();
    return {
      settle,
      entry: () => uploadQueue.entryForUpload(photo!.id),
      respond: (next: string) => (current = next),
      count: (path: string) => requests.filter((request) => request.url.endsWith(path)).length,
      valid: JSON.stringify({ existing: [photo!.sourceHash] }),
    };
  }

  it.each(['{}', 'null', '{"existing":null}', '{"existing":"x"}', '{"existing":[1]}'])(
    'A23: denetimin bozuk 200 yanıtı %s: "Yüklenemedi", sorusuz yüklenmez, yeniden denetlenir',
    async (body) => {
      const h = await checkedWith(body);
      expect(h.entry()).toMatchObject({ state: 'failed', duplicateChecked: false });
      expect(uploadQueue.getSnapshot().stop).toBeNull();
      h.respond(h.valid);
      expect(uploadQueue.retryAll()).toBe(1);
      await h.settle();
      expect(h.count('/duplicate-check')).toBe(2);
      expect(h.entry()?.state).toBe('duplicate');
      expect(h.count('/wardrobe/items')).toBe(0);
    },
  );

  it.each([
    ['HTML sayfası', '<html>Wi-Fi giriş</html>'],
    ['boş gövde', ''],
  ])(
    'A23: denetimin JSON olmayan 200 yanıtı (%s): bekler, kendiliğinden sürer',
    async (_n, body) => {
      const h = await checkedWith(body);
      expect(h.entry()).toMatchObject({ state: 'queued', duplicateChecked: false });
      expect(h.count('/duplicate-check')).toBe(1);
      expect(h.count('/wardrobe/items')).toBe(0);
      h.respond(h.valid);
      const later = Date.now() + NETWORK_BACKOFF_MS;
      jest.spyOn(Date, 'now').mockReturnValue(later);
      uploadQueue.resume();
      await h.settle();
      expect(h.count('/duplicate-check')).toBe(2);
      expect(h.entry()?.state).toBe('duplicate');
    },
  );

  it('kota: boş yer = limit − total − telefonda bekleyen; fazlası "Gardırobun dolu" ile ayrılır', async () => {
    const list = photos(50);
    const { intake, enqueue } = createIntake({
      prepared: list,
      stats: { total: 280, limit: 300 },
      pendingLocal: 8,
    });
    await expect(intake.start()).resolves.toBe('precheck');
    const state = intake.getSnapshot();
    if (state.kind !== 'precheck') throw new Error('ön denetim bekleniyordu');
    expect(state.room).toBe(12);
    const plan = Intake.plan(state, new Set());
    expect(plan.upload).toHaveLength(12);
    expect(plan.full).toHaveLength(38);
    intake.confirm(new Set());
    const [uploaded, options] = enqueue.mock.calls[0] as [
      PreparedPhoto[],
      { fullRejected: unknown[] },
    ];
    expect(uploaded).toHaveLength(12);
    expect(options.fullRejected).toHaveLength(38);
  });

  it('bağlantı yokken denetimsiz kuyruğa (kopya denetimi bağlantı gelince)', async () => {
    const { intake, enqueue } = createIntake({ prepared: photos(2), online: false });
    await expect(intake.start()).resolves.toBe('queued');
    expect(enqueue).toHaveBeenCalledWith(
      photos(2),
      expect.objectContaining({ duplicateChecked: false }),
    );
  });

  it.each<[string, Error, number | null]>([
    [
      '429',
      new ApiError({ status: 429, code: 'RATE_LIMITED', message: '', retryAfterSeconds: 45 }),
      45_000,
    ],
    ['ağ hatası', new NetworkError(), null],
  ])('A23: kopya denetimi %s alınca denetimsiz kuyruğa', async (_name, error, waitMs) => {
    const { intake, enqueue } = createIntake({ prepared: photos(1) });
    (intake as unknown as { deps: IntakeDeps }).deps.duplicateCheck = () => Promise.reject(error);
    await expect(intake.start()).resolves.toBe('queued');
    expect(enqueue).toHaveBeenCalledWith(
      photos(1),
      expect.objectContaining({ duplicateChecked: false, waitMs }),
    );
  });

  it('A23: ön denetim 503, kuyruktaki denetim de 503: "Yüklenemedi", yükleme gitmez; "Tekrar dene" yeniden denetler', async () => {
    mockFetch(() => jsonResponse(404, { error: { code: 'NOT_FOUND', message: '' } }));
    await completeSignIn(appQueryClient, sessionBody() as never);
    const [photo] = photos(1);
    let existing: string[] | null = null;
    const { requests } = mockFetch((request) => {
      if (request.url.endsWith('/wardrobe/stats')) {
        return jsonResponse(200, { total: 0, limit: 300 });
      }
      if (request.url.endsWith('/duplicate-check') && existing !== null) {
        return jsonResponse(200, { existing });
      }
      return jsonResponse(503, { error: { code: 'INTERNAL_ERROR', message: '' } });
    });
    const count = (path: string) => requests.filter((r) => r.url.endsWith(path)).length;
    const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
    const entry = () => uploadQueue.entryForUpload(photo!.id);
    // Seçici ve hazırlama sahte; denetim, kota ve kuyruk gerçek.
    const { intake } = createIntake({ prepared: [photo!] });
    const { deps } = intake as unknown as { deps: IntakeDeps };
    deps.duplicateCheck = duplicateCheck;
    deps.stats = () => fetchStats();
    deps.queue = uploadQueue;
    fileSet().add(photo!.fileUri);

    await expect(intake.start()).resolves.toBe('queued');
    await settle();
    expect(count('/duplicate-check')).toBe(2);
    expect(entry()).toMatchObject({ state: 'failed', failure: 'retry', duplicateChecked: false });
    expect(uploadQueue.getSnapshot().stop).toBeNull();

    expect(uploadQueue.retry(photo!.id)).toBe(true);
    await settle();
    expect(count('/duplicate-check')).toBe(3);
    expect(entry()).toMatchObject({ state: 'failed', duplicateChecked: false });

    existing = [photo!.sourceHash];
    expect(uploadQueue.retry(photo!.id)).toBe(true);
    await settle();
    expect(count('/duplicate-check')).toBe(4);
    expect(entry()?.state).toBe('duplicate');
    expect(count('/wardrobe/items')).toBe(0);
  });

  it('× Kapat: hiçbiri yüklenmez, hazırlanan kopyalar silinir', async () => {
    const list = photos(2);
    const { intake, enqueue, deleted } = createIntake({
      prepared: list,
      existing: [list[0]!.sourceHash],
    });
    await intake.start();
    intake.cancel();
    expect(enqueue).not.toHaveBeenCalled();
    expect(deleted).toEqual(list.map((p) => p.fileUri));
  });

  it('galeri izni reddedildi: G-05', async () => {
    const { intake } = createIntake({ prepared: [] });
    (intake as unknown as { deps: IntakeDeps }).deps.pick = () =>
      Promise.resolve({ status: 'denied' });
    const opened = jest.fn();
    await expect(intake.start(opened)).resolves.toBe('denied');
    expect(intake.getSnapshot().kind).toBe('denied');
    expect(opened).toHaveBeenCalled();
  });
});

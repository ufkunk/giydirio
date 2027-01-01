// Kalıcı paylaşım kuyruğu (share/engine.ts; mimari 8.5, sözleşme 1.9, 1.10, 1.13, 12.1, 12.3, 12.4):
// sahip etiketi, aynı `Idempotency-Key` ile yeniden deneme, 429 `Retry-After`, 12.4 yoklama
// aralıkları, `READY`'de yerel kopyanın silinmesi, `FAILED` / 24 saat penceresi (karar 37), `404`
// notunun bir kez gösterilmesi.
import type { Share } from '@kombin/contract';
import { ApiError, NetworkError } from '../src/api/errors';
import { SHARE_WINDOW_MS } from '../src/share/bridge';
import {
  FAST_POLL_MS,
  MAX_MALFORMED_ATTEMPTS,
  NETWORK_BACKOFF_MS,
  SHARE_QUEUE_STORAGE_KEY,
  SLOW_POLL_MS,
  ShareEngine,
  type ShareEngineDeps,
} from '../src/share/engine';
import type { NewShare, ShareJob } from '../src/share/types';

const OWNER = 'u1';
const NOW = Date.parse('2026-12-12T10:00:00.000Z');

function key(n: number) {
  return `eeeeeeee-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function shareOf(id: string, status: Share['status']): Share {
  return {
    id,
    author: { id: OWNER, username: 'ayse', displayName: 'Ayşe' },
    caption: '',
    activity: 'WORK_SCHOOL',
    conditions: { type: 'WEATHER', tempMaxC: 11, precipitation: true },
    status,
    photo: null,
    items: [],
    likeCount: 0,
    likedByMe: false,
    createdAt: new Date(NOW).toISOString(),
    own: { visibility: 'NORMAL', canEditCaption: true, wearLogId: 'w1' },
  };
}

function newShare(n: number, overrides: Partial<NewShare> = {}): NewShare {
  return {
    id: key(n),
    wearLogId: `w${n}`,
    wearLogCreatedAt: new Date(NOW - 60_000).toISOString(),
    conditions: { type: 'WEATHER', tempMaxC: 11, precipitation: true },
    activity: 'WORK_SCHOOL',
    caption: 'Bugün',
    itemIds: ['i1'],
    fileUri: `file:///doc/kombin-shares/${key(n)}.jpg`,
    ...overrides,
  };
}

interface Harness {
  engine: ShareEngine;
  deps: ShareEngineDeps;
  files: Set<string>;
  store: Map<string, string>;
  state: { online: boolean; active: boolean; owner: string | null };
  upload: jest.Mock;
  fetchShare: jest.Mock;
  changes: jest.Mock;
}

function harness(): Harness {
  const files = new Set<string>();
  const store = new Map<string, string>();
  const state = { online: true, active: true, owner: OWNER as string | null };
  const upload = jest.fn((job: ShareJob) => Promise.resolve(shareOf(`s-${job.id}`, 'PROCESSING')));
  const fetchShare = jest.fn((id: string) => Promise.resolve(shareOf(id, 'PROCESSING')));
  const changes = jest.fn();
  const deps: ShareEngineDeps = {
    storage: {
      getItem: (k) => Promise.resolve(store.get(k) ?? null),
      setItem: (k, v) => {
        store.set(k, v);
        return Promise.resolve();
      },
      removeItem: (k) => {
        store.delete(k);
        return Promise.resolve();
      },
    },
    now: () => Date.now(),
    isOnline: () => state.online,
    isActive: () => state.active,
    sessionOwner: () => state.owner,
    upload,
    fetchShare,
    locateFile: (name) => `file:///doc/kombin-shares/${name}`,
    fileExists: (uri) => files.has(uri),
    deleteFile: (uri) => files.delete(uri),
    deleteAllFiles: () => files.clear(),
    listFiles: () => [...files],
    onServerChange: changes,
  };
  return { engine: new ShareEngine(deps), deps, files, store, state, upload, fetchShare, changes };
}

async function flush() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

async function advance(_h: Harness, ms: number) {
  await jest.advanceTimersByTimeAsync(ms);
  await flush();
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('ShareEngine', () => {
  it('202: işleniyor; 12.4 ilk 30 sn 2 sn, sonra 10 sn; READY yerel kopyayı siler ve satırı bitirir', async () => {
    const h = harness();
    await h.engine.load(OWNER);
    const share = newShare(1);
    h.files.add(share.fileUri);
    const outcome = await h.engine.submit(share);
    expect(outcome).toEqual({ kind: 'accepted' });
    expect(h.upload).toHaveBeenCalledTimes(1);
    expect(h.engine.localState('w1')).toBe('processing');
    expect(h.engine.hasLocalPhoto('w1')).toBe(true);

    await advance(h, FAST_POLL_MS);
    expect(h.fetchShare).toHaveBeenCalledTimes(1);
    await advance(h, FAST_POLL_MS);
    expect(h.fetchShare).toHaveBeenCalledTimes(2);
    // 30 sn sonra 10 sn aralık.
    await advance(h, 30_000);
    const calls = h.fetchShare.mock.calls.length;
    await advance(h, FAST_POLL_MS);
    expect(h.fetchShare.mock.calls.length).toBe(calls);
    await advance(h, SLOW_POLL_MS);
    expect(h.fetchShare.mock.calls.length).toBeGreaterThan(calls);

    h.fetchShare.mockImplementation((id: string) => Promise.resolve(shareOf(id, 'READY')));
    await advance(h, SLOW_POLL_MS);
    expect(h.engine.getSnapshot().jobs).toHaveLength(0);
    expect(h.files.has(share.fileUri)).toBe(false);
    expect(h.changes).toHaveBeenCalled();
  });

  it('arka plandayken yoklanmaz; öne gelince (resume) hemen yoklanır', async () => {
    const h = harness();
    await h.engine.load(OWNER);
    const share = newShare(1);
    h.files.add(share.fileUri);
    await h.engine.submit(share);
    h.state.active = false;
    await advance(h, FAST_POLL_MS * 3);
    expect(h.fetchShare).not.toHaveBeenCalled();
    h.state.active = true;
    h.engine.resume();
    await advance(h, 0);
    expect(h.fetchShare).toHaveBeenCalledTimes(1);
  });

  it('bağlantı yok: sırada bekler ("queued", offline); bağlantı gelince aynı anahtarla gönderilir', async () => {
    const h = harness();
    await h.engine.load(OWNER);
    const share = newShare(1);
    h.files.add(share.fileUri);
    h.state.online = false;
    const outcome = await h.engine.submit(share);
    expect(outcome).toEqual({ kind: 'queued', offline: true });
    expect(h.upload).not.toHaveBeenCalled();
    expect(h.engine.localState('w1')).toBe('sending');
    h.state.online = true;
    h.engine.resume();
    await flush();
    expect(h.upload).toHaveBeenCalledTimes(1);
    expect(h.upload.mock.calls[0]?.[0]).toMatchObject({ id: key(1), wearLogId: 'w1' });
  });

  it('ağ hatası / zaman aşımı: kısa beklemeden sonra AYNI Idempotency-Key ile yeniden denenir', async () => {
    const h = harness();
    await h.engine.load(OWNER);
    const share = newShare(1);
    h.files.add(share.fileUri);
    h.upload.mockImplementationOnce(() => Promise.reject(new NetworkError()));
    const outcome = await h.engine.submit(share);
    // Telefon bağlıyken zaman aşımı: P-11 "Bağlantı yok" demez (Kugisaki K-1).
    expect(outcome).toEqual({ kind: 'queued', offline: false });
    await advance(h, NETWORK_BACKOFF_MS);
    expect(h.upload).toHaveBeenCalledTimes(2);
    expect(h.upload.mock.calls.map((call) => (call[0] as ShareJob).id)).toEqual([key(1), key(1)]);
    expect(h.engine.localState('w1')).toBe('processing');
  });

  it('429 UPLOAD_PROCESSING_LIMIT: hata değildir; Retry-After kadar bekleyip aynı anahtarla sürer', async () => {
    const h = harness();
    await h.engine.load(OWNER);
    const share = newShare(1);
    h.files.add(share.fileUri);
    h.upload.mockImplementationOnce(() =>
      Promise.reject(
        new ApiError({
          status: 429,
          code: 'UPLOAD_PROCESSING_LIMIT',
          message: 'x',
          retryAfterSeconds: 30,
        }),
      ),
    );
    const outcome = await h.engine.submit(share);
    expect(outcome).toEqual({ kind: 'queued', offline: false });
    await advance(h, 29_000);
    expect(h.upload).toHaveBeenCalledTimes(1);
    await advance(h, 1_000);
    expect(h.upload).toHaveBeenCalledTimes(2);
    expect((h.upload.mock.calls[1]?.[0] as ShareJob).id).toBe(key(1));
  });

  it('P-11 form hatası (BANNED_CONTENT): satır kuyruktan çıkar, fotoğraf dosyası silinmez', async () => {
    const h = harness();
    await h.engine.load(OWNER);
    const share = newShare(1);
    h.files.add(share.fileUri);
    h.upload.mockImplementationOnce(() =>
      Promise.reject(
        new ApiError({ status: 422, code: 'BANNED_CONTENT', message: 'Uygun değil.' }),
      ),
    );
    const outcome = await h.engine.submit(share);
    expect(outcome.kind).toBe('error');
    expect(h.engine.getSnapshot().jobs).toHaveLength(0);
    expect(h.files.has(share.fileUri)).toBe(true);
  });

  it('FAILED (12.4): "Paylaşılamadı, tekrar dene"; yerel kopya durur; Tekrar dene aynı anahtarla gönderir', async () => {
    const h = harness();
    await h.engine.load(OWNER);
    const share = newShare(1);
    h.files.add(share.fileUri);
    await h.engine.submit(share);
    h.fetchShare.mockImplementation((id: string) => Promise.resolve(shareOf(id, 'FAILED')));
    await advance(h, FAST_POLL_MS);
    expect(h.engine.localState('w1')).toBe('failed');
    expect(h.engine.hasLocalPhoto('w1')).toBe(true);
    expect(h.engine.retry('w1')).toBe(true);
    await flush();
    expect(h.upload).toHaveBeenCalledTimes(2);
    expect((h.upload.mock.calls[1]?.[0] as ShareJob).id).toBe(key(1));
  });

  it('24 saat penceresi kapandı: Tekrar dene göndermez, satır kapanır ve yerel kopya silinir', async () => {
    const h = harness();
    await h.engine.load(OWNER);
    const share = newShare(1);
    h.files.add(share.fileUri);
    await h.engine.submit(share);
    h.fetchShare.mockImplementation((id: string) => Promise.resolve(shareOf(id, 'FAILED')));
    await advance(h, FAST_POLL_MS);
    jest.setSystemTime(Date.now() + SHARE_WINDOW_MS);
    expect(h.engine.retry('w1')).toBe(false);
    expect(h.upload).toHaveBeenCalledTimes(1);
    expect(h.engine.localState('w1')).toBe('closed');
    expect(h.engine.hasLocalPhoto('w1')).toBe(false);
    expect(h.files.has(share.fileUri)).toBe(false);
  });

  it('yerel kopya kayboldu: yeniden gönderilmez, "artık paylaşılamaz" (karar 37)', async () => {
    const h = harness();
    await h.engine.load(OWNER);
    const share = newShare(1);
    h.files.add(share.fileUri);
    h.state.online = false;
    await h.engine.submit(share);
    h.files.clear();
    h.state.online = true;
    h.engine.resume();
    await flush();
    expect(h.upload).not.toHaveBeenCalled();
    expect(h.engine.localState('w1')).toBe('closed');
  });

  it('kuyrukta bekleyen gönderim 404 (kombinin bütün parçaları silindi): satır ve kopya silinir, not bir kez', async () => {
    const h = harness();
    await h.engine.load(OWNER);
    const share = newShare(1);
    h.files.add(share.fileUri);
    h.state.online = false;
    await h.engine.submit(share);
    h.upload.mockImplementationOnce(() =>
      Promise.reject(new ApiError({ status: 404, code: 'NOT_FOUND', message: 'Bulunamadı.' })),
    );
    h.state.online = true;
    h.engine.resume();
    await flush();
    expect(h.engine.getSnapshot().jobs).toHaveLength(0);
    expect(h.files.has(share.fileUri)).toBe(false);
    expect(h.engine.getSnapshot().removedNotice).toBe(true);
    expect(h.engine.takeRemovedNotice()).toBe(true);
    expect(h.engine.takeRemovedNotice()).toBe(false);
    await h.engine.flushForTests();
    expect(JSON.parse(h.store.get(SHARE_QUEUE_STORAGE_KEY) ?? '{}').data.removedNotice).toBe(false);
  });

  it('kayıt sahibiyle yazılır; açılışta farklı sahip: kayıt ve yerel kopyalar silinir', async () => {
    const h = harness();
    await h.engine.load(OWNER);
    const share = newShare(1);
    h.files.add(share.fileUri);
    h.state.online = false;
    await h.engine.submit(share);
    await h.engine.flushForTests();
    expect(JSON.parse(h.store.get(SHARE_QUEUE_STORAGE_KEY) ?? '{}').owner).toBe(OWNER);

    const other = new ShareEngine(h.deps);
    await other.load('u2');
    expect(other.getSnapshot().jobs).toHaveLength(0);
    expect(h.files.size).toBe(0);
    expect(h.store.has(SHARE_QUEUE_STORAGE_KEY)).toBe(false);
  });

  it('aynı sahip yeniden açılınca (K-4): gönderilmemiş satır aynı anahtarla yeniden gönderilir; sunucu READY ise satır biter (çift kart yok)', async () => {
    const h = harness();
    await h.engine.load(OWNER);
    const pending = newShare(1);
    const accepted = newShare(2);
    h.files.add(pending.fileUri);
    h.files.add(accepted.fileUri);
    h.files.add('file:///doc/kombin-shares/sahipsiz.jpg');
    await h.engine.submit(accepted);
    h.state.online = false;
    await h.engine.submit(pending);
    await h.engine.flushForTests();

    // Önceki çalıştırmadaki istek sunucuya ulaşmış: 12.3 aynı anahtarla 200 READY.
    h.upload.mockImplementation((job: ShareJob) =>
      Promise.resolve(shareOf(`s-${job.id}`, 'READY')),
    );
    h.state.online = true;
    const reopened = new ShareEngine(h.deps);
    await reopened.load(OWNER);
    await flush();
    expect(h.upload).toHaveBeenLastCalledWith(expect.objectContaining({ id: key(1) }));
    expect(reopened.localState('w1')).toBeNull();
    expect(h.files.has(pending.fileUri)).toBe(false);
    expect(reopened.localState('w2')).toBe('processing');
    // Kayıtsız kopya açılışta silinir.
    expect(h.files.has('file:///doc/kombin-shares/sahipsiz.jpg')).toBe(false);
  });

  it('K-4: açılışta failed + sunucu kaydı önce 12.4 ile doğrulanır; READY ise satır ve kopya silinir', async () => {
    const h = harness();
    await h.engine.load(OWNER);
    const share = newShare(1);
    h.files.add(share.fileUri);
    await h.engine.submit(share);
    h.fetchShare.mockImplementation((id: string) => Promise.resolve(shareOf(id, 'FAILED')));
    await advance(h, FAST_POLL_MS);
    expect(h.engine.localState('w1')).toBe('failed');
    await h.engine.flushForTests();

    h.fetchShare.mockImplementation((id: string) => Promise.resolve(shareOf(id, 'READY')));
    const reopened = new ShareEngine(h.deps);
    await reopened.load(OWNER);
    expect(reopened.localState('w1')).toBe('processing');
    await advance(h, 0);
    expect(reopened.localState('w1')).toBeNull();
    expect(h.files.has(share.fileUri)).toBe(false);
    expect(h.upload).toHaveBeenCalledTimes(1);
  });

  it('K-1: biçimi bozuk 2xx yanıtı sınırlı denenir (aynı anahtar), sonra "Paylaşılamadı"; ekran "Bağlantı yok" demez', async () => {
    const h = harness();
    await h.engine.load(OWNER);
    const share = newShare(1);
    h.files.add(share.fileUri);
    h.upload.mockImplementation(() => Promise.reject(new Error('Beklenmeyen yanıt.')));
    const outcome = await h.engine.submit(share);
    expect(outcome).toEqual({ kind: 'queued', offline: false });
    for (let i = 0; i < 5; i += 1) await advance(h, NETWORK_BACKOFF_MS);
    expect(h.upload).toHaveBeenCalledTimes(MAX_MALFORMED_ATTEMPTS);
    expect(h.engine.localState('w1')).toBe('failed');
    expect(h.files.has(share.fileUri)).toBe(true);
    // Elle "Tekrar dene" sayacı sıfırlar.
    h.upload.mockImplementation((job: ShareJob) =>
      Promise.resolve(shareOf(`s-${job.id}`, 'PROCESSING')),
    );
    expect(h.engine.retry('w1')).toBe(true);
    await flush();
    expect(h.engine.localState('w1')).toBe('processing');
  });

  it('A19 K-4: oturum düşünce kesilen istek bozuk yanıt sayılmaz; aynı kişi girince sürer', async () => {
    const h = harness();
    await h.engine.load(OWNER);
    const share = newShare(1);
    h.files.add(share.fileUri);
    h.upload.mockImplementation(() =>
      Promise.reject(Object.assign(new Error('kesildi'), { name: 'AbortError' })),
    );
    expect(await h.engine.submit(share)).toEqual({ kind: 'queued', offline: false });
    for (let i = 0; i < MAX_MALFORMED_ATTEMPTS; i += 1) {
      h.state.owner = null;
      await advance(h, NETWORK_BACKOFF_MS);
      h.state.owner = OWNER;
      h.engine.resume();
      await flush();
    }
    expect(h.upload).toHaveBeenCalledTimes(1 + MAX_MALFORMED_ATTEMPTS);
    expect(h.engine.jobFor('w1')).toMatchObject({ state: 'queued' });
    expect(h.engine.jobFor('w1')?.malformedAttempts ?? 0).toBe(0);
  });

  describe('A19 K-8: sunucuda kaydı olan başarısız paylaşım, yeniden açılış', () => {
    async function failedThenReopened(session: boolean) {
      const h = harness();
      await h.engine.load(OWNER);
      const share = newShare(1);
      h.files.add(share.fileUri);
      await h.engine.submit(share);
      h.fetchShare.mockImplementation((id: string) => Promise.resolve(shareOf(id, 'FAILED')));
      await advance(h, FAST_POLL_MS);
      expect(h.engine.localState('w1')).toBe('failed');
      await h.engine.flushForTests();
      h.state.owner = session ? OWNER : null;
      const reopened = new ShareEngine(h.deps);
      await reopened.load(OWNER);
      return { h, reopened, share };
    }

    it('oturum yokken fotoğraf 24 saat dolunca silinir (açılışta ve öne gelişte)', async () => {
      const { h, reopened, share } = await failedThenReopened(false);
      expect(h.files.has(share.fileUri)).toBe(true);
      await reopened.flushForTests();
      jest.setSystemTime(Date.now() + SHARE_WINDOW_MS);
      reopened.resume();
      expect(reopened.localState('w1')).toBe('closed');
      expect(h.files.has(share.fileUri)).toBe(false);

      const again = harness();
      again.files.add(share.fileUri);
      again.state.owner = null;
      again.store.set(
        SHARE_QUEUE_STORAGE_KEY,
        JSON.stringify({
          version: 1,
          owner: OWNER,
          data: {
            removedNotice: false,
            jobs: [{ ...share, state: 'failed', shareId: 's1', acceptedAt: null, createdAt: NOW }],
          },
        }),
      );
      await again.engine.load(OWNER);
      expect(again.engine.localState('w1')).toBe('closed');
      expect(again.files.has(share.fileUri)).toBe(false);
    });

    it('oturum varsa pencere dolmuş olsa da önce sunucuya sorulur', async () => {
      const { h, reopened, share } = await failedThenReopened(true);
      jest.setSystemTime(Date.now() + SHARE_WINDOW_MS);
      reopened.resume();
      expect(h.files.has(share.fileUri)).toBe(true);
      h.fetchShare.mockImplementation((id: string) => Promise.resolve(shareOf(id, 'PROCESSING')));
      await advance(h, 0);
      // Sunucu "işleniyor" dedi: artık kabul edilmiş paylaşımdır, pencere uygulanmaz.
      h.state.owner = null;
      reopened.resume();
      expect(reopened.localState('w1')).toBe('processing');
      expect(h.files.has(share.fileUri)).toBe(true);
    });
  });

  it('A19 K-9: sahipsiz kuyruk kayıtsız dosyaları siler; kaydı okunmamış kuyruk dokunmaz', async () => {
    const h = harness();
    const uri = 'file:///doc/kombin-shares/form.jpg';
    h.files.add(uri);
    h.engine.pruneFiles();
    await h.engine.load(undefined);
    h.engine.pruneFiles();
    expect(h.files.has(uri)).toBe(true);
    await h.engine.load(null);
    h.files.add(uri);
    h.engine.pruneFiles();
    expect(h.files.has(uri)).toBe(false);
  });

  it.each([
    [422, 'BANNED_CONTENT', 'Bu metin topluluk kurallarına uygun değil.'],
    [422, 'INVALID_SHARE_ITEMS', 'Parçalar geçersiz.'],
    [400, 'VALIDATION_ERROR', 'Gönderilen bilgiler geçersiz.'],
    [413, 'PAYLOAD_TOO_LARGE', 'Dosya çok büyük.'],
  ])(
    'K-2: arka planda kalıcı ret %i %s: satır kapanır (closedCode ile), kopya silinir, Tekrar dene yok',
    async (status, code, message) => {
      const h = harness();
      await h.engine.load(OWNER);
      const share = newShare(1);
      h.files.add(share.fileUri);
      h.state.online = false;
      await h.engine.submit(share);
      h.upload.mockImplementationOnce(() =>
        Promise.reject(new ApiError({ status, code, message })),
      );
      h.state.online = true;
      h.engine.resume();
      await flush();
      expect(h.engine.localState('w1')).toBe('closed');
      expect(h.engine.jobFor('w1')?.closedCode).toBe(code);
      // API iletisi kayda yazılmaz (Y1j: metin koda göre seçilir).
      expect(h.engine.jobFor('w1')?.closedMessage).toBeUndefined();
      expect(h.files.has(share.fileUri)).toBe(false);
      expect(h.engine.retry('w1')).toBe(false);
      expect(h.upload).toHaveBeenCalledTimes(1);
    },
  );

  it('K-2: arka planda 5xx geçicidir: "Paylaşılamadı, tekrar dene"', async () => {
    const h = harness();
    await h.engine.load(OWNER);
    const share = newShare(1);
    h.files.add(share.fileUri);
    h.state.online = false;
    await h.engine.submit(share);
    h.upload.mockImplementationOnce(() =>
      Promise.reject(new ApiError({ status: 500, code: 'INTERNAL_ERROR', message: 'x' })),
    );
    h.state.online = true;
    h.engine.resume();
    await flush();
    expect(h.engine.localState('w1')).toBe('failed');
    expect(h.engine.hasLocalPhoto('w1')).toBe(true);
  });

  describe.each([
    [403, 'LEGAL_ACCEPTANCE_REQUIRED'],
    [426, 'APP_UPDATE_REQUIRED'],
  ])('A19 Ö-A: %i %s kapısı', (status, code) => {
    const gate = () => Promise.reject(new ApiError({ status, code, message: 'x' }));

    async function blocked() {
      const h = harness();
      await h.engine.load(OWNER);
      const share = newShare(1);
      h.files.add(share.fileUri);
      h.state.online = false;
      await h.engine.submit(share);
      h.state.online = true;
      h.upload.mockImplementationOnce(gate);
      h.engine.resume();
      await flush();
      return { h, share };
    }

    it('satır sırada, fotoğraf telefonda kalır; kendiliğinden yeniden istek gitmez, resume ile sürer', async () => {
      const { h, share } = await blocked();
      expect(h.engine.jobFor('w1')).toMatchObject({ state: 'queued' });
      expect(h.files.has(share.fileUri)).toBe(true);
      await advance(h, 60 * 60_000);
      expect(h.upload).toHaveBeenCalledTimes(1);
      h.engine.resume();
      await flush();
      expect(h.upload).toHaveBeenCalledTimes(2);
      expect((h.upload.mock.calls[1]?.[0] as ShareJob).id).toBe(key(1));
      expect(h.engine.localState('w1')).toBe('processing');
    });

    it('A20: engel kalktıktan sonra gelen eski ret kuyruğu yeniden durdurmaz', async () => {
      const { h } = await blocked();
      let reject!: (error: unknown) => void;
      h.upload.mockImplementationOnce(() => new Promise((_, fail) => (reject = fail)));
      h.engine.resume();
      h.engine.resume();
      reject(new ApiError({ status, code, message: 'x' }));
      await flush();
      expect(h.upload).toHaveBeenCalledTimes(3);
      expect(h.engine.localState('w1')).toBe('processing');
    });

    it('uygulama yeniden açılınca sürer', async () => {
      const { h } = await blocked();
      await h.engine.flushForTests();
      const reopened = new ShareEngine(h.deps);
      await reopened.load(OWNER);
      await flush();
      expect(reopened.localState('w1')).toBe('processing');
    });

    it('24 saat penceresi beklerken de geçerlidir', async () => {
      const { h, share } = await blocked();
      jest.setSystemTime(Date.now() + SHARE_WINDOW_MS);
      h.engine.resume();
      expect(h.engine.localState('w1')).toBe('closed');
      expect(h.files.has(share.fileUri)).toBe(false);
      expect(h.upload).toHaveBeenCalledTimes(1);
    });

    it('P-11 gönderiminde de satır sırada kalır; 12.4 yoklaması da durur', async () => {
      const h = harness();
      await h.engine.load(OWNER);
      const first = newShare(1);
      const second = newShare(2);
      h.files.add(first.fileUri);
      h.files.add(second.fileUri);
      h.upload.mockImplementationOnce(gate);
      expect(await h.engine.submit(first)).toEqual({ kind: 'queued', offline: false });
      expect(h.files.has(first.fileUri)).toBe(true);

      h.fetchShare.mockImplementation(gate);
      await h.engine.submit(second);
      await advance(h, 60_000);
      expect(h.fetchShare).toHaveBeenCalledTimes(1);
    });
  });

  describe('A24: uygulama klasörünün yolu değişti (iOS güncellemesi)', () => {
    const OLD_DIR = 'file:///var/containers/ESKI/Library/Caches/kombin-shares/';

    /** Satır eski klasör yoluyla kayıtlı, dosya yeni klasörde. */
    function moved(fileUri: string | null = `${OLD_DIR}${key(1)}.jpg`) {
      const h = harness();
      const share = newShare(1);
      h.files.add(share.fileUri);
      const job: ShareJob = {
        ...share,
        fileUri,
        state: 'queued',
        shareId: null,
        acceptedAt: null,
        createdAt: NOW,
      };
      h.store.set(
        SHARE_QUEUE_STORAGE_KEY,
        JSON.stringify({ version: 1, owner: OWNER, data: { removedNotice: false, jobs: [job] } }),
      );
      return { h, share };
    }

    it('satır yeni klasörde bulunur, gönderilir ve kayda yeni yol yazılır', async () => {
      const { h, share } = moved();
      await h.engine.load(OWNER);
      await flush();
      expect(h.upload).toHaveBeenCalledTimes(1);
      expect(h.upload).toHaveBeenCalledWith(expect.objectContaining({ fileUri: share.fileUri }));
      expect(h.engine.hasLocalPhoto('w1')).toBe(true);
      await h.engine.flushForTests();
      const record = JSON.parse(h.store.get(SHARE_QUEUE_STORAGE_KEY) ?? '{}');
      expect(record.data.jobs[0].fileUri).toBe(share.fileUri);
    });

    it('dosya yeni klasörde de yoksa satır kapanır, gönderilmez', async () => {
      const { h } = moved();
      h.files.clear();
      await h.engine.load(OWNER);
      await flush();
      expect(h.upload).not.toHaveBeenCalled();
      expect(h.engine.localState('w1')).toBe('closed');
    });

    it('24 saati dolmuş satırın dosyası yeni yoldan silinir', async () => {
      const { h } = moved();
      jest.setSystemTime(NOW + SHARE_WINDOW_MS);
      await h.engine.load(OWNER);
      expect(h.engine.localState('w1')).toBe('closed');
      expect(h.files.size).toBe(0);
    });

    it('başka sahibin satırı yeni yoldan silinir (toplu silmeye dayanmadan)', async () => {
      const { h } = moved();
      const other = new ShareEngine({ ...h.deps, deleteAllFiles: () => undefined });
      await other.load('u2');
      expect(h.files.size).toBe(0);
    });

    it('kayıt okunamazken aynı giyim yeniden paylaşıldıysa eskisinin dosyası yeni yoldan silinir', async () => {
      const { h, share } = moved();
      const disk = { fail: true };
      const engine = new ShareEngine({
        ...h.deps,
        storage: {
          ...h.deps.storage,
          getItem: (k) =>
            disk.fail ? Promise.reject(new Error('disk')) : h.deps.storage.getItem(k),
        },
      });
      await engine.load(OWNER);
      h.state.online = false;
      const next = newShare(2, { wearLogId: 'w1' });
      h.files.add(next.fileUri);
      await engine.submit(next);
      expect(h.files.has(share.fileUri)).toBe(true);
      disk.fail = false;
      engine.resume();
      await flush();
      expect(engine.getSnapshot().jobs.map((job) => job.id)).toEqual([key(2)]);
      expect([...h.files]).toEqual([next.fileUri]);
    });

    it.each([
      ['null', null],
      ['..', `${OLD_DIR}..`],
      ['kaçışlı ayraç', `${OLD_DIR}..%2Fgizli.jpg`],
    ])('yol %s: satır kapanır, klasör dışına çıkılmaz', async (_name, fileUri) => {
      const { h } = moved(fileUri);
      const locateFile = jest.fn(h.deps.locateFile);
      const engine = new ShareEngine({ ...h.deps, locateFile });
      await engine.load(OWNER);
      expect(engine.jobFor('w1')).toMatchObject({ state: 'closed', fileUri: null });
      expect(locateFile).not.toHaveBeenCalled();
    });
  });

  describe('A19 K-D: kayıt okunamıyor (disk hatası)', () => {
    /** Kayıtta bir satır var; yeni motorun okumaları `fail` iken hata verir. */
    async function unreadable() {
      const h = harness();
      await h.engine.load(OWNER);
      const share = newShare(1);
      h.files.add(share.fileUri);
      h.state.online = false;
      await h.engine.submit(share);
      await h.engine.flushForTests();
      const disk = { fail: true };
      const engine = new ShareEngine({
        ...h.deps,
        storage: {
          ...h.deps.storage,
          getItem: (k) =>
            disk.fail ? Promise.reject(new Error('disk')) : h.deps.storage.getItem(k),
        },
      });
      await engine.load(OWNER);
      return { h, engine, disk, share, record: h.store.get(SHARE_QUEUE_STORAGE_KEY) };
    }

    it('dosya ve kayıt durur; sonraki resume okuyup sürdürür, formdaki fotoğrafı silmez', async () => {
      const { h, engine, disk, share, record } = await unreadable();
      engine.resume();
      await flush();
      expect(h.files.has(share.fileUri)).toBe(true);
      expect(h.store.get(SHARE_QUEUE_STORAGE_KEY)).toBe(record);
      const form = 'file:///doc/kombin-shares/form.jpg';
      h.files.add(form);
      disk.fail = false;
      engine.resume();
      await flush();
      expect(engine.jobFor('w1')).toMatchObject({ id: key(1), state: 'queued' });
      expect(h.files.has(form)).toBe(true);
    });

    it('A24: okuma durumu değişince aboneler haber alır; yeniden okurken `unreadable` kalır', async () => {
      const { h, disk } = await unreadable();
      const engine = new ShareEngine({
        ...h.deps,
        storage: {
          ...h.deps.storage,
          getItem: (k) =>
            disk.fail ? Promise.reject(new Error('disk')) : h.deps.storage.getItem(k),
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

    it('arada eklenen paylaşım eski kaydın üzerine yazmaz, okununca ona katılır', async () => {
      const { h, engine, disk, record } = await unreadable();
      const second = newShare(2);
      h.files.add(second.fileUri);
      await engine.submit(second);
      await engine.flushForTests();
      expect(engine.jobFor('w2')).toBeDefined();
      expect(h.store.get(SHARE_QUEUE_STORAGE_KEY)).toBe(record);
      disk.fail = false;
      engine.resume();
      await flush();
      await engine.flushForTests();
      expect(engine.getSnapshot().jobs.map((job) => job.id)).toEqual([key(1), key(2)]);
      expect(
        JSON.parse(h.store.get(SHARE_QUEUE_STORAGE_KEY) ?? '{}').data.jobs as unknown[],
      ).toHaveLength(2);
      expect(h.files.size).toBe(2);
    });
  });

  describe('A25', () => {
    const stored = (h: Harness) =>
      JSON.parse(h.store.get(SHARE_QUEUE_STORAGE_KEY) ?? 'null') as {
        owner: string;
        data: { jobs: ShareJob[] };
      } | null;

    type Stored = NonNullable<ReturnType<typeof stored>>;
    const withRow = (row: unknown) => (record: Stored) =>
      JSON.stringify({ ...record, data: { ...record.data, jobs: [...record.data.jobs, row] } });
    it.each<[string, (record: Stored) => string]>([
      ['geçersiz JSON', (record) => JSON.stringify(record).slice(0, -1)],
      ['null satır', withRow(null)],
      ['metin satır', withRow('satır')],
      ['dizi satır', withRow([])],
      ['sürüm 2', (record) => JSON.stringify({ ...record, version: 2 })],
      ['sürüm eksik', (record) => JSON.stringify({ ...record, version: undefined })],
    ])('bozuk kayıt (%s): bütünüyle silinir, yeni paylaşım gönderilir', async (_name, corrupt) => {
      const h = harness();
      await h.engine.load(OWNER);
      h.state.online = false;
      h.files.add(newShare(1).fileUri);
      await h.engine.submit(newShare(1));
      await h.engine.flushForTests();
      h.store.set(SHARE_QUEUE_STORAGE_KEY, corrupt(stored(h)!));
      const reopened = new ShareEngine(h.deps);
      await reopened.load(OWNER);
      expect(reopened.getReadState()).toBe('ready');
      expect(reopened.getSnapshot().jobs).toHaveLength(0);
      expect(h.store.has(SHARE_QUEUE_STORAGE_KEY)).toBe(false);
      expect(h.files.size).toBe(0);
      h.files.add(newShare(2).fileUri);
      await reopened.submit(newShare(2));
      await reopened.flushForTests();
      expect(stored(h)?.data.jobs).toMatchObject([{ id: key(2) }]);
      h.state.online = true;
      reopened.resume();
      expect(h.upload.mock.calls).toMatchObject([[{ id: key(2) }]]);
    });

    it.each<[string, (row: ShareJob) => object]>([
      ['boş nesne', () => ({})],
      ['kimlik eksik', (row) => ({ ...row, id: undefined })],
      ['durum eksik', (row) => ({ ...row, state: undefined })],
      ['dosya yolu eksik', (row) => ({ ...row, fileUri: undefined })],
    ])(
      'iç alanı eksik satır (%s) kaydı bozmaz: sağlam satırlar gönderilir',
      async (_name, strip) => {
        const h = harness();
        await h.engine.load(OWNER);
        h.state.online = false;
        for (const share of [newShare(1), newShare(3)]) {
          h.files.add(share.fileUri);
          await h.engine.submit(share);
        }
        await h.engine.flushForTests();
        const record = stored(h)!;
        const [first, last] = record.data.jobs;
        const { id, wearLogId, fileUri } = newShare(2);
        const partial = strip({ ...first!, id, wearLogId, fileUri });
        h.store.set(
          SHARE_QUEUE_STORAGE_KEY,
          JSON.stringify({ ...record, data: { ...record.data, jobs: [first, partial, last] } }),
        );
        const reopened = new ShareEngine(h.deps);
        await reopened.load(OWNER);
        await reopened.flushForTests();
        const healthy = [key(1), key(3)].map(
          (jobId) => expect.objectContaining({ id: jobId, state: 'queued' }) as unknown,
        );
        expect(reopened.getSnapshot().jobs).toEqual(expect.arrayContaining(healthy));
        expect(stored(h)?.data.jobs).toEqual(expect.arrayContaining(healthy));
        expect([...h.files]).toEqual([newShare(1).fileUri, newShare(3).fileUri]);
        h.state.online = true;
        reopened.resume();
        await advance(h, 0);
        expect(h.upload.mock.calls.map(([job]) => (job as ShareJob).id)).toEqual([key(1), key(3)]);
      },
    );

    /** Kayıtta bir satır varken çıkış yapıldı; `disk.fail` iken silme hata verir. */
    async function signedOutWithLeftover() {
      const h = harness();
      const disk = { fail: true };
      const removeItem = jest.fn((k: string) =>
        disk.fail ? Promise.reject(new Error('disk')) : h.deps.storage.removeItem(k),
      );
      const engine = new ShareEngine({ ...h.deps, storage: { ...h.deps.storage, removeItem } });
      await engine.load(OWNER);
      h.state.online = false;
      h.files.add(newShare(1).fileUri);
      await engine.submit(newShare(1));
      await engine.flushForTests();
      h.state.owner = null;
      await engine.clear();
      expect(stored(h)?.data.jobs).toHaveLength(1);
      expect(h.files.size).toBe(0);
      expect(engine.getReadState()).toBe('ready');
      return { h, engine, disk, removeItem };
    }

    it('kayıt silinemedi: çıkış tamamlanır; her resume yeniden dener, silinince bırakır', async () => {
      const { h, engine, disk, removeItem } = await signedOutWithLeftover();
      engine.resume();
      await engine.flushForTests();
      expect(removeItem).toHaveBeenCalledTimes(2);
      disk.fail = false;
      engine.resume();
      await engine.flushForTests();
      expect(h.store.has(SHARE_QUEUE_STORAGE_KEY)).toBe(false);
      engine.resume();
      await engine.flushForTests();
      expect(removeItem).toHaveBeenCalledTimes(3);
    });

    it('kayıt silinemedi: yeni oturumun kaydı eskisinin yerini alır, yeniden deneme onu silmez', async () => {
      const { h, engine, disk, removeItem } = await signedOutWithLeftover();
      h.state.owner = 'u2';
      disk.fail = false;
      // Yeniden deneme sıradayken yeni paylaşım yazılır.
      engine.resume();
      h.files.add(newShare(2).fileUri);
      await engine.submit(newShare(2));
      engine.resume();
      await engine.flushForTests();
      engine.resume();
      await engine.flushForTests();
      expect(removeItem).toHaveBeenCalledTimes(2);
      expect(stored(h)).toMatchObject({ owner: 'u2', data: { jobs: [{ id: key(2) }] } });
      expect(stored(h)?.data.jobs).toHaveLength(1);
    });

    it('kayıt silinemedi: yeniden okunursa aynı kişinin kuyruğuna da karışmaz', async () => {
      const { h, engine } = await signedOutWithLeftover();
      h.state.owner = OWNER;
      await engine.load(OWNER);
      expect(engine.getSnapshot().jobs).toHaveLength(0);
      // Silme hâlâ hata veriyor: üzerine boş kuyruk yazılır.
      engine.resume();
      await engine.flushForTests();
      expect(stored(h)).toMatchObject({ owner: OWNER, data: { jobs: [] } });
    });

    it('açılışta sahipsiz kayıt silinemezse de yeniden denenir', async () => {
      const { h, disk, removeItem } = await signedOutWithLeftover();
      const engine = new ShareEngine({ ...h.deps, storage: { ...h.deps.storage, removeItem } });
      await engine.load(null);
      expect(stored(h)).not.toBeNull();
      disk.fail = false;
      engine.resume();
      await engine.flushForTests();
      expect(stored(h)).toBeNull();
    });
  });

  it('K-3: 10 sn yoklama zamanlayıcısı kuruluyken yeni kabul edilen paylaşım 2 sn içinde yoklanır', async () => {
    const h = harness();
    await h.engine.load(OWNER);
    const first = newShare(1);
    h.files.add(first.fileUri);
    await h.engine.submit(first);
    await advance(h, 32_000);
    // İlk paylaşım yavaş yoklamada (10 sn zamanlayıcı kurulu).
    const before = h.fetchShare.mock.calls.length;
    const second = newShare(2);
    h.files.add(second.fileUri);
    await h.engine.submit(second);
    await advance(h, FAST_POLL_MS);
    expect(h.fetchShare.mock.calls.length).toBeGreaterThan(before);
    expect(h.fetchShare).toHaveBeenLastCalledWith(`s-${key(2)}`);
  });

  it('oturum sahibi kuyruğun sahibi değilse gönderilmez; clear() kopyaları ve kaydı siler', async () => {
    const h = harness();
    await h.engine.load(OWNER);
    const share = newShare(1);
    h.files.add(share.fileUri);
    h.state.online = false;
    await h.engine.submit(share);
    h.state.owner = null;
    h.state.online = true;
    h.engine.resume();
    await flush();
    expect(h.upload).not.toHaveBeenCalled();
    await h.engine.clear();
    expect(h.files.size).toBe(0);
    expect(h.store.has(SHARE_QUEUE_STORAGE_KEY)).toBe(false);
    expect(h.engine.getSnapshot().jobs).toHaveLength(0);
  });

  it('ALREADY_SHARED (arka planda): satır ve kopya silinir', async () => {
    const h = harness();
    await h.engine.load(OWNER);
    const share = newShare(1);
    h.files.add(share.fileUri);
    h.state.online = false;
    await h.engine.submit(share);
    h.upload.mockImplementationOnce(() =>
      Promise.reject(new ApiError({ status: 409, code: 'ALREADY_SHARED', message: 'x' })),
    );
    h.state.online = true;
    h.engine.resume();
    await flush();
    expect(h.engine.getSnapshot().jobs).toHaveLength(0);
    expect(h.files.size).toBe(0);
  });

  it('feedJobs: kapanan satır yalnız bu çalıştırmada akışta kalır', async () => {
    const h = harness();
    await h.engine.load(OWNER);
    const share = newShare(1);
    h.files.add(share.fileUri);
    await h.engine.submit(share);
    h.fetchShare.mockImplementation((id: string) => Promise.resolve(shareOf(id, 'FAILED')));
    await advance(h, FAST_POLL_MS);
    jest.setSystemTime(Date.now() + SHARE_WINDOW_MS);
    h.engine.retry('w1');
    expect(h.engine.feedJobs().map((job) => job.state)).toEqual(['closed']);
    await h.engine.flushForTests();
    const reopened = new ShareEngine(h.deps);
    await reopened.load(OWNER);
    expect(reopened.feedJobs()).toHaveLength(0);
    expect(reopened.localState('w1')).toBe('closed');
  });
});

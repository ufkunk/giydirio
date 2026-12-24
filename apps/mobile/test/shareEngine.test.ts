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

// S-300: oturum `401` ile düşünce önbellekler hemen silinir, gönderilmemiş kuyruklar en çok 7 gün
// bekler. Uygulamanın kendi sorgu istemcisi, kuyrukları ve güvenli depo kayıtlarıyla.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Image } from 'expo-image';
import { onlineManager } from '@tanstack/react-query';
import { persistQueryClientSubscribe } from '@tanstack/react-query-persist-client';
import * as SecureStore from 'expo-secure-store';
import '../src/media/imageCache';
import { apiRequest } from '../src/api/client';
import {
  PERSIST_BUSTER,
  QUERY_CACHE_STORAGE_KEY,
  appQueryClient,
  queryPersister,
} from '../src/query/queryClient';
import { SECURE_KEYS } from '../src/session/secureStorage';
import { getSessionState, resetSessionForTests } from '../src/session/session';
import { UNSENT_MAX_AGE_MS, runSessionTask } from '../src/session/sessionEnd';
import {
  checkUnsentDeadline,
  completeSignIn,
  openStoredSession,
  readCacheOwner,
  signOutLocally,
} from '../src/session/userData';
import { SHARE_QUEUE_STORAGE_KEY } from '../src/share/engine';
import { connectShareQueue, shareQueue } from '../src/share/queue';
import { UPLOAD_QUEUE_STORAGE_KEY } from '../src/upload/engine';
import { connectUploadQueue, uploadQueue } from '../src/upload/queue';
import { TOKEN, USER_ID, resetApp, sessionBody } from './appHarness';
import { fileSet, jsonResponse, mockFetch, secureStoreMap } from './helpers';

const OTHER_ID = '9d8c7b6a-5f4e-4d3c-8b2a-1a0b9c8d7e6f';
const UPLOAD_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const SHARE_ID = 'eeeeeeee-0000-4000-8000-000000000001';
const UPLOAD_URI = `file:///cache/kombin-uploads/${UPLOAD_ID}.jpg`;
const SHARE_URI = `file:///cache/kombin-shares/${SHARE_ID}.jpg`;
const ORPHAN_URI = 'file:///cache/kombin-shares/kuyruga-verilmemis.jpg';
const START = Date.parse('2026-12-26T09:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

let now = START;
let clearDisk: jest.SpyInstance;

const settle = () => runSessionTask(() => Promise.resolve());
const signIn = (id = USER_ID) => completeSignIn(appQueryClient, sessionBody(id) as never);
const secure = (key: string) => secureStoreMap().get(key);
const end = () => JSON.parse(secure(SECURE_KEYS.sessionEnd) ?? 'null') as unknown;
const unauthorized = () =>
  jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'Oturumun sona erdi.' } });

/** Giriş yapılmış, önbelleği dolu, bağlantısız kaldığı için iki kuyruğu da bekleyen kullanıcı. */
async function seedUser(): Promise<void> {
  await signIn();
  appQueryClient.setQueryData(['wardrobe'], ['parça-1']);
  await AsyncStorage.setItem(QUERY_CACHE_STORAGE_KEY, '{"persisted":true}');
  onlineManager.setOnline(false);
  for (const uri of [UPLOAD_URI, SHARE_URI, ORPHAN_URI]) fileSet().add(uri);
  uploadQueue.enqueue(
    [{ id: UPLOAD_ID, fileName: 'a.jpg', fileUri: UPLOAD_URI, sourceHash: 'a'.repeat(64) }],
    { duplicateChecked: true },
  );
  await shareQueue.submit({
    id: SHARE_ID,
    wearLogId: 'dddddddd-0000-4000-8000-000000000001',
    wearLogCreatedAt: new Date(now).toISOString(),
    conditions: {} as never,
    activity: 'WORK_SCHOOL',
    caption: '',
    itemIds: [],
    fileUri: SHARE_URI,
  });
  await Promise.all([uploadQueue.flushForTests(), shareQueue.flushForTests()]);
}

async function expire(): Promise<void> {
  mockFetch(unauthorized);
  await apiRequest('/me').catch(() => undefined);
  await settle();
}

/** Uygulama kapanıp açılır (`_layout.tsx` `bootstrap` ile aynı sıra). */
async function relaunch(): Promise<string | null | undefined> {
  resetSessionForTests();
  appQueryClient.clear();
  queryPersister.setOwner(null);
  const owner = await openStoredSession(appQueryClient);
  await uploadQueue.load(owner);
  await shareQueue.load(owner);
  return owner;
}

async function expectQueues(kept: boolean): Promise<void> {
  expect(uploadQueue.getSnapshot().entries).toHaveLength(kept ? 1 : 0);
  expect(fileSet().has(UPLOAD_URI)).toBe(kept);
  expect((await AsyncStorage.getItem(UPLOAD_QUEUE_STORAGE_KEY)) !== null).toBe(kept);
  if (kept) return;
  expect(shareQueue.getSnapshot().jobs).toHaveLength(0);
  expect(fileSet().has(SHARE_URI)).toBe(false);
  expect(await AsyncStorage.getItem(SHARE_QUEUE_STORAGE_KEY)).toBeNull();
}

beforeEach(async () => {
  now = START;
  await resetApp();
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  clearDisk = jest.spyOn(Image, 'clearDiskCache').mockResolvedValue(true);
  mockFetch(() => Promise.reject(new TypeError('Network request failed')));
});

afterEach(async () => {
  await settle();
  appQueryClient.clear();
  jest.restoreAllMocks();
  await resetApp();
});

describe('401: oturum düşer', () => {
  it('jeton, sorgu ve görsel önbelleği hemen silinir; kuyruklar, etiket ve düşme anı kalır', async () => {
    await seedUser();
    clearDisk.mockClear();
    now += HOUR;
    await expire();

    expect(getSessionState()).toEqual({ status: 'expired', token: null });
    expect(secure(SECURE_KEYS.sessionToken)).toBeUndefined();
    expect(appQueryClient.getQueryCache().getAll()).toHaveLength(0);
    expect(await AsyncStorage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();
    expect(clearDisk).toHaveBeenCalled();

    await expectQueues(true);
    expect(shareQueue.getSnapshot().jobs).toHaveLength(1);
    expect(fileSet().has(SHARE_URI)).toBe(true);
    // Kuyruğa verilmemiş paylaşım fotoğrafı kalmaz.
    expect(fileSet().has(ORPHAN_URI)).toBe(false);
    expect(await readCacheOwner()).toBe(USER_ID);
    expect(end()).toEqual({ kind: 'expired', at: now, seenAt: now });
  });

  it('eski jetonla yola çıkmış isteğin geç gelen 401 yanıtı yeni oturuma dokunmaz', async () => {
    await seedUser();
    let answer!: (response: Response) => void;
    mockFetch(() => new Promise<Response>((resolve) => (answer = resolve)));
    const late = apiRequest('/me').catch(() => undefined);
    await completeSignIn(appQueryClient, { ...sessionBody(), token: 'B'.repeat(43) } as never);
    appQueryClient.setQueryData(['wardrobe'], ['yeni-parça']);
    answer(unauthorized());
    await late;
    await settle();

    expect(getSessionState()).toEqual({ status: 'signedIn', token: 'B'.repeat(43) });
    expect(secure(SECURE_KEYS.sessionToken)).toBe('B'.repeat(43));
    expect(appQueryClient.getQueryData(['wardrobe'])).toEqual(['yeni-parça']);
    expect(end()).toBeNull();
  });

  it('yoldaki isteğin gövdesi 401 sonrası gelirse silinen önbellek ne bellekte ne diskte geri yazılır', async () => {
    await seedUser();
    const unsubscribe = persistQueryClientSubscribe({
      queryClient: appQueryClient,
      persister: queryPersister,
      buster: PERSIST_BUSTER,
    });
    let sendBody!: (text: string) => void;
    let reading = false;
    mockFetch((request) => {
      if (request.url.endsWith('/me')) return unauthorized();
      const response = jsonResponse(200, {});
      // Başlıklar geldi, gövde bekleniyor: `fetch` artık iptal edilemez.
      response.text = () => {
        reading = true;
        return new Promise<string>((resolve) => (sendBody = resolve));
      };
      return response;
    });
    const write = apiRequest('/wardrobe/items/1', { method: 'PATCH', body: {} }).then(
      (item) => appQueryClient.setQueryData(['wardrobe', 'item'], item),
      (error: unknown) => (error as Error).name,
    );
    while (!reading) await Promise.resolve();
    await apiRequest('/me').catch(() => undefined);
    await settle();
    sendBody('{"id":"gizli-parça"}');

    expect(await write).toBe('AbortError');
    await queryPersister.flush();
    unsubscribe();
    expect(appQueryClient.getQueryCache().getAll()).toHaveLength(0);
    expect(await AsyncStorage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();
  });
});

describe('sonraki giriş', () => {
  it('aynı kullanıcı: kuyruk sürer, düşme anı silinir', async () => {
    await seedUser();
    await expire();
    now += 6 * DAY;
    expect(await signIn()).toEqual({ unsentCleared: false });
    await expectQueues(true);
    expect(end()).toBeNull();
  });

  it('farklı kullanıcı: kuyruklar hemen silinir', async () => {
    await seedUser();
    await expire();
    expect(await signIn(OTHER_ID)).toEqual({ unsentCleared: true });
    await expectQueues(false);
    expect(await readCacheOwner()).toBe(OTHER_ID);
    expect(end()).toBeNull();
  });

  it('aynı kullanıcı 7 gün dolduktan sonra girerse kuyruklar silinir', async () => {
    await seedUser();
    await expire();
    now += UNSENT_MAX_AGE_MS;
    expect(await signIn()).toEqual({ unsentCleared: true });
    await expectQueues(false);
    expect(getSessionState().status).toBe('signedIn');
  });

  it('401 temizliği sürerken yapılan giriş onu bekler: yeni oturum silinmez', async () => {
    await seedUser();
    mockFetch(unauthorized);
    await apiRequest('/me').catch(() => undefined);
    await signIn();
    await settle();
    expect(getSessionState().status).toBe('signedIn');
    expect(secure(SECURE_KEYS.sessionToken)).toBe(TOKEN);
    expect(appQueryClient.getQueryData(['me'])).toMatchObject({ id: USER_ID });
    expect(end()).toBeNull();
  });
});

describe('giriş yapılmazsa en çok 7 gün', () => {
  it('açılışta denetlenir: 7 günden önce kalır, dolunca hepsi silinir', async () => {
    await seedUser();
    await expire();
    now = START + UNSENT_MAX_AGE_MS - 1;
    expect(await relaunch()).toBe(USER_ID);
    await expectQueues(true);
    expect(end()).toEqual({ kind: 'expired', at: START, seenAt: now });

    now = START + UNSENT_MAX_AGE_MS;
    expect(await relaunch()).toBeNull();
    await expectQueues(false);
    expect(await readCacheOwner()).toBeNull();
    expect(end()).toBeNull();
  });

  it('uygulama öne gelince de denetlenir; oturum açıkken dokunulmaz', async () => {
    await seedUser();
    await expire();
    now += UNSENT_MAX_AGE_MS - 1;
    await checkUnsentDeadline(appQueryClient);
    await expectQueues(true);
    now += 1;
    await checkUnsentDeadline(appQueryClient);
    await expectQueues(false);

    await seedUser();
    now += 30 * DAY;
    await checkUnsentDeadline(appQueryClient);
    expect(uploadQueue.getSnapshot().entries).toHaveLength(1);
    expect(getSessionState().status).toBe('signedIn');
  });

  it('saat düşme anından geriye alınırsa silinir', async () => {
    await seedUser();
    await expire();
    now -= DAY;
    expect(await relaunch()).toBeNull();
    await expectQueues(false);
  });

  it('saat düşme anından sonraki bir ana geri alınırsa da silinir; küçük düzeltme sayılmaz', async () => {
    await seedUser();
    await expire();
    now = START + 6 * DAY;
    await relaunch();
    now -= 60 * 1000;
    expect(await relaunch()).toBe(USER_ID);
    await expectQueues(true);
    // 6. günden 1. güne: `at`'a göre hâlâ 7 günden az, ama geçen süre artık bilinmiyor.
    now = START + DAY;
    expect(await relaunch()).toBeNull();
    await expectQueues(false);
  });

  it('düşme anı yazılamadıysa süre sonraki açılışta başlar, sonsuza uzamaz', async () => {
    await seedUser();
    const set = jest.mocked(SecureStore.setItemAsync);
    set.mockRejectedValueOnce(new Error('anahtar zinciri'));
    await expire();
    expect(end()).toBeNull();
    now += DAY;
    await relaunch();
    expect(end()).toEqual({ kind: 'expired', at: now, seenAt: now });
    now += UNSENT_MAX_AGE_MS;
    expect(await relaunch()).toBeNull();
    await expectQueues(false);
  });
});

describe('yarıda kesilen silme sonraki açılışta tamamlanır', () => {
  it('401: düşme anı yazıldı, jeton ve önbellek silinemeden kapandı', async () => {
    await seedUser();
    secureStoreMap().set(
      SECURE_KEYS.sessionEnd,
      JSON.stringify({ kind: 'expired', at: now, seenAt: now }),
    );
    clearDisk.mockClear();
    expect(await relaunch()).toBe(USER_ID);
    expect(getSessionState().status).toBe('signedOut');
    expect(secure(SECURE_KEYS.sessionToken)).toBeUndefined();
    expect(await AsyncStorage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();
    expect(clearDisk).toHaveBeenCalled();
    await expectQueues(true);
  });

  it('401: jeton silindi, önbellek silinemeden kapandı', async () => {
    await seedUser();
    secureStoreMap().delete(SECURE_KEYS.sessionToken);
    clearDisk.mockClear();
    expect(await relaunch()).toBe(USER_ID);
    expect(await AsyncStorage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();
    expect(clearDisk).toHaveBeenCalled();
    await expectQueues(true);
  });

  it.each([true, false])(
    'çıkış (jeton duruyor: %p): kuyruklar dahil hepsi silinir',
    async (kept) => {
      await seedUser();
      secureStoreMap().set(SECURE_KEYS.sessionEnd, JSON.stringify({ kind: 'wipe' }));
      if (!kept) secureStoreMap().delete(SECURE_KEYS.sessionToken);
      expect(await relaunch()).toBeNull();
      expect(getSessionState().status).toBe('signedOut');
      await expectQueues(false);
      expect(await AsyncStorage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();
      expect(secureStoreMap().size).toBe(0);
    },
  );

  it('çıkış silme niyetini jetondan önce yazar; jeton silinemezse sonraki açılış tamamlar', async () => {
    await seedUser();
    const remove = jest.mocked(SecureStore.deleteItemAsync);
    const order: string[] = [];
    const original = remove.getMockImplementation()!;
    remove.mockImplementation((key, options) => {
      if (key !== SECURE_KEYS.sessionToken) return original(key, options);
      order.push(`jeton silinirken kayıt: ${secure(SECURE_KEYS.sessionEnd)}`);
      return Promise.reject(new Error('anahtar zinciri'));
    });
    try {
      await signOutLocally(appQueryClient);
    } finally {
      remove.mockImplementation(original);
    }
    expect(order[0]).toBe('jeton silinirken kayıt: {"kind":"wipe"}');
    expect(secure(SECURE_KEYS.sessionToken)).toBe(TOKEN);
    await expectQueues(false);

    await relaunch();
    expect(getSessionState().status).toBe('signedOut');
    expect(secureStoreMap().size).toBe(0);
  });
});

describe('K-5: sahip etiketi geçici olarak okunamıyor', () => {
  /** `keys` okunamazken `run` çalışır. */
  async function unreadable<T>(keys: readonly string[], run: () => Promise<T>): Promise<T> {
    const get = jest.mocked(SecureStore.getItemAsync);
    const original = get.getMockImplementation()!;
    get.mockImplementation((key, options) =>
      keys.includes(key) ? Promise.reject(new Error('anahtar zinciri')) : original(key, options),
    );
    try {
      return await run();
    } finally {
      get.mockImplementation(original);
    }
  }
  const OWNER_KEY = [SECURE_KEYS.cacheOwner];

  it('açılışta: kuyruklar ve düşme anı durur, 7 gün baştan başlamaz', async () => {
    await seedUser();
    await expire();
    now = START + 6 * DAY;
    expect(await unreadable(OWNER_KEY, relaunch)).toBeUndefined();
    expect(end()).toEqual({ kind: 'expired', at: START, seenAt: START });
    expect(fileSet().has(UPLOAD_URI)).toBe(true);
    expect(fileSet().has(SHARE_URI)).toBe(true);
    expect(await AsyncStorage.getItem(UPLOAD_QUEUE_STORAGE_KEY)).not.toBeNull();
    expect(await AsyncStorage.getItem(SHARE_QUEUE_STORAGE_KEY)).not.toBeNull();

    expect(await relaunch()).toBe(USER_ID);
    await expectQueues(true);
    now = START + UNSENT_MAX_AGE_MS;
    expect(await relaunch()).toBeNull();
    await expectQueues(false);
  });

  it('öne gelişte: düşme kaydı silinmez; süre dolduysa etiket okunamasa da silinir', async () => {
    await seedUser();
    await expire();
    now += DAY;
    await unreadable(OWNER_KEY, () => checkUnsentDeadline(appQueryClient));
    expect(end()).toEqual({ kind: 'expired', at: START, seenAt: START });
    await expectQueues(true);
    now = START + UNSENT_MAX_AGE_MS;
    await unreadable(OWNER_KEY, () => checkUnsentDeadline(appQueryClient));
    await expectQueues(false);
  });

  it('o açılışta aynı kişi girerse kuyruklar yüklenir; başka kişi girerse silinir', async () => {
    await seedUser();
    await expire();
    await unreadable(OWNER_KEY, relaunch);
    expect(uploadQueue.getSnapshot().entries).toHaveLength(0);
    expect(await signIn()).toEqual({ unsentCleared: false });
    await expectQueues(true);
    expect(shareQueue.getSnapshot().jobs).toHaveLength(1);
    expect(shareQueue.getOwner()).toBe(USER_ID);

    await expire();
    await unreadable(OWNER_KEY, relaunch);
    expect(await signIn(OTHER_ID)).toEqual({ unsentCleared: true });
    await expectQueues(false);
  });

  it.each(['GET /me', 'öne geliş'])(
    'A19 K-E: oturum açıkken okunamayan etiket %s ile geri gelir; kuyruk sürer, yeni seçim atılmaz',
    async (source) => {
      await seedUser();
      const disconnect = [connectUploadQueue(), connectShareQueue()];
      await unreadable(OWNER_KEY, relaunch);
      expect(getSessionState().status).toBe('signedIn');
      expect(queryPersister.getOwner()).toBeNull();
      if (source === 'GET /me') {
        // Etiket bu arada yine okunamıyor: kimlik yanıttan gelir.
        await unreadable(OWNER_KEY, async () => {
          onlineManager.setOnline(true);
          await appQueryClient.fetchQuery({
            queryKey: ['me'],
            queryFn: () => ({ id: USER_ID }),
          });
          onlineManager.setOnline(false);
          await settle();
        });
      } else {
        await checkUnsentDeadline(appQueryClient);
      }
      await settle();
      expect(queryPersister.getOwner()).toBe(USER_ID);
      const next = 'file:///cache/kombin-uploads/yeni.jpg';
      fileSet().add(next);
      uploadQueue.enqueue(
        [{ id: 'yeni', fileName: 'b.jpg', fileUri: next, sourceHash: 'b'.repeat(64) }],
        { duplicateChecked: true },
      );
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
      expect(uploadQueue.getSnapshot().entries.map((entry) => entry.id)).toEqual([
        UPLOAD_ID,
        'yeni',
      ]);
      expect(fileSet().has(next)).toBe(true);
      expect(shareQueue.getSnapshot().jobs).toHaveLength(1);
      for (const off of disconnect) off();
    },
  );

  it('oturum sürerken güvenli depo hiç okunamadıysa sonraki açılışta oturum ve kuyruklar durur', async () => {
    await seedUser();
    await unreadable(Object.values(SECURE_KEYS), relaunch);
    expect(getSessionState().status).toBe('signedOut');
    await relaunch();
    expect(getSessionState().status).toBe('signedIn');
    await expectQueues(true);
  });
});

it('K-7: girişte düşme kaydı silinemezse yeni oturum sonraki açılışta kapanmaz', async () => {
  await seedUser();
  await expire();
  const remove = jest.mocked(SecureStore.deleteItemAsync);
  const original = remove.getMockImplementation()!;
  remove.mockImplementation((key, options) =>
    key === SECURE_KEYS.sessionEnd
      ? Promise.reject(new Error('anahtar zinciri'))
      : original(key, options),
  );
  try {
    await signIn();
  } finally {
    remove.mockImplementation(original);
  }
  expect(await relaunch()).toBe(USER_ID);
  expect(getSessionState()).toEqual({ status: 'signedIn', token: TOKEN });
  await expectQueues(true);
  // Yeni oturum düşünce süre o andan sayılır.
  now += DAY;
  await expire();
  expect(end()).toEqual({ kind: 'expired', at: now, seenAt: now });
});

it('K-9: kuyruğa hiç iş verilmemiş oturum düşünce hazırlanan fotoğraf kopyaları da silinir', async () => {
  const orphanUpload = 'file:///cache/kombin-uploads/kuyruga-verilmemis.jpg';
  await signIn();
  expect(shareQueue.getOwner()).toBeNull();
  fileSet().add(ORPHAN_URI);
  fileSet().add(orphanUpload);
  await expire();
  expect(fileSet().has(ORPHAN_URI)).toBe(false);
  expect(fileSet().has(orphanUpload)).toBe(false);
});

it('A19 Ö-A, A20: bekleyen sözleşme kabul edilince iki kuyruk da sürdürülür (bir kez)', async () => {
  const me = (pendingDocuments: string[]) => ({
    ...sessionBody().me,
    legal: { pendingDocuments, firstAcceptance: false },
  });
  await signIn();
  const disconnect = [connectShareQueue(), connectUploadQueue()];
  const resume = jest.spyOn(shareQueue, 'resume');
  const resumeUpload = jest.spyOn(uploadQueue, 'resume');
  appQueryClient.setQueryData(['me'], me(['TERMS_OF_USE']));
  expect(resume).not.toHaveBeenCalled();
  expect(resumeUpload).not.toHaveBeenCalled();
  appQueryClient.setQueryData(['me'], me([]));
  appQueryClient.setQueryData(['me'], me([]));
  expect(resume).toHaveBeenCalledTimes(1);
  expect(resumeUpload).toHaveBeenCalledTimes(1);
  for (const off of disconnect) off();
});

it('A20: yasal kabul bekleyen yükleme de oturum düşünce en çok 7 gün kalır', async () => {
  await seedUser();
  mockFetch(() =>
    jsonResponse(403, { error: { code: 'LEGAL_ACCEPTANCE_REQUIRED', message: 'Kabul gerekli.' } }),
  );
  onlineManager.setOnline(true);
  uploadQueue.resume();
  while (uploadQueue.getSnapshot().gateHeld !== true) await new Promise(setImmediate);
  await expire();
  now += 6 * DAY;
  expect(await relaunch()).toBe(USER_ID);
  await expectQueues(true);
  expect(uploadQueue.getSnapshot().entries[0]?.state).toBe('queued');
  now += DAY;
  await checkUnsentDeadline(appQueryClient);
  await expectQueues(false);
});

it('çıkış her şeyi hemen siler, beklemeye almaz', async () => {
  await seedUser();
  await signOutLocally(appQueryClient);
  await expectQueues(false);
  expect(appQueryClient.getQueryCache().getAll()).toHaveLength(0);
  expect(secureStoreMap().size).toBe(0);
});

it('açılışta jeton okunamazsa oturum bitmiş sayılmaz: sonraki açılışta sürer', async () => {
  await seedUser();
  const get = jest.mocked(SecureStore.getItemAsync);
  const original = get.getMockImplementation()!;
  get.mockImplementation((key, options) =>
    key === SECURE_KEYS.sessionToken
      ? Promise.reject(new Error('anahtar zinciri'))
      : original(key, options),
  );
  try {
    await relaunch();
    expect(getSessionState().status).toBe('signedOut');
    await checkUnsentDeadline(appQueryClient);
  } finally {
    get.mockImplementation(original);
  }
  expect(end()).toBeNull();
  await relaunch();
  expect(getSessionState()).toEqual({ status: 'signedIn', token: TOKEN });
  expect(uploadQueue.getSnapshot().entries).toHaveLength(1);
});

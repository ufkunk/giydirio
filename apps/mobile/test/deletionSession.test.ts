// Hesap silme denemesinin (6.7) oturumuna bağlılığı (A19 Ö-1, K-6): geç gelen yanıt arada giriş yapan
// kişiye dokunmaz; sonucu belirsiz deneme uygulama kapanınca unutulmaz.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { onlineManager } from '@tanstack/react-query';
import {
  deleteAccountInSession,
  finishAccountDeletion,
  resetAccountDeletionForTests,
  restoreDeletionAttempt,
} from '../src/account/deletion';
import { ApiError, NetworkError } from '../src/api/errors';
import { apiRequest } from '../src/api/client';
import { appQueryClient, queryPersister } from '../src/query/queryClient';
import { SECURE_KEYS } from '../src/session/secureStorage';
import { getSessionState, resetSessionForTests } from '../src/session/session';
import { runSessionTask } from '../src/session/sessionEnd';
import {
  completeSignIn,
  openStoredSession,
  readCacheOwner,
  readQueueOwner,
  signOutLocally,
} from '../src/session/userData';
import { UPLOAD_QUEUE_STORAGE_KEY } from '../src/upload/engine';
import { uploadQueue } from '../src/upload/queue';
import { TOKEN, USER_ID, resetApp, sessionBody } from './appHarness';
import { fileSet, jsonResponse, mockFetch, secureStoreMap } from './helpers';

const OTHER_ID = '9d8c7b6a-5f4e-4d3c-8b2a-1a0b9c8d7e6f';
const OTHER_TOKEN = 'B'.repeat(43);
const UPLOAD_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const UPLOAD_URI = `file:///cache/kombin-uploads/${UPLOAD_ID}.jpg`;

const settle = () => runSessionTask(() => Promise.resolve());
const signIn = (id = USER_ID, token = TOKEN) =>
  completeSignIn(appQueryClient, { ...sessionBody(id), token } as never);
const secure = (key: string) => secureStoreMap().get(key);

function enqueue(): void {
  fileSet().add(UPLOAD_URI);
  uploadQueue.enqueue(
    [{ id: UPLOAD_ID, fileName: 'a.jpg', fileUri: UPLOAD_URI, sourceHash: 'a'.repeat(64) }],
    { duplicateChecked: true },
  );
}

async function expire(): Promise<void> {
  mockFetch(() => jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'x' } }));
  await apiRequest('/badges').catch(() => undefined);
  await settle();
  await settle();
}

/** Uygulama kapanıp açılır (`_layout.tsx` `bootstrap` ile aynı sıra). */
async function relaunch(): Promise<void> {
  await uploadQueue.flushForTests();
  resetAccountDeletionForTests();
  resetSessionForTests();
  appQueryClient.clear();
  queryPersister.setOwner(null);
  const owner = await openStoredSession(appQueryClient);
  await restoreDeletionAttempt();
  await uploadQueue.load(owner);
}

function startDeletion() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const answer = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { result: deleteAccountInSession(appQueryClient, () => answer), resolve, reject };
}

beforeEach(async () => {
  await resetApp();
  onlineManager.setOnline(false);
  mockFetch(() => Promise.reject(new TypeError('Network request failed')));
});

afterEach(async () => {
  await settle();
  appQueryClient.clear();
  await resetApp();
});

describe('Ö-1: geç gelen silme yanıtı', () => {
  function expectOtherUntouched(): void {
    expect(getSessionState()).toEqual({ status: 'signedIn', token: OTHER_TOKEN });
    expect(secure(SECURE_KEYS.sessionToken)).toBe(OTHER_TOKEN);
    expect(secure(SECURE_KEYS.cacheOwner)).toBe(OTHER_ID);
    expect(secure(SECURE_KEYS.sessionEnd)).toBeUndefined();
    expect(queryPersister.getOwner()).toBe(OTHER_ID);
    expect(appQueryClient.getQueryData(['me'])).toMatchObject({ id: OTHER_ID });
  }

  it.each(['204', 'bağlantı koptu'])(
    'arada başka kişi girdiyse (%s) onun oturumu, önbelleği ve kuyruğu kalır',
    async (answer) => {
      await signIn();
      const deletion = startDeletion();
      await expire();
      await signIn(OTHER_ID, OTHER_TOKEN);
      enqueue();
      if (answer === '204') deletion.resolve();
      else deletion.reject(new NetworkError());
      await deletion.result;
      await settle();
      expectOtherUntouched();
      expect(uploadQueue.getSnapshot().entries).toHaveLength(1);
      expect(fileSet().has(UPLOAD_URI)).toBe(true);
    },
  );

  it('yanıt başka kişinin girişi sürerken gelirse giriş tamamlanır, silinmez', async () => {
    await signIn();
    const deletion = startDeletion();
    await expire();
    const other = signIn(OTHER_ID, OTHER_TOKEN);
    deletion.resolve();
    await Promise.all([deletion.result, other]);
    await settle();
    expectOtherUntouched();
  });

  it.each(['oturumlu (6.7)', 'oturumsuz (5.8)'])(
    'A19 K-B: %s silmenin geç yanıtı, oturumu da düşmüş başka kişinin kuyruğunu silmez',
    async (mode) => {
      await signIn();
      const deletion = startDeletion();
      await expire();
      // 5.8: istek, önceki kişinin kuyruğu beklerken giriş ekranından gider.
      const ownerAtStart = readQueueOwner();
      await signIn(OTHER_ID, OTHER_TOKEN);
      enqueue();
      await expire();
      expect(getSessionState().status).toBe('expired');
      if (mode.startsWith('oturumlu')) deletion.resolve();
      else await finishAccountDeletion(appQueryClient, null, ownerAtStart);
      if (mode.startsWith('oturumlu')) await deletion.result;
      await settle();
      expect(uploadQueue.getSnapshot().entries).toHaveLength(1);
      expect(fileSet().has(UPLOAD_URI)).toBe(true);
      expect(secure(SECURE_KEYS.cacheOwner)).toBe(OTHER_ID);
    },
  );

  it('oturumsuz silmenin (5.8) geç yanıtı da yeni oturuma dokunmaz', async () => {
    await signIn(OTHER_ID, OTHER_TOKEN);
    await finishAccountDeletion(appQueryClient, null);
    expectOtherUntouched();
  });

  it('kimse girmediyse bütün yerel veri silinir', async () => {
    await signIn();
    enqueue();
    const deletion = startDeletion();
    await expire();
    expect(uploadQueue.getSnapshot().entries).toHaveLength(1);
    deletion.resolve();
    expect(await deletion.result).toEqual({ kind: 'deleted' });
    expect(uploadQueue.getSnapshot().entries).toHaveLength(0);
    expect(secureStoreMap().size).toBe(0);
  });
});

describe('K-6: sonucu belirsiz deneme uygulama kapanınca unutulmaz', () => {
  /** Deneme yanıtsız kaldı, uygulama kapanıp açıldı. */
  async function uncertainThenRelaunch(): Promise<void> {
    await signIn();
    enqueue();
    const deletion = startDeletion();
    deletion.reject(new NetworkError());
    await deletion.result;
    await relaunch();
    expect(getSessionState().status).toBe('signedIn');
    expect(uploadQueue.getSnapshot().entries).toHaveLength(1);
  }

  async function expectQueue(kept: boolean): Promise<void> {
    await uploadQueue.flushForTests();
    expect(uploadQueue.getSnapshot().entries).toHaveLength(kept ? 1 : 0);
    expect(fileSet().has(UPLOAD_URI)).toBe(kept);
    expect((await AsyncStorage.getItem(UPLOAD_QUEUE_STORAGE_KEY)) !== null).toBe(kept);
  }

  it('sonraki 401 "silindi" sayılır, kuyruklar dahil hepsi silinir', async () => {
    await uncertainThenRelaunch();
    await expire();
    await expectQueue(false);
    expect(secureStoreMap().size).toBe(0);
  });

  it('istek sürerken kapanan uygulama da hatırlar', async () => {
    await signIn();
    enqueue();
    startDeletion();
    await settle();
    await relaunch();
    await expire();
    await expectQueue(false);
  });

  it.each(['silinmişti', 'duruyordu'])(
    'A19 K-A: istek yoldayken 401 gelip uygulama kapandıysa (jeton %s) açılışta hepsi silinir',
    async (token) => {
      await signIn();
      enqueue();
      startDeletion();
      await settle();
      await expire();
      if (token === 'duruyordu') secureStoreMap().set(SECURE_KEYS.sessionToken, TOKEN);
      expect(secure(SECURE_KEYS.deletionAttempt)).toBe(TOKEN);
      await relaunch();
      await expectQueue(false);
      expect(secureStoreMap().size).toBe(0);
    },
  );

  it('A19 K-A: başka oturumdan kalmış deneme kuyrukları sildirmez', async () => {
    await signIn();
    enqueue();
    await expire();
    secureStoreMap().set(SECURE_KEYS.sessionToken, TOKEN);
    secureStoreMap().set(SECURE_KEYS.deletionAttempt, OTHER_TOKEN);
    await relaunch();
    await expectQueue(true);
    expect(secure(SECURE_KEYS.deletionAttempt)).toBeUndefined();
  });

  it('yeniden açılınca GET /me başarılıysa hesap duruyordur: sonraki 401 olağan oturum sonudur', async () => {
    await uncertainThenRelaunch();
    onlineManager.setOnline(true);
    await appQueryClient.fetchQuery({ queryKey: ['me'], queryFn: () => ({ id: USER_ID }) });
    onlineManager.setOnline(false);
    await settle();
    expect(secure(SECURE_KEYS.deletionAttempt)).toBeUndefined();
    await expire();
    await expectQueue(true);
    expect(await readCacheOwner()).toBe(USER_ID);
  });

  it('kesin hata (yanlış şifre) denemeyi unutturur', async () => {
    await signIn();
    enqueue();
    const deletion = startDeletion();
    deletion.reject(new ApiError({ status: 400, code: 'WRONG_PASSWORD', message: 'x' }));
    await deletion.result;
    await settle();
    expect(secure(SECURE_KEYS.deletionAttempt)).toBeUndefined();
    await relaunch();
    await expire();
    await expectQueue(true);
  });

  it('başka jetonla açılan oturumu etkilemez; çıkış ve yeni giriş kaydı siler', async () => {
    await signIn();
    enqueue();
    secureStoreMap().set(SECURE_KEYS.deletionAttempt, OTHER_TOKEN);
    await relaunch();
    expect(secure(SECURE_KEYS.deletionAttempt)).toBeUndefined();
    await expire();
    await expectQueue(true);

    secureStoreMap().set(SECURE_KEYS.deletionAttempt, TOKEN);
    await signIn(USER_ID, OTHER_TOKEN);
    expect(secure(SECURE_KEYS.deletionAttempt)).toBeUndefined();
    secureStoreMap().set(SECURE_KEYS.deletionAttempt, OTHER_TOKEN);
    await signOutLocally(appQueryClient);
    expect(secureStoreMap().size).toBe(0);
  });
});

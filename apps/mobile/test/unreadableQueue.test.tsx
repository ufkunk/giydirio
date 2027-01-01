// A24 madde 1: okunamayan yükleme / paylaşım kuyruğunun uyarısı (KOMBIN-HESAP-02 "Kuyruk
// okunamadıysa", rev. 16.43, test (a)-(g)). Y-07 ve silme formu S-02'den açılır: her istek `426`
// aldığı için kuyruklar ağa çıkmaz. Metinler gereksinimden harfi harfinedir (texts.ts'e bağlanmaz).
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { act, fireEvent, screen, waitFor, within } from 'expo-router/testing-library';
import { appQueryClient } from '../src/query/queryClient';
import { SECURE_KEYS } from '../src/session/secureStorage';
import { getSessionState } from '../src/session/session';
import { runSessionTask } from '../src/session/sessionEnd';
import { SHARE_QUEUE_STORAGE_KEY } from '../src/share/engine';
import { shareQueue } from '../src/share/queue';
import type { ShareJob } from '../src/share/types';
import { UPLOAD_QUEUE_STORAGE_KEY } from '../src/upload/engine';
import { uploadQueue } from '../src/upload/queue';
import { EMPTY_QUEUE, type QueueEntry } from '../src/upload/types';
import { META, USER_ID, renderApp, resetApp, seedSession } from './appHarness';
import { fileSet, jsonResponse, mockFetch, secureStoreMap } from './helpers';

const HOUR = 60 * 60 * 1000;
const PASSWORD = 'uzun-bir-sifre-1';
const TEXT_1 = 'Yüklenmeyi bekleyen fotoğrafların olabilir. Çıkış yaparsan yüklenmeden silinir.';
const TEXT_2 =
  'Gönderilmeyi bekleyen paylaşımın olabilir. Çıkış yaparsan paylaşım sonradan yapılamaz.';
const TEXT_3 =
  'Yüklenmeyi bekleyen fotoğrafların ve gönderilmeyi bekleyen paylaşımın olabilir. Çıkış yaparsan yüklenmeden silinir; paylaşım sonradan yapılamaz.';
const TWO_PHOTOS = 'Yüklenmeyi bekleyen 2 fotoğrafın var. Çıkış yaparsan yüklenmeden silinir.';
const ONE_SHARE =
  'Gönderilmeyi bekleyen 1 paylaşımın var. Çıkış yaparsan paylaşım sonradan yapılamaz.';
const SIGNED_OUT =
  'Bu telefonda gönderilmeyi bekleyen fotoğraf veya paylaşım var. Hesabını silersen, başka bir hesaba ait olsalar da hepsi gönderilmeden silinir.';
const NO_WARNING =
  'Bu telefondaki kayıtlı veriler ve görseller silinir. Yeniden giriş yaptığında verilerin sunucudan gelir.';

const uploadId = (n: number) => `aaaaaaaa-0000-4000-8000-00000000000${n}`;
const uploadUri = (n: number) => `file:///cache/kombin-uploads/${uploadId(n)}.jpg`;
const SHARE_ID = 'eeeeeeee-0000-4000-8000-000000000001';
const SHARE_URI = `file:///cache/kombin-shares/${SHARE_ID}.jpg`;

/** Depo okumaları: burada adı geçen anahtar gerçek depo yerine bu yanıtı verir. */
const reads = new Map<string, () => Promise<string | null>>();
const readRecord = jest.mocked(AsyncStorage.getItem).getMockImplementation()!;
const readSecure = jest.mocked(SecureStore.getItemAsync).getMockImplementation()!;

const fail = (key: string) => reads.set(key, () => Promise.reject(new Error('okunamadı')));

function hold(key: string) {
  let resolve!: (value: string | null) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<string | null>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  reads.set(key, () => promise);
  return { resolve, reject };
}

const settle = () => runSessionTask(() => Promise.resolve());

/** Süren okumalar ve oturum işleri bitsin. */
async function flush(run: () => void = () => undefined) {
  await act(async () => {
    run();
    await settle();
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
}

function uploadRecord(count: number): string {
  const entries = Array.from({ length: count }, (_, i): QueueEntry => ({
    id: uploadId(i + 1),
    batchId: uploadId(1),
    fileName: `${i + 1}.jpg`,
    fileUri: uploadUri(i + 1),
    sourceHash: String(i + 1).repeat(64),
    state: 'queued',
    serverItemId: null,
    failure: null,
    waitReason: null,
    duplicateChecked: true,
    createdAt: Date.now(),
  }));
  for (const entry of entries) fileSet().add(entry.fileUri!);
  return JSON.stringify({ version: 1, owner: USER_ID, data: { ...EMPTY_QUEUE, entries } });
}

function shareRecord(): string {
  const job: ShareJob = {
    id: SHARE_ID,
    wearLogId: 'dddddddd-0000-4000-8000-000000000001',
    wearLogCreatedAt: new Date(Date.now() - HOUR).toISOString(),
    conditions: {} as never,
    activity: 'WORK_SCHOOL',
    caption: '',
    itemIds: [],
    fileUri: SHARE_URI,
    state: 'queued',
    shareId: null,
    acceptedAt: null,
    createdAt: Date.now(),
  };
  fileSet().add(SHARE_URI);
  return JSON.stringify({
    version: 1,
    owner: USER_ID,
    data: { jobs: [job], removedNotice: false },
  });
}

const seedUploads = (count: number) =>
  AsyncStorage.setItem(UPLOAD_QUEUE_STORAGE_KEY, uploadRecord(count));
const seedShare = () => AsyncStorage.setItem(SHARE_QUEUE_STORAGE_KEY, shareRecord());

/** S-02: sürüm eski; `/meta` dışındaki her istek `426` alır. */
async function launchOutdated() {
  mockFetch((request) =>
    request.url.endsWith('/meta')
      ? jsonResponse(200, { ...META, minAppVersion: '99.0.0' })
      : jsonResponse(426, {
          error: { code: 'APP_UPDATE_REQUIRED', message: 'Uygulamayı güncelle.' },
        }),
  );
  await renderApp();
  await waitFor(() => expect(screen.getByTestId('update-required')).toBeTruthy());
  await flush();
}

async function launchSignedIn() {
  seedSession();
  await launchOutdated();
  expect(getSessionState().status).toBe('signedIn');
}

async function openSignOut() {
  await fireEvent.press(screen.getByTestId('update-sign-out'));
  await waitFor(() => expect(screen.getByTestId('sign-out-dialog')).toBeTruthy());
}

async function openDeletion() {
  await fireEvent.press(screen.getByTestId('update-delete-account'));
  await waitFor(() => expect(screen.getByTestId('delete-account-modal')).toBeTruthy());
}

/** Uyarı metninin tamamı; `null`: uyarı yok. */
function expectSignOutWarning(text: string | null) {
  const dialog = within(screen.getByTestId('sign-out-dialog'));
  expect(dialog.getByText(text ?? NO_WARNING)).toBeTruthy();
  if (text === null) expect(dialog.queryByText(/Çıkış yaparsan/)).toBeNull();
}

function expectDeletionWarning(text: string | null) {
  const box = screen.queryByTestId('delete-pending-warning');
  if (text === null) expect(box).toBeNull();
  else expect(box).toHaveTextContent(text, { exact: true });
}

const SCREENS = [
  { name: 'Y-07', open: openSignOut, expectWarning: expectSignOutWarning },
  { name: 'Y-08', open: openDeletion, expectWarning: expectDeletionWarning },
];

async function expectOnBoth(text: string | null) {
  await openSignOut();
  expectSignOutWarning(text);
  await fireEvent.press(screen.getByRole('button', { name: 'Vazgeç' }));
  await waitFor(() => expect(screen.queryByTestId('sign-out-dialog')).toBeNull());
  await openDeletion();
  expectDeletionWarning(text);
}

beforeEach(async () => {
  reads.clear();
  await resetApp();
  uploadQueue.resetForTests();
  shareQueue.resetForTests();
  jest
    .mocked(AsyncStorage.getItem)
    .mockImplementation((key, callback) => reads.get(key)?.() ?? readRecord(key, callback));
  jest
    .mocked(SecureStore.getItemAsync)
    .mockImplementation((key, options) => reads.get(key)?.() ?? readSecure(key, options));
});

afterEach(async () => {
  await settle();
  reads.clear();
  jest.mocked(AsyncStorage.getItem).mockImplementation(readRecord);
  jest.mocked(SecureStore.getItemAsync).mockImplementation(readSecure);
  appQueryClient.clear();
});

describe('oturum açıkken Y-07 ve Y-08', () => {
  it.each([
    ['yükleme', UPLOAD_QUEUE_STORAGE_KEY, TEXT_1],
    ['paylaşım', SHARE_QUEUE_STORAGE_KEY, TEXT_2],
  ])('(a) yalnız %s kaydı okunamaz, öteki kuyruk boş', async (_name, key, text) => {
    fail(key);
    await launchSignedIn();
    await expectOnBoth(text);
  });

  it.each([
    ['iki kayıt', [UPLOAD_QUEUE_STORAGE_KEY, SHARE_QUEUE_STORAGE_KEY]],
    ['sahip etiketi', [SECURE_KEYS.cacheOwner]],
  ])('(b) %s okunamaz: tek cümle, rakam yok', async (_name, keys) => {
    await seedUploads(2);
    await seedShare();
    keys.forEach(fail);
    await launchSignedIn();
    expect(TEXT_3).not.toMatch(/\d/);
    await expectOnBoth(TEXT_3);
  });

  it('(c) 2 fotoğraf sırada, paylaşım kaydı okunamaz: önce adetli cümle, sonra (2)', async () => {
    await seedUploads(2);
    fail(SHARE_QUEUE_STORAGE_KEY);
    await launchSignedIn();
    await expectOnBoth(`${TWO_PHOTOS} ${TEXT_2}`);
  });

  it('(c) 1 paylaşım sırada, yükleme kaydı okunamaz: önce adetli cümle, sonra (1)', async () => {
    await seedShare();
    fail(UPLOAD_QUEUE_STORAGE_KEY);
    await launchSignedIn();
    await expectOnBoth(`${ONE_SHARE} ${TEXT_1}`);
  });

  const QUEUES = [
    {
      queue: 'yükleme',
      engine: uploadQueue,
      key: UPLOAD_QUEUE_STORAGE_KEY,
      record: () => uploadRecord(2),
      unknown: TEXT_1,
      counted: TWO_PHOTOS,
    },
    {
      queue: 'paylaşım',
      engine: shareQueue,
      key: SHARE_QUEUE_STORAGE_KEY,
      record: shareRecord,
      unknown: TEXT_2,
      counted: ONE_SHARE,
    },
  ];
  const LIVE_CASES = SCREENS.flatMap((view) =>
    QUEUES.flatMap((queue) => [
      { ...view, ...queue, result: 'dolu' },
      { ...view, ...queue, result: 'boş' },
    ]),
  );

  it.each(LIVE_CASES)(
    '(d) $name açıkken $queue: ilk okumada uyarı yok, hatada adetsiz, yeniden okurken durur, sonuç $result',
    async ({ engine, key, record, unknown, counted, result, open, expectWarning }) => {
      await launchSignedIn();
      // Açılış okumayı bekler; ekran açıkken süren ilk okuma için kuyruk baştan başlatılır.
      const first = hold(key);
      engine.resetForTests();
      await flush(() => engine.resume());
      expect(engine.getReadState()).toBe('reading');
      await open();
      expectWarning(null);

      await flush(() => first.reject(new Error('okunamadı')));
      expectWarning(unknown);

      const second = hold(key);
      await flush(() => engine.resume());
      expectWarning(unknown);

      await flush(() => second.resolve(result === 'dolu' ? record() : null));
      expect(engine.getReadState()).toBe('ready');
      expectWarning(result === 'dolu' ? counted : null);
    },
  );

  it('(e) okunamayan yükleme kuyruğuna fotoğraf eklenir: yine (1), adet yok', async () => {
    fail(UPLOAD_QUEUE_STORAGE_KEY);
    await launchSignedIn();
    fileSet().add(uploadUri(1));
    await flush(() =>
      uploadQueue.enqueue(
        [
          {
            id: uploadId(1),
            fileName: '1.jpg',
            fileUri: uploadUri(1),
            sourceHash: '1'.repeat(64),
          },
        ],
        { duplicateChecked: true },
      ),
    );
    expect(uploadQueue.getSnapshot().entries).toHaveLength(1);
    expect(uploadQueue.getReadState()).toBe('unreadable');
    await expectOnBoth(TEXT_1);
  });

  describe.each([
    ['iki kayıt', [UPLOAD_QUEUE_STORAGE_KEY, SHARE_QUEUE_STORAGE_KEY]],
    ['sahip etiketi', [SECURE_KEYS.cacheOwner]],
  ])('(f) %s okunamazken', (_name, keys) => {
    async function launchUnreadable() {
      await seedUploads(2);
      await seedShare();
      keys.forEach(fail);
      await launchSignedIn();
      expect(await readRecord(UPLOAD_QUEUE_STORAGE_KEY)).not.toBeNull();
      expect(await readRecord(SHARE_QUEUE_STORAGE_KEY)).not.toBeNull();
      mockFetch((request) =>
        request.url.endsWith('/meta')
          ? jsonResponse(200, META)
          : new Response(null, { status: 204 }),
      );
    }

    async function expectWiped() {
      await waitFor(() => expect(getSessionState().status).toBe('signedOut'));
      await flush();
      expect(await readRecord(UPLOAD_QUEUE_STORAGE_KEY)).toBeNull();
      expect(await readRecord(SHARE_QUEUE_STORAGE_KEY)).toBeNull();
      for (const uri of [uploadUri(1), uploadUri(2), SHARE_URI]) {
        expect(fileSet().has(uri)).toBe(false);
      }
      expect(secureStoreMap().has(SECURE_KEYS.sessionToken)).toBe(false);
      expect(secureStoreMap().has(SECURE_KEYS.cacheOwner)).toBe(false);
    }

    it('çıkış tamamlanır; kayıtlar ve dosyalar silinir', async () => {
      await launchUnreadable();
      await openSignOut();
      expectSignOutWarning(TEXT_3);
      await fireEvent.press(screen.getByTestId('sign-out-dialog-confirm'));
      await expectWiped();
    });

    it('hesap silme tamamlanır; kayıtlar ve dosyalar silinir', async () => {
      await launchUnreadable();
      await openDeletion();
      expectDeletionWarning(TEXT_3);
      const modal = within(screen.getByTestId('delete-account-modal'));
      await fireEvent.changeText(modal.getByLabelText('Şifre'), PASSWORD);
      await fireEvent.press(screen.getByTestId('delete-confirm'));
      await fireEvent.press(screen.getByTestId('delete-submit'));
      await expectWiped();
    });
  });
});

describe('(g) oturumsuz silme formu', () => {
  function seedExpired() {
    const now = Date.now();
    secureStoreMap().set(SECURE_KEYS.cacheOwner, USER_ID);
    secureStoreMap().set(
      SECURE_KEYS.sessionEnd,
      JSON.stringify({ kind: 'expired', at: now - HOUR, seenAt: now }),
    );
  }

  async function launchFromUpdate() {
    seedExpired();
    await launchOutdated();
    return openDeletion;
  }

  async function launchFromSuspended() {
    seedExpired();
    mockFetch((request) =>
      request.url.endsWith('/meta')
        ? jsonResponse(200, META)
        : jsonResponse(403, {
            error: { code: 'ACCOUNT_SUSPENDED', message: 'Askıda.', details: {} },
          }),
    );
    await renderApp();
    await waitFor(() => expect(screen.getByRole('header', { name: 'Giriş yap' })).toBeTruthy());
    await flush();
    await fireEvent.changeText(screen.getByLabelText('E-posta veya kullanıcı adı'), 'baska_kisi');
    await fireEvent.changeText(screen.getByLabelText('Şifre'), PASSWORD);
    await fireEvent.press(screen.getByRole('button', { name: 'Giriş yap' }));
    await waitFor(() => expect(screen.getByTestId('screen-suspended')).toBeTruthy());
    return async () => {
      await fireEvent.press(screen.getByRole('button', { name: 'Hesabımı sil' }));
      await waitFor(() => expect(screen.getByTestId('delete-account-modal')).toBeTruthy());
    };
  }

  describe.each([
    ['S-06', launchFromSuspended],
    ['S-02', launchFromUpdate],
  ])('%s', (_screen, launch) => {
    it.each([
      ['yükleme kaydı', [UPLOAD_QUEUE_STORAGE_KEY]],
      ['paylaşım kaydı', [SHARE_QUEUE_STORAGE_KEY]],
      ['iki kayıt', [UPLOAD_QUEUE_STORAGE_KEY, SHARE_QUEUE_STORAGE_KEY]],
      ['sahip etiketi', [SECURE_KEYS.cacheOwner]],
    ])('%s okunamaz: karar 78 metni birebir', async (_name, keys) => {
      keys.forEach(fail);
      const open = await launch();
      await open();
      expect(getSessionState().status).toBe('signedOut');
      expectDeletionWarning(SIGNED_OUT);
      expect(screen.queryByText(/olabilir\./)).toBeNull();
    });

    it('ilk okuma sürerken uyarı yok; okunamayınca karar 78 metni çıkar', async () => {
      const open = await launch();
      const first = hold(UPLOAD_QUEUE_STORAGE_KEY);
      uploadQueue.resetForTests();
      await flush(() => void uploadQueue.load(USER_ID));
      await open();
      expectDeletionWarning(null);
      await flush(() => first.reject(new Error('okunamadı')));
      expectDeletionWarning(SIGNED_OUT);
    });
  });
});

// A21: H-01 silinme uyarısı (h1-uyari, S-304; KOMBIN-HESAP-02, karar 76) ve S-06 "Çıkış"ın başka
// hesabın bekleyen kuyruğuna dokunmaması. Gerçek kök yerleşim + expo-router + sahte fetch.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { onlineManager } from '@tanstack/react-query';
import { router } from 'expo-router';
import { act, fireEvent, screen, waitFor, within } from 'expo-router/testing-library';
import { AccessibilityInfo } from 'react-native';
import { useAccountActions, type AccountActions } from '../src/account/accountActions';
import { deleteAccountInSession } from '../src/account/deletion';
import { UNSENT_REFRESH_MS, daysLeft, noticeFor } from '../src/account/unsentNotice';
import { apiRequest } from '../src/api/client';
import { resetAuthMemoryForTests, setLoginNotice } from '../src/auth/authMemory';
import { resetLaunchForTests } from '../src/navigation/launch';
import { appQueryClient } from '../src/query/queryClient';
import { SECURE_KEYS } from '../src/session/secureStorage';
import { getSessionState, markSignedOut, resetSessionForTests } from '../src/session/session';
import { runSessionTask } from '../src/session/sessionEnd';
import { SHARE_QUEUE_STORAGE_KEY } from '../src/share/engine';
import { shareQueue } from '../src/share/queue';
import type { ShareJob } from '../src/share/types';
import { UPLOAD_QUEUE_STORAGE_KEY } from '../src/upload/engine';
import { uploadQueue } from '../src/upload/queue';
import { EMPTY_QUEUE, type QueueEntry } from '../src/upload/types';
import { META, USER_ID, renderApp, resetApp, seedSession, sessionBody } from './appHarness';
import { fileSet, jsonResponse, mockFetch, secureStoreMap } from './helpers';

jest.mock('../src/account/accountActions', () => {
  const actual = jest.requireActual<{ useAccountActions: () => AccountActions }>(
    '../src/account/accountActions',
  );
  return { ...actual, useAccountActions: jest.fn(actual.useAccountActions) };
});

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const UPLOAD_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const SHARE_ID = 'eeeeeeee-0000-4000-8000-000000000001';
const UPLOAD_URI = `file:///cache/kombin-uploads/${UPLOAD_ID}.jpg`;
const SHARE_URI = `file:///cache/kombin-shares/${SHARE_ID}.jpg`;

const S04 = 'Oturumun sona erdi, yeniden giriş yap.';
const TEXT_A = (n: number) =>
  `Gönderilmemiş fotoğrafların var. ${n} gün içinde aynı hesapla giriş yapmazsan silinir.`;
const TEXT_B =
  'Gönderilmemiş fotoğrafların 24 saat içinde silinecek. Şimdi aynı hesapla giriş yap.';
const TEXT_C = 'Gönderilmemiş paylaşımın 24 saat içinde silinecek. Şimdi aynı hesapla giriş yap.';
const TEXT_D = (n: number) =>
  `Gönderilmemiş paylaşımın 24 saat, fotoğrafların ${n} gün içinde silinecek. Aynı hesapla giriş yap.`;

let announce: jest.SpyInstance;

const settle = () => runSessionTask(() => Promise.resolve());

function setEnd(ago: number): void {
  const now = Date.now();
  secureStoreMap().set(
    SECURE_KEYS.sessionEnd,
    JSON.stringify({ kind: 'expired', at: now - ago, seenAt: now }),
  );
}

async function seedUpload(changes: Partial<QueueEntry> = {}, file = true): Promise<void> {
  const entry: QueueEntry = {
    id: UPLOAD_ID,
    batchId: UPLOAD_ID,
    fileName: 'gizli-ad.jpg',
    fileUri: UPLOAD_URI,
    sourceHash: 'a'.repeat(64),
    state: 'queued',
    serverItemId: null,
    failure: null,
    waitReason: null,
    duplicateChecked: true,
    createdAt: Date.now(),
    ...changes,
  };
  if (file) fileSet().add(UPLOAD_URI);
  await AsyncStorage.setItem(
    UPLOAD_QUEUE_STORAGE_KEY,
    JSON.stringify({ version: 1, owner: USER_ID, data: { ...EMPTY_QUEUE, entries: [entry] } }),
  );
}

async function seedShare(changes: Partial<ShareJob> = {}, wornAgo = HOUR): Promise<void> {
  const job: ShareJob = {
    id: SHARE_ID,
    wearLogId: 'dddddddd-0000-4000-8000-000000000001',
    wearLogCreatedAt: new Date(Date.now() - wornAgo).toISOString(),
    conditions: {} as never,
    activity: 'WORK_SCHOOL',
    caption: 'gizli açıklama',
    itemIds: [],
    fileUri: SHARE_URI,
    state: 'queued',
    shareId: null,
    acceptedAt: null,
    createdAt: Date.now(),
    ...changes,
  };
  fileSet().add(SHARE_URI);
  await AsyncStorage.setItem(
    SHARE_QUEUE_STORAGE_KEY,
    JSON.stringify({ version: 1, owner: USER_ID, data: { jobs: [job], removedNotice: false } }),
  );
}

/** Yeni açılan uygulamada kuyruk kayıtları henüz okunmamıştır (`resetApp` okunmuş bırakır). */
async function coldStart(): Promise<void> {
  await uploadQueue.load(undefined);
  await shareQueue.load(undefined);
}

/** Oturum `ago` önce düştü, uygulama şimdi açılıyor. */
async function launchExpired(ago: number) {
  await coldStart();
  secureStoreMap().set(SECURE_KEYS.cacheOwner, USER_ID);
  setEnd(ago);
  const server = mockFetch((request) =>
    request.url.endsWith('/meta')
      ? jsonResponse(200, META)
      : jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'Bulunamadı.' } }),
  );
  await renderApp();
  await waitForLogin();
  return server;
}

async function waitForLogin() {
  await waitFor(() => expect(screen.getByRole('header', { name: 'Giriş yap' })).toBeTruthy());
  await act(async () => {
    await settle();
  });
}

const box = () => screen.queryByTestId('notice-unsent');

beforeEach(async () => {
  await resetApp();
  announce = jest
    .spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions')
    .mockImplementation(() => undefined);
});

afterEach(async () => {
  await settle();
  appQueryClient.clear();
  jest.restoreAllMocks();
});

describe('kalan süre', () => {
  it.each([
    [0, 7],
    [59 * 60_000, 7],
    [HOUR, 6],
    [2 * HOUR, 6],
    [DAY + 4 * HOUR, 5],
    [6 * DAY, 1],
    [6 * DAY + HOUR, 0],
  ])('düşmeden %i ms sonra %i gün', (elapsed, days) => {
    expect(daysLeft(1_000, 1_000 + elapsed)).toBe(days);
  });

  it('süre dolunca, saat geri alınınca, kayıt yokken ya da `wipe` iken uyarı yok', () => {
    const pending = { photos: true, shares: true };
    const end = { kind: 'expired', at: 10 * DAY, seenAt: 11 * DAY } as const;
    expect(noticeFor(end, pending, 11 * DAY)).toEqual({ kind: 'both', days: 6 });
    expect(noticeFor(end, pending, 17 * DAY)).toBeNull();
    expect(noticeFor(end, pending, 11 * DAY - HOUR)).toBeNull();
    expect(noticeFor(null, pending, 11 * DAY)).toBeNull();
    expect(noticeFor({ kind: 'wipe' }, pending, 11 * DAY)).toBeNull();
  });
});

describe('uygulama yeniden açıldı', () => {
  it('(a) yalnız fotoğraf: gün sayısı; S-04 cümlesi, ad, adet ve dosya adı yok; uyarı için istek gitmez', async () => {
    await seedUpload();
    const { requests } = await launchExpired(DAY + 4 * HOUR);
    expect(box()).toHaveTextContent(TEXT_A(5), { exact: true });
    expect(screen.queryByText(S04)).toBeNull();
    expect(screen.queryByText(/gizli|Ayse_K|ayse@/)).toBeNull();
    expect(screen.getByLabelText('E-posta veya kullanıcı adı')).toHaveDisplayValue('');
    expect(requests.every((request) => request.url.endsWith('/meta'))).toBe(true);
  });

  it('(b) son gün', async () => {
    await seedUpload({ state: 'failed', failure: 'retry' });
    await launchExpired(6 * DAY + HOUR);
    expect(box()).toHaveTextContent(TEXT_B, { exact: true });
  });

  it('(c) yalnız paylaşım', async () => {
    await seedShare();
    await launchExpired(HOUR / 2);
    expect(box()).toHaveTextContent(TEXT_C, { exact: true });
  });

  it('(c) durumu yeniden sorulacak (`recheck`) başarısız paylaşım da sayılır', async () => {
    await seedShare({ state: 'failed', shareId: 'ffffffff-0000-4000-8000-000000000001' });
    await launchExpired(HOUR / 2);
    expect(shareQueue.getSnapshot().jobs).toMatchObject([{ state: 'processing', recheck: true }]);
    expect(box()).toHaveTextContent(TEXT_C, { exact: true });
  });

  it('(d) ikisi birden', async () => {
    await seedUpload();
    await seedShare();
    await launchExpired(2 * HOUR);
    expect(box()).toHaveTextContent(TEXT_D(6), { exact: true });
  });

  it('24 saati dolmuş paylaşım metne girmez', async () => {
    await seedUpload();
    await seedShare({}, DAY + HOUR);
    await launchExpired(2 * HOUR);
    expect(box()).toHaveTextContent(TEXT_A(6), { exact: true });
  });

  it.each<[string, () => Promise<void>]>([
    ['kuyruk boş', () => Promise.resolve()],
    ['sunucunun işlediği fotoğraf', () => seedUpload({ state: 'sent', serverItemId: 'x' })],
    ['yerel kopyası olmayan satır', () => seedUpload({}, false)],
    [
      'sunucunun işlediği paylaşım',
      () => seedShare({ state: 'processing', shareId: 'x', acceptedAt: 1 }),
    ],
  ])('%s: uyarı yok', async (_name, seed) => {
    await seed();
    await launchExpired(2 * HOUR);
    expect(box()).toBeNull();
    expect(announce).not.toHaveBeenCalled();
  });

  it('düşme kaydı okunamıyorsa uyarı yok', async () => {
    await seedUpload();
    const store = jest.requireMock<{ getItemAsync: jest.Mock }>('expo-secure-store');
    const read = store.getItemAsync.getMockImplementation() as (key: string) => Promise<unknown>;
    store.getItemAsync.mockImplementation((key: string) =>
      key === SECURE_KEYS.sessionEnd ? Promise.reject(new Error('keychain')) : read(key),
    );
    try {
      await launchExpired(2 * HOUR);
      expect(uploadQueue.getSnapshot().entries).toHaveLength(1);
      expect(box()).toBeNull();
    } finally {
      store.getItemAsync.mockImplementation(read);
    }
  });

  describe('A25: kuyruk kaydı okunamıyor', () => {
    /** `keys` okunamazken açılır; dönen işlev kayıtları yeniden okunur yapar. */
    async function launchUnreadable(...keys: string[]) {
      await seedUpload();
      await seedShare();
      const getItem = jest.mocked(AsyncStorage.getItem);
      const read = getItem.getMockImplementation()!;
      getItem.mockImplementation((key, callback) =>
        keys.includes(key) ? Promise.reject(new Error('disk')) : read(key, callback),
      );
      try {
        await launchExpired(2 * HOUR);
      } finally {
        getItem.mockImplementation(read);
      }
    }

    it('ikisi de okunamıyorsa uyarı yok', async () => {
      await launchUnreadable(UPLOAD_QUEUE_STORAGE_KEY, SHARE_QUEUE_STORAGE_KEY);
      expect(uploadQueue.getReadState()).toBe('unreadable');
      expect(shareQueue.getReadState()).toBe('unreadable');
      expect(box()).toBeNull();
    });

    it.each([
      ['yükleme', UPLOAD_QUEUE_STORAGE_KEY, TEXT_C],
      ['paylaşım', SHARE_QUEUE_STORAGE_KEY, TEXT_A(6)],
    ])('yalnız %s okunamıyorsa okunan kuyruğun metni yazar', async (_name, key, text) => {
      await launchUnreadable(key);
      expect(box()).toHaveTextContent(text, { exact: true });
    });
  });

  describe('A25: kuyruk kaydının içeriği bozuk', () => {
    const notJson = (raw: string) => raw.slice(0, -1);
    /** Kayıttaki geçerli satırın yanına `null` satır ekler. */
    const nullRow = (raw: string) => raw.replace(/"(entries|jobs)":\[/, '$&null,');
    const upload = {
      key: UPLOAD_QUEUE_STORAGE_KEY,
      uri: UPLOAD_URI,
      seed: () => seedUpload(),
      count: () => uploadQueue.getSnapshot().entries.length,
      state: () => uploadQueue.getReadState(),
      text: TEXT_A(6),
    };
    const share = {
      key: SHARE_QUEUE_STORAGE_KEY,
      uri: SHARE_URI,
      seed: () => seedShare(),
      count: () => shareQueue.getSnapshot().jobs.length,
      state: () => shareQueue.getReadState(),
      text: TEXT_C,
    };

    describe.each([
      ['yükleme', upload, share],
      ['paylaşım', share, upload],
    ])('%s', (_queue, broken, other) => {
      async function seedBroken(corrupt: (raw: string) => string) {
        await broken.seed();
        const raw = (await AsyncStorage.getItem(broken.key))!;
        const changed = corrupt(raw);
        expect(changed).not.toBe(raw);
        await AsyncStorage.setItem(broken.key, changed);
      }

      it.each([
        ['geçersiz JSON', notJson],
        ['null satır', nullRow],
      ])('%s: kuyruk boş sayılır, uyarı yalnız öteki kuyruğu yazar', async (_name, corrupt) => {
        await seedBroken(corrupt);
        await other.seed();
        await launchExpired(2 * HOUR);
        expect(broken.state()).toBe('ready');
        expect(broken.count()).toBe(0);
        expect(await AsyncStorage.getItem(broken.key)).toBeNull();
        expect(fileSet().has(broken.uri)).toBe(false);
        expect(other.count()).toBe(1);
        expect(await AsyncStorage.getItem(other.key)).not.toBeNull();
        expect(fileSet().has(other.uri)).toBe(true);
        expect(box()).toHaveTextContent(other.text, { exact: true });
      });

      it.each([
        ['geçersiz JSON', notJson],
        ['null satır', nullRow],
      ])('%s, öteki kuyruk boş: uyarı yok', async (_name, corrupt) => {
        await seedBroken(corrupt);
        await launchExpired(2 * HOUR);
        expect(broken.count()).toBe(0);
        expect(box()).toBeNull();
        expect(announce).not.toHaveBeenCalled();
      });
    });
  });

  it('"Şifren değişti…" ile birlikte iki kutu, S-04 cümlesi yazılmaz', async () => {
    await seedUpload();
    await launchExpired(HOUR / 2);
    // H-05/H-06'dan giriş ekranına dönüş.
    await fireEvent.press(screen.getByRole('button', { name: 'Şifremi unuttum' }));
    await waitFor(() =>
      expect(screen.getByRole('header', { name: 'Şifremi unuttum' })).toBeTruthy(),
    );
    setLoginNotice({ kind: 'passwordChanged', identifier: 'elif@ornek.com' });
    await act(async () => {
      router.back();
    });
    await waitForLogin();
    expect(box()).toHaveTextContent(TEXT_A(7), { exact: true });
    expect(screen.getByTestId('notice-password-changed')).toBeTruthy();
  });

  it('başka ekrana gidip dönünce kalır, duyuru yinelenmez', async () => {
    await seedUpload();
    await launchExpired(2 * HOUR);
    await fireEvent.press(screen.getByRole('button', { name: 'Kayıt ol' }));
    await waitFor(() => expect(screen.getByRole('header', { name: 'Kayıt ol' })).toBeTruthy());
    await act(async () => {
      router.back();
    });
    await waitForLogin();
    expect(box()).toHaveTextContent(TEXT_A(6), { exact: true });
    expect(announce).toHaveBeenCalledTimes(1);
  });
});

describe('ekran açık kalırken', () => {
  it('süre yenilenir; duyuru yalnız ilk çıkışta ve son gün metnine geçince yapılır', async () => {
    await seedUpload();
    await launchExpired(2 * HOUR);
    expect(announce.mock.calls).toEqual([[TEXT_A(6), { queue: true }]]);
    // `renderRouter` sahte saat kurar: yalnız dakikalık yenileme çalışır, başka olay yoktur.
    const advance = async (ago: number) => {
      setEnd(ago);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(UNSENT_REFRESH_MS);
        await settle();
      });
    };
    await advance(3 * DAY - HOUR);
    expect(box()).toHaveTextContent(TEXT_A(4), { exact: true });
    expect(announce).toHaveBeenCalledTimes(1);
    await advance(6 * DAY + HOUR);
    expect(box()).toHaveTextContent(TEXT_B, { exact: true });
    expect(announce).toHaveBeenLastCalledWith(TEXT_B, { queue: true });
    expect(announce).toHaveBeenCalledTimes(2);
    await advance(7 * DAY);
    expect(box()).toBeNull();
  });

  it('metin canlı bölge değildir (Android gün değişimini kendiliğinden okumaz)', async () => {
    await seedUpload();
    await launchExpired(2 * HOUR);
    expect(screen.getByText(TEXT_A(6)).props.accessibilityLiveRegion).toBe('none');
  });
});

describe('oturum bu açılışta düştü', () => {
  /** Oturum açık, bir fotoğraf bağlantı bekliyor. */
  async function launchSignedIn(handle: (path: string) => Response | Promise<Response> | null) {
    seedSession();
    let expired = false;
    mockFetch((request) => {
      const path = request.url.replace(/^.*\/api\/v1/, '');
      const custom = handle(path);
      if (custom) return custom;
      if (path === '/meta') return jsonResponse(200, META);
      if (expired) return jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: S04 } });
      if (path === '/me') return jsonResponse(200, { me: sessionBody().me });
      return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'Bulunamadı.' } });
    });
    await renderApp();
    await waitFor(() => expect(screen.getByRole('header', { name: 'Akış' })).toBeTruthy());
    await act(async () => {
      onlineManager.setOnline(false);
      fileSet().add(UPLOAD_URI);
      uploadQueue.enqueue(
        [{ id: UPLOAD_ID, fileName: 'a.jpg', fileUri: UPLOAD_URI, sourceHash: 'a'.repeat(64) }],
        { duplicateChecked: true },
      );
    });
    return async () => {
      expired = true;
      await act(async () => {
        await apiRequest('/me').catch(() => undefined);
      });
      await waitForLogin();
    };
  }

  it('tek sarı kutu: S-04 cümlesi ilk satır, altında 7 gün; mavi kutu çıkmaz, tek metin duyurulur', async () => {
    const expire = await launchSignedIn(() => null);
    await expire();
    await waitFor(() => expect(box()).toHaveTextContent(`${S04}\n${TEXT_A(7)}`, { exact: true }));
    expect(screen.queryByTestId('notice-expired')).toBeNull();
    expect(announce.mock.calls).toEqual([[`${S04}\n${TEXT_A(7)}`, { queue: true }]]);
    // Giriş engellenmez.
    await fireEvent.changeText(screen.getByLabelText('E-posta veya kullanıcı adı'), 'biri');
    await fireEvent.changeText(screen.getByLabelText('Şifre'), 'uzun-bir-sifre-1');
    expect(screen.getByRole('button', { name: 'Giriş yap' })).toBeEnabled();
  });

  it('A25: okunamayan kuyruklar uyarı çıkarmaz, oturum kapalıyken yeniden okunmaz; sonraki açılışta okunur ve uyarı çıkar', async () => {
    const expire = await launchSignedIn(() => null);
    const getItem = jest.mocked(AsyncStorage.getItem);
    const read = getItem.getMockImplementation()!;
    // Diskte birer bekleyen var; bu çalıştırmada okunamıyorlar.
    await seedUpload();
    await seedShare();
    await act(async () => {
      uploadQueue.resetForTests();
      shareQueue.resetForTests();
    });
    getItem.mockImplementation((key, callback) =>
      key === UPLOAD_QUEUE_STORAGE_KEY || key === SHARE_QUEUE_STORAGE_KEY
        ? Promise.reject(new Error('disk'))
        : read(key, callback),
    );
    try {
      await act(async () => {
        await uploadQueue.load(USER_ID);
        await shareQueue.load(USER_ID);
        uploadQueue.enqueue(
          [{ id: UPLOAD_ID, fileName: 'a.jpg', fileUri: UPLOAD_URI, sourceHash: 'a'.repeat(64) }],
          { duplicateChecked: true },
        );
        fileSet().add(SHARE_URI);
        await shareQueue.submit({
          id: SHARE_ID,
          wearLogId: 'dddddddd-0000-4000-8000-000000000001',
          wearLogCreatedAt: new Date(Date.now() - HOUR).toISOString(),
          conditions: {} as never,
          activity: 'WORK_SCHOOL',
          caption: '',
          itemIds: [],
          fileUri: SHARE_URI,
        });
      });
      await expire();
    } finally {
      getItem.mockImplementation(read);
    }
    expect(uploadQueue.getReadState()).toBe('unreadable');
    expect(shareQueue.getReadState()).toBe('unreadable');
    expect(uploadQueue.getSnapshot().entries).toHaveLength(1);
    expect(shareQueue.getSnapshot().jobs).toHaveLength(1);
    expect(box()).toBeNull();
    // Giriş ekranı S-04 cümlesini tek başına gösterir.
    expect(screen.getByTestId('notice-expired')).toBeTruthy();

    // Disk düzeldi, bağlantı geldi: oturum kapalı olduğu için `resume()` kaydı okumaz (rev. 16.44.1).
    getItem.mockClear();
    await act(async () => {
      onlineManager.setOnline(true);
      uploadQueue.resume();
      shareQueue.resume();
      await settle();
    });
    const queueReads = getItem.mock.calls.filter(
      ([key]) => key === UPLOAD_QUEUE_STORAGE_KEY || key === SHARE_QUEUE_STORAGE_KEY,
    );
    expect(queueReads).toHaveLength(0);
    expect(uploadQueue.getReadState()).toBe('unreadable');
    expect(shareQueue.getReadState()).toBe('unreadable');
    expect(box()).toBeNull();

    // Uygulama kapatılıp açılır: bellek boştur, kayıtları açılış (`bootstrap`) okur.
    await screen.unmount();
    resetSessionForTests();
    resetLaunchForTests();
    resetAuthMemoryForTests();
    appQueryClient.clear();
    uploadQueue.resetForTests();
    shareQueue.resetForTests();
    await renderApp();
    await waitForLogin();
    expect(uploadQueue.getReadState()).toBe('ready');
    expect(shareQueue.getReadState()).toBe('ready');
    expect(box()).toHaveTextContent(TEXT_D(7), { exact: true });
  });

  it.each([
    ['yükleme', UPLOAD_QUEUE_STORAGE_KEY, SHARE_QUEUE_STORAGE_KEY, TEXT_A(7)],
    ['paylaşım', SHARE_QUEUE_STORAGE_KEY, UPLOAD_QUEUE_STORAGE_KEY, TEXT_C],
  ])(
    'ilk okumalar sürerken uyarı yok; önce %s okununca yalnız onun metni yazar',
    async (_name, firstKey, secondKey, firstText) => {
      const expire = await launchSignedIn(() => null);
      const getItem = jest.mocked(AsyncStorage.getItem);
      const read = getItem.getMockImplementation()!;
      // Diskte birer bekleyen var; okumaları `finishRead` çağrılana kadar bitmez.
      await seedUpload();
      await seedShare();
      await act(async () => {
        uploadQueue.resetForTests();
        shareQueue.resetForTests();
      });
      const release = new Map<string, () => void>();
      const gates = new Map<string, Promise<void>>();
      for (const key of [firstKey, secondKey]) {
        gates.set(key, new Promise<void>((resolve) => release.set(key, resolve)));
      }
      getItem.mockImplementation(async (key, callback) => {
        await gates.get(key);
        return read(key, callback);
      });
      const finishRead = (key: string) =>
        act(async () => {
          release.get(key)!();
          await settle();
        });
      try {
        const newId = 'aaaaaaaa-0000-4000-8000-000000000002';
        const newUri = `file:///cache/kombin-uploads/${newId}.jpg`;
        await act(async () => {
          void uploadQueue.load(USER_ID);
          void shareQueue.load(USER_ID);
          // Okuma sürerken fotoğraf belleğe alınır; paylaşım alınmaz (`submit` okumayı bekler).
          fileSet().add(newUri);
          uploadQueue.enqueue(
            [{ id: newId, fileName: 'b.jpg', fileUri: newUri, sourceHash: 'b'.repeat(64) }],
            { duplicateChecked: true },
          );
        });
        await expire();
        expect(uploadQueue.getReadState()).toBe('reading');
        expect(shareQueue.getReadState()).toBe('reading');
        expect(uploadQueue.getSnapshot().entries).toHaveLength(1);
        expect(box()).toBeNull();
        expect(screen.getByTestId('notice-expired')).toBeTruthy();

        await finishRead(firstKey);
        await waitFor(() =>
          expect(box()).toHaveTextContent(`${S04}\n${firstText}`, { exact: true }),
        );
        await finishRead(secondKey);
        await waitFor(() =>
          expect(box()).toHaveTextContent(`${S04}\n${TEXT_D(7)}`, { exact: true }),
        );
      } finally {
        getItem.mockImplementation(read);
      }
    },
  );

  it('hesap silme isteğinin sonucu beklenirken görünmez; silinince de çıkmaz', async () => {
    let answer!: (response: Response) => void;
    const expire = await launchSignedIn((path) =>
      path === '/me/account-deletion'
        ? new Promise<Response>((resolve) => (answer = resolve))
        : null,
    );
    const deletion = deleteAccountInSession(appQueryClient, () =>
      apiRequest('/me/account-deletion', { method: 'POST', body: {}, keepOnSignOut: true }),
    );
    await expire();
    expect(uploadQueue.getSnapshot().entries).toHaveLength(1);
    expect(box()).toBeNull();
    await act(async () => {
      answer(new Response(null, { status: 204 }));
      await deletion;
    });
    await waitFor(() => expect(screen.getByTestId('notice-account-deleted')).toBeTruthy());
    expect(box()).toBeNull();
    expect(announce).not.toHaveBeenCalled();
  });
});

describe('A22: S-06 "Hesabımı sil", oturum yokken', () => {
  it('başka hesabın yükleme ve paylaşım kuyruğu da dosyalarıyla silinir (kabul edilen sınır)', async () => {
    await seedUpload();
    await seedShare();
    await launchExpired(2 * HOUR);
    expect(uploadQueue.getSnapshot().entries).toHaveLength(1);
    expect(shareQueue.getSnapshot().jobs).toHaveLength(1);
    expect(box()).toHaveTextContent(TEXT_D(6), { exact: true });

    let suspended = true;
    const { requests } = mockFetch((request) => {
      const path = request.url.replace(/^.*\/api\/v1/, '');
      if (path === '/meta') return jsonResponse(200, META);
      if (path === '/auth/account-deletion') return new Response(null, { status: 204 });
      if (path === '/auth/login') {
        return suspended
          ? jsonResponse(403, {
              error: { code: 'ACCOUNT_SUSPENDED', message: 'Askıda.', details: {} },
            })
          : jsonResponse(200, sessionBody());
      }
      if (path === '/me') return jsonResponse(200, { me: sessionBody().me });
      return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'Bulunamadı.' } });
    });
    const logIn = async (identifier: string) => {
      await fireEvent.changeText(screen.getByLabelText('E-posta veya kullanıcı adı'), identifier);
      await fireEvent.changeText(screen.getByLabelText('Şifre'), 'uzun-bir-sifre-1');
      await fireEvent.press(screen.getByRole('button', { name: 'Giriş yap' }));
    };
    await logIn('baska_kisi');
    await waitFor(() => expect(screen.getByTestId('screen-suspended')).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'Hesabımı sil' }));
    await waitFor(() => expect(screen.getByTestId('delete-account-modal')).toBeTruthy());
    await fireEvent.changeText(screen.getByLabelText('Şifre'), 'uzun-bir-sifre-1');
    await fireEvent.press(screen.getByTestId('delete-confirm'));
    await fireEvent.press(screen.getByTestId('delete-submit'));
    await waitFor(() => expect(screen.getByTestId('notice-account-deleted')).toBeTruthy());

    expect(uploadQueue.getSnapshot().entries).toHaveLength(0);
    expect(shareQueue.getSnapshot().jobs).toHaveLength(0);
    expect(fileSet().has(UPLOAD_URI)).toBe(false);
    expect(fileSet().has(SHARE_URI)).toBe(false);
    expect(await AsyncStorage.getItem(UPLOAD_QUEUE_STORAGE_KEY)).toBeNull();
    expect(await AsyncStorage.getItem(SHARE_QUEUE_STORAGE_KEY)).toBeNull();
    expect(secureStoreMap().has(SECURE_KEYS.cacheOwner)).toBe(false);
    expect(secureStoreMap().has(SECURE_KEYS.sessionEnd)).toBe(false);
    expect(box()).toBeNull();

    // Kuyrukların sahibi yeniden girer: bekleyen bir şey yoktur, hiçbir şey gönderilmez.
    suspended = false;
    await logIn('Ayse_K');
    await waitFor(() => expect(getSessionState().status).toBe('signedIn'));
    await act(async () => {
      await settle();
    });
    expect(uploadQueue.getSnapshot().entries).toHaveLength(0);
    expect(shareQueue.getSnapshot().jobs).toHaveLength(0);
    expect(requests.filter((r) => /\/(wardrobe\/items|shares)$/.test(r.url))).toHaveLength(0);
  });
});

describe('A22: bekleyen iş uyarısının metni (karar 78)', () => {
  const SIGNED_OUT =
    'Bu telefonda gönderilmeyi bekleyen fotoğraf veya paylaşım var. Hesabını silersen, başka bir hesaba ait olsalar da hepsi gönderilmeden silinir.';
  const RECHECK_CASE = 'yalnız yeniden sorulacak başarısız paylaşım';
  const pendingCases: [string, () => Promise<void>, string][] = [
    [
      'yalnız fotoğraf',
      () => seedUpload(),
      'Yüklenmeyi bekleyen 1 fotoğrafın var. Çıkış yaparsan yüklenmeden silinir.',
    ],
    [
      'yalnız paylaşım',
      () => seedShare(),
      'Gönderilmeyi bekleyen 1 paylaşımın var. Çıkış yaparsan paylaşım sonradan yapılamaz.',
    ],
    [
      'ikisi birden',
      async () => {
        await seedUpload();
        await seedShare();
      },
      'Yüklenmeyi bekleyen 1 fotoğrafın ve gönderilmeyi bekleyen 1 paylaşımın var. Çıkış yaparsan yüklenmeden silinir; paylaşım sonradan yapılamaz.',
    ],
    [
      RECHECK_CASE,
      () => seedShare({ state: 'failed', shareId: 'ffffffff-0000-4000-8000-000000000001' }),
      'Gönderilmeyi bekleyen 1 paylaşımın var. Çıkış yaparsan paylaşım sonradan yapılamaz.',
    ],
  ];

  /** Sunucuda başarısız olmuş paylaşım yeniden açılışta `processing` + `recheck` olur (Ö-1). */
  function expectRecheck(name: string) {
    if (name !== RECHECK_CASE) return;
    expect(shareQueue.getSnapshot().jobs).toMatchObject([{ state: 'processing', recheck: true }]);
  }

  /** S-02: sürüm eski; `/meta` dışındaki her istek `426` alır, kuyruklar kapıda bekler. */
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
    await act(async () => {
      await settle();
    });
  }

  /** `beforeForm`: kuyruklar yüklendikten sonra, form açılmadan önce. */
  async function openFromUpdate(beforeForm?: () => void) {
    await coldStart();
    secureStoreMap().set(SECURE_KEYS.cacheOwner, USER_ID);
    setEnd(2 * HOUR);
    await launchOutdated();
    beforeForm?.();
    await fireEvent.press(screen.getByTestId('update-delete-account'));
  }

  async function openFromSuspended(beforeForm?: () => void) {
    await launchExpired(2 * HOUR);
    mockFetch(() =>
      jsonResponse(403, { error: { code: 'ACCOUNT_SUSPENDED', message: 'Askıda.', details: {} } }),
    );
    await fireEvent.changeText(screen.getByLabelText('E-posta veya kullanıcı adı'), 'baska_kisi');
    await fireEvent.changeText(screen.getByLabelText('Şifre'), 'uzun-bir-sifre-1');
    await fireEvent.press(screen.getByRole('button', { name: 'Giriş yap' }));
    await waitFor(() => expect(screen.getByTestId('screen-suspended')).toBeTruthy());
    beforeForm?.();
    await fireEvent.press(screen.getByRole('button', { name: 'Hesabımı sil' }));
  }

  describe.each([
    ['S-06 askı', openFromSuspended],
    ['oturumsuz S-02', openFromUpdate],
  ])('%s', (_screen, open) => {
    async function openForm(beforeForm?: () => void) {
      await open(beforeForm);
      await waitFor(() => expect(screen.getByTestId('delete-account-modal')).toBeTruthy());
      // Oturumsuz kip: tanımlayıcı alanı vardır (S-02'nin altında giriş ekranı da çizilidir).
      const modal = within(screen.getByTestId('delete-account-modal'));
      expect(modal.getByLabelText('E-posta veya kullanıcı adı')).toBeTruthy();
    }

    it.each(pendingCases)('%s: aynı metin, adet yok', async (name, seed) => {
      await seed();
      await openForm();
      expectRecheck(name);
      expect(screen.getByTestId('delete-pending-warning')).toHaveTextContent(SIGNED_OUT, {
        exact: true,
      });
      expect(screen.queryByText(/Çıkış yaparsan/)).toBeNull();
    });

    it('bekleyen yokken uyarı yok', async () => {
      await openForm();
      expect(screen.queryByTestId('delete-pending-warning')).toBeNull();
      expect(screen.queryByText(SIGNED_OUT)).toBeNull();
    });

    it.each<[string, () => Promise<void>, () => void]>([
      ['fotoğrafı kaybolmuş yükleme', () => seedUpload(), () => fileSet().delete(UPLOAD_URI)],
      ['fotoğrafı kaybolmuş paylaşım', () => seedShare(), () => fileSet().delete(SHARE_URI)],
      [
        '24 saati dolmuş paylaşım',
        () => seedShare(),
        () => jest.setSystemTime(Date.now() + DAY - HOUR),
      ],
    ])('A24: yalnız %s varken uyarı yok; silinince kayıt da kalmaz', async (_name, seed, lose) => {
      await seed();
      await openForm(() => {
        // Satır kuyrukta duruyor ve o ana kadar gönderilebilirdi; henüz kapanmadı.
        const rows = [...uploadQueue.getSnapshot().entries, ...shareQueue.getSnapshot().jobs];
        expect(rows).toHaveLength(1);
        expect(rows[0]?.state).not.toBe('closed');
        lose();
      });
      expect(screen.queryByTestId('delete-pending-warning')).toBeNull();
      expect(screen.queryByText(SIGNED_OUT)).toBeNull();

      mockFetch((request) =>
        request.url.endsWith('/meta')
          ? jsonResponse(200, META)
          : new Response(null, { status: 204 }),
      );
      const modal = within(screen.getByTestId('delete-account-modal'));
      await fireEvent.changeText(modal.getByLabelText('E-posta veya kullanıcı adı'), 'baska_kisi');
      await fireEvent.changeText(modal.getByLabelText('Şifre'), 'uzun-bir-sifre-1');
      await fireEvent.press(screen.getByTestId('delete-confirm'));
      await fireEvent.press(screen.getByTestId('delete-submit'));
      await waitFor(() => expect(uploadQueue.getOwner()).toBeNull());
      await act(async () => {
        await settle();
      });
      expect(uploadQueue.getSnapshot().entries).toHaveLength(0);
      expect(shareQueue.getSnapshot().jobs).toHaveLength(0);
      expect(await AsyncStorage.getItem(UPLOAD_QUEUE_STORAGE_KEY)).toBeNull();
      expect(await AsyncStorage.getItem(SHARE_QUEUE_STORAGE_KEY)).toBeNull();
    });
  });

  it.each(pendingCases)(
    'oturum açıkken %s: Y-07 ve silme formu sayılı metinde kalır',
    async (name, seed, text) => {
      await seed();
      await coldStart();
      seedSession();
      await launchOutdated();
      expectRecheck(name);

      await fireEvent.press(screen.getByTestId('update-sign-out'));
      await waitFor(() => expect(screen.getByTestId('sign-out-dialog')).toBeTruthy());
      expect(screen.getByText(text)).toBeTruthy();
      await fireEvent.press(screen.getByRole('button', { name: 'Vazgeç' }));
      await waitFor(() => expect(screen.queryByTestId('sign-out-dialog')).toBeNull());

      await fireEvent.press(screen.getByTestId('update-delete-account'));
      await waitFor(() => expect(screen.getByTestId('delete-account-modal')).toBeTruthy());
      expect(screen.queryByLabelText('E-posta veya kullanıcı adı')).toBeNull();
      expect(screen.getByTestId('delete-pending-warning')).toHaveTextContent(text, { exact: true });
      expect(screen.queryByText(SIGNED_OUT)).toBeNull();
    },
  );

  describe.each<[string, Partial<ShareJob>]>([
    ['sırada', {}],
    ['başarısız', { state: 'failed' }],
    ['yeniden sorulacak', { state: 'failed', shareId: 'ffffffff-0000-4000-8000-000000000001' }],
  ])('A23: artık gönderilemeyen paylaşım (%s)', (_name, changes) => {
    it.each<[string, () => void]>([
      ['fotoğrafı kaybolmuş', () => fileSet().delete(SHARE_URI)],
      ['24 saati dolmuş', () => jest.setSystemTime(Date.now() + DAY)],
    ])('%s: Y-07 ve silme formunda uyarı yok', async (_reason, lose) => {
      await seedShare(changes);
      await coldStart();
      seedSession();
      await launchOutdated();
      lose();
      // Kuyruk satırı henüz kapatmadı.
      expect(shareQueue.getSnapshot().jobs).toHaveLength(1);
      expect(shareQueue.getSnapshot().jobs[0]?.state).not.toBe('closed');

      await fireEvent.press(screen.getByTestId('update-sign-out'));
      await waitFor(() => expect(screen.getByTestId('sign-out-dialog')).toBeTruthy());
      expect(screen.queryByText(/bekleyen 1 paylaşımın/)).toBeNull();
      await fireEvent.press(screen.getByRole('button', { name: 'Vazgeç' }));
      await waitFor(() => expect(screen.queryByTestId('sign-out-dialog')).toBeNull());

      await fireEvent.press(screen.getByTestId('update-delete-account'));
      await waitFor(() => expect(screen.getByTestId('delete-account-modal')).toBeTruthy());
      expect(screen.queryByTestId('delete-pending-warning')).toBeNull();
    });
  });

  it('oturumlu silme formu tek başına: yeniden sorulacak başarısız paylaşım sayılır (Ö-1)', async () => {
    const [name, seed, text] = pendingCases.find(([title]) => title === RECHECK_CASE)!;
    await seed();
    await coldStart();
    seedSession();
    await launchOutdated();
    expectRecheck(name);
    await fireEvent.press(screen.getByTestId('update-delete-account'));
    await waitFor(() => expect(screen.getByTestId('delete-account-modal')).toBeTruthy());
    expect(screen.queryByLabelText('E-posta veya kullanıcı adı')).toBeNull();
    expect(screen.getByTestId('delete-pending-warning')).toHaveTextContent(text, { exact: true });
  });
});

describe('S-06 "Çıkış"', () => {
  it('oturum yokken başka hesabın yükleme ve paylaşım kuyruğu, sahibi ve düşme anı kalır', async () => {
    await seedUpload();
    await seedShare();
    await launchExpired(2 * HOUR);
    secureStoreMap().set(SECURE_KEYS.pendingVerification, '{}');
    const endBefore = secureStoreMap().get(SECURE_KEYS.sessionEnd);
    mockFetch(() =>
      jsonResponse(403, { error: { code: 'ACCOUNT_SUSPENDED', message: 'Askıda.', details: {} } }),
    );
    await fireEvent.changeText(screen.getByLabelText('E-posta veya kullanıcı adı'), 'baska_kisi');
    await fireEvent.changeText(screen.getByLabelText('Şifre'), 'uzun-bir-sifre-1');
    await fireEvent.press(screen.getByRole('button', { name: 'Giriş yap' }));
    await waitFor(() => expect(screen.getByTestId('screen-suspended')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('suspended-sign-out'));
    await waitForLogin();
    expect(screen.queryByTestId('screen-suspended')).toBeNull();
    expect(uploadQueue.getSnapshot().entries).toHaveLength(1);
    expect(shareQueue.getSnapshot().jobs).toHaveLength(1);
    expect(fileSet().has(UPLOAD_URI)).toBe(true);
    expect(fileSet().has(SHARE_URI)).toBe(true);
    expect(await AsyncStorage.getItem(UPLOAD_QUEUE_STORAGE_KEY)).not.toBeNull();
    expect(await AsyncStorage.getItem(SHARE_QUEUE_STORAGE_KEY)).not.toBeNull();
    expect(secureStoreMap().get(SECURE_KEYS.cacheOwner)).toBe(USER_ID);
    expect(secureStoreMap().get(SECURE_KEYS.sessionEnd)).toBe(endBefore);
    // Hesap akışının kendi kalıntısı silinir, yazılan ad geri gelmez.
    expect(secureStoreMap().has(SECURE_KEYS.pendingVerification)).toBe(false);
    expect(screen.getByLabelText('E-posta veya kullanıcı adı')).toHaveDisplayValue('');
    expect(box()).toHaveTextContent(TEXT_D(6), { exact: true });
  });

  it('oturum varken davranış aynı: çıkış isteği gider, kuyruk ve jeton silinir', async () => {
    await coldStart();
    seedSession();
    await seedUpload();
    const { requests } = mockFetch((request) => {
      if (request.url.endsWith('/meta')) return jsonResponse(200, META);
      if (request.url.endsWith('/me')) return jsonResponse(200, { me: sessionBody().me });
      if (request.url.endsWith('/auth/logout')) return new Response(null, { status: 204 });
      return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'Bulunamadı.' } });
    });
    await renderApp();
    await waitFor(() => expect(screen.getByRole('header', { name: 'Akış' })).toBeTruthy());
    expect(uploadQueue.getSnapshot().entries).toHaveLength(1);
    const actions = jest.mocked(useAccountActions).mock.results.at(-1)?.value as AccountActions;
    await act(async () => {
      actions.leaveSuspended();
      await settle();
    });
    await waitForLogin();
    expect(getSessionState()).toEqual({ status: 'signedOut', token: null });
    expect(requests.some((request) => request.url.endsWith('/auth/logout'))).toBe(true);
    expect(uploadQueue.getSnapshot().entries).toHaveLength(0);
    expect(fileSet().has(UPLOAD_URI)).toBe(false);
    expect(secureStoreMap().has(SECURE_KEYS.cacheOwner)).toBe(false);
    expect(box()).toBeNull();
  });
});

it('oturum durumu değişince yeniden hesaplanır', async () => {
  await seedUpload();
  await launchExpired(2 * HOUR);
  secureStoreMap().delete(SECURE_KEYS.sessionEnd);
  await act(async () => {
    markSignedOut();
    await settle();
  });
  expect(box()).toBeNull();
});

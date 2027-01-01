// S-301: iPhone'da silip yeniden kurunca yeniden giriş. Anahtar zincirinde önceki kurulumdan kalan
// kayıtlar okunmadan silinir; işaretin okunamaması yeni kurulum sayılmaz.
import { Directory, File } from 'expo-file-system';
import { screen, waitFor } from 'expo-router/testing-library';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { appQueryClient } from '../src/query/queryClient';
import { getInstallId, resetInstallIdCacheForTests } from '../src/session/installId';
import { prepareInstall, resetInstallMarkerForTests } from '../src/session/installMarker';
import { SECURE_KEYS, readSecure, writeSecure } from '../src/session/secureStorage';
import { getSessionState } from '../src/session/session';
import { completeSignIn } from '../src/session/userData';
import {
  INSTALL_MARKER_URI,
  META,
  TOKEN,
  USER_ID,
  renderApp,
  resetApp,
  seedSession,
  sessionBody,
} from './appHarness';
import { fileSet, jsonResponse, mockFetch, secureStoreMap } from './helpers';

const getItem = jest.mocked(SecureStore.getItemAsync);
const deleteItem = jest.mocked(SecureStore.deleteItemAsync);

/** Kaldırma: uygulama kutusu gider, anahtar zinciri kalır. */
async function reinstall(): Promise<void> {
  await resetApp();
  fileSet().clear();
  seedSession();
  secureStoreMap().set(SECURE_KEYS.installId, '00000000-0000-4000-8000-0000000000ff');
  secureStoreMap().set(SECURE_KEYS.pendingVerification, '{}');
  secureStoreMap().set(SECURE_KEYS.sessionEnd, '{}');
}

beforeEach(async () => {
  await reinstall();
  getItem.mockClear();
  deleteItem.mockClear();
});

afterEach(async () => {
  appQueryClient.clear();
  jest.restoreAllMocks();
  await resetApp();
});

function serve() {
  mockFetch((request) => {
    if (request.url.endsWith('/meta')) return jsonResponse(200, META);
    if (request.url.endsWith('/me')) return jsonResponse(200, { me: sessionBody().me });
    return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'Bulunamadı.' } });
  });
}

it('yeni kurulum: açılış hiçbir kaydı okumadan hepsini siler, giriş ekranı açılır', async () => {
  serve();
  const atFirstRead: number[] = [];
  const original = getItem.getMockImplementation()!;
  getItem.mockImplementation((key, options) => {
    atFirstRead.push(secureStoreMap().size);
    return original(key, options);
  });
  try {
    await renderApp();
    await waitFor(() => expect(screen.getByRole('header', { name: 'Giriş yap' })).toBeTruthy());
  } finally {
    getItem.mockImplementation(original);
  }
  expect(atFirstRead[0]).toBe(0);
  expect(new Set(deleteItem.mock.calls.map(([key]) => key))).toEqual(
    new Set(Object.values(SECURE_KEYS)),
  );
  expect(fileSet().has(INSTALL_MARKER_URI)).toBe(true);
});

it('işaret varsa güvenli depoya dokunulmaz: oturum sürer', async () => {
  serve();
  secureStoreMap().delete(SECURE_KEYS.sessionEnd);
  fileSet().add(INSTALL_MARKER_URI);
  await renderApp();
  await waitFor(() => expect(getSessionState()).toEqual({ status: 'signedIn', token: TOKEN }));
});

it('işaret okunamazsa (depolama hatası) kişi oturumundan atılmaz, işaret yazılmaz', async () => {
  const list = jest.spyOn(Directory.prototype, 'list').mockImplementation(() => {
    throw new Error('depolama hatası');
  });
  await prepareInstall();
  list.mockRestore();
  expect(deleteItem).not.toHaveBeenCalled();
  expect(await readSecure(SECURE_KEYS.sessionToken)).toBe(TOKEN);
  expect(fileSet().size).toBe(0);
});

it('silinemeyen eski kayıt bu çalıştırmada okunmaz, işaret yazılmaz; sonraki açılış yeniden dener', async () => {
  const original = deleteItem.getMockImplementation()!;
  deleteItem.mockImplementation((key, options) =>
    key === SECURE_KEYS.sessionToken
      ? Promise.reject(new Error('anahtar zinciri'))
      : original(key, options),
  );
  try {
    await prepareInstall();
  } finally {
    deleteItem.mockImplementation(original);
  }
  expect(secureStoreMap().get(SECURE_KEYS.sessionToken)).toBe(TOKEN);
  expect(await readSecure(SECURE_KEYS.sessionToken)).toBeNull();
  expect(fileSet().has(INSTALL_MARKER_URI)).toBe(false);

  resetInstallMarkerForTests();
  await prepareInstall();
  expect(secureStoreMap().size).toBe(0);
  expect(fileSet().has(INSTALL_MARKER_URI)).toBe(true);
});

it('işaret yazılamadıysa girişten sonra yeniden denenir: sonraki açılış yeni oturumu silmez', async () => {
  const create = jest.spyOn(File.prototype, 'create').mockImplementation(() => {
    throw new Error('disk dolu');
  });
  await prepareInstall();
  create.mockRestore();
  expect(fileSet().has(INSTALL_MARKER_URI)).toBe(false);

  await completeSignIn(appQueryClient, sessionBody() as never);
  expect(fileSet().has(INSTALL_MARKER_URI)).toBe(true);
  await prepareInstall();
  expect(await readSecure(SECURE_KEYS.sessionToken)).toBe(TOKEN);
  expect(await readSecure(SECURE_KEYS.cacheOwner)).toBe(USER_ID);
});

it('kurulum kimliği yeni kurulumda yeniden üretilir', async () => {
  const before = secureStoreMap().get(SECURE_KEYS.installId);
  await prepareInstall();
  resetInstallIdCacheForTests();
  expect(await getInstallId()).not.toBe(before);
});

it('Android: kaldırınca depo zaten silinir, denetim yapılmaz', async () => {
  const os = jest.replaceProperty(Platform, 'OS', 'android' as never);
  await writeSecure(SECURE_KEYS.sessionToken, TOKEN);
  await prepareInstall();
  os.restore();
  expect(await readSecure(SECURE_KEYS.sessionToken)).toBe(TOKEN);
  expect(deleteItem).not.toHaveBeenCalled();
});

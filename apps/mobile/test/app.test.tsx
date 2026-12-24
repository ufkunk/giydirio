// Uygulama iskeleti uçtan uca (expo-router test yardımcısı): 5 alt sekme, açılışta meta,
// "Güncelle" ekranı, "Bağlantı yok" şeridi. Oturum yokken hesap yığını açılır (M2a).
import * as Network from 'expo-network';
import { act, fireEvent, screen, waitFor } from 'expo-router/testing-library';
import { APP_VERSION } from '../src/config';
import { appQueryClient } from '../src/query/queryClient';
import { META, renderApp, resetApp, seedSession } from './appHarness';
import { jsonResponse, mockFetch } from './helpers';

const OFFLINE_TEXT = 'Bağlantı yok. Son kaydedilen hâli görüyorsun.';

beforeEach(async () => {
  await resetApp();
});

afterEach(() => {
  // 7 günlük gcTime zamanlayıcıları Jest işçisini açık tutmasın.
  appQueryClient.clear();
});

describe('uygulama iskeleti', () => {
  it('açılışta meta çağrılır; 5 alt sekme Türkçe adlarla, ilk sekme Akış', async () => {
    seedSession();
    const { requests } = mockFetch(() => jsonResponse(200, META));
    await renderApp();
    await waitFor(() => expect(screen.getByRole('header', { name: 'Akış' })).toBeTruthy());
    for (const name of ['Akış', 'Kombin', 'Gardırop', 'Arkadaşlar', 'Profil']) {
      expect(screen.getByRole('tab', { name })).toBeTruthy();
    }
    expect(screen.getByRole('tab', { name: 'Akış' })).toBeSelected();
    const metaRequest = requests.find((r) => r.url.endsWith('/api/v1/meta'));
    expect(metaRequest?.headers['X-App-Version']).toBe(APP_VERSION);
    expect(screen.queryByText(OFFLINE_TEXT)).toBeNull();

    await fireEvent.press(screen.getByRole('tab', { name: 'Gardırop' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Gardırop' })).toBeSelected());
    expect(screen.getByRole('header', { name: 'Gardırobum' })).toBeTruthy();
  });

  it('oturum yokken hesap yığını: giriş ekranı, alt sekme yok', async () => {
    mockFetch(() => jsonResponse(200, META));
    await renderApp();
    await waitFor(() => expect(screen.getByRole('header', { name: 'Giriş yap' })).toBeTruthy());
    expect(screen.queryByRole('tab', { name: 'Akış' })).toBeNull();
    // S-04 kutusu yalnız 401 sonrası.
    expect(screen.queryByText('Oturumun sona erdi, yeniden giriş yap.')).toBeNull();
  });

  it('meta.minAppVersion uygulamadan yeniyse "Güncelle" ekranı', async () => {
    mockFetch(() => jsonResponse(200, { ...META, minAppVersion: '999.0.0' }));
    await renderApp();
    await waitFor(() =>
      expect(screen.getByRole('header', { name: 'Uygulamanın yeni sürümünü yükle.' })).toBeTruthy(),
    );
    expect(screen.getByText(`Sürüm ${APP_VERSION} · Gereken en düşük sürüm 999.0.0`)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hesabımı sil' })).toBeTruthy();
    // Oturum yok: "Çıkış yap" görünmez.
    expect(screen.queryByRole('button', { name: 'Çıkış yap' })).toBeNull();
  });

  it('bağlantı yokken açılış beklemez, şerit görünür; bağlantı gelince kalkar', async () => {
    seedSession();
    let emit: ((state: Network.NetworkState) => void) | undefined;
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({
      isConnected: false,
      isInternetReachable: false,
    } as Network.NetworkState);
    jest.mocked(Network.addNetworkStateListener).mockImplementation((listener) => {
      emit = listener as (state: Network.NetworkState) => void;
      return { remove: jest.fn() } as never;
    });
    global.fetch = jest.fn(() => Promise.reject(new TypeError('Network request failed'))) as never;

    await renderApp();
    await waitFor(() => expect(screen.getByText(OFFLINE_TEXT)).toBeTruthy());
    await waitFor(() => expect(screen.getByRole('header', { name: 'Akış' })).toBeTruthy());

    mockFetch(() => jsonResponse(200, META));
    await act(async () => {
      emit?.({ isConnected: true, isInternetReachable: true } as Network.NetworkState);
    });
    await waitFor(() => expect(screen.queryByText(OFFLINE_TEXT)).toBeNull());
  });

  it('oturum yokken bağlantı yoksa hesap ekranında şerit yalnız "Bağlantı yok."', async () => {
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({
      isConnected: false,
      isInternetReachable: false,
    } as Network.NetworkState);
    global.fetch = jest.fn(() => Promise.reject(new TypeError('Network request failed'))) as never;
    await renderApp();
    await waitFor(() => expect(screen.getByTestId('offline-banner')).toBeTruthy());
    expect(screen.getByTestId('offline-banner')).toHaveProp('accessibilityLabel', 'Bağlantı yok.');
    expect(screen.getByRole('header', { name: 'Giriş yap' })).toBeTruthy();
  });
});

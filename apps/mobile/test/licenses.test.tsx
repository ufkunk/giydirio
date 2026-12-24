// M6c: Y-09 Açık kaynak lisansları, Y-10 Lisans ayrıntısı (KOMBIN-YASAL-06). Liste derlemede
// üretilir (`scripts/build-licenses.mjs`); ekran ağa istek atmaz, bağlantı yokken de tam açılır.
import { onlineManager } from '@tanstack/react-query';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { router } from 'expo-router';
import { act, fireEvent, screen, waitFor, within } from 'expo-router/testing-library';
import { Linking } from 'react-native';
import {
  parseLicenseData,
  setLicenseModelForTests,
  setLicenseSourceForTests,
  withNativeLicenses,
} from '../src/licenses/catalog';
import licenseData from '../src/licenses/licenseData.json';
import { LICENSE_TEXTS as T } from '../src/licenses/texts';
import { appQueryClient } from '../src/query/queryClient';
import { renderApp, resetApp, seedSession } from './appHarness';
import { startOutfitServer, type OutfitServer } from './outfitFixtures';

const APP_ROOT = join(__dirname, '..');

beforeEach(async () => {
  await resetApp();
});

const realSetImmediate = (
  jest.requireActual('timers') as { setImmediate: (done: () => void) => unknown }
).setImmediate;

// Zaman aşımına uğrayan bir test sonrakilere durum sızdırmasın (Kugisaki M6c Ş1): bağlantı,
// lisans kaynağı / model ayarı ve bekleyen işler her testten sonra geri alınır.
afterEach(async () => {
  setLicenseSourceForTests(null);
  setLicenseModelForTests(undefined);
  appQueryClient.clear();
  await act(async () => {
    onlineManager.setOnline(true);
    await new Promise<void>((resolve) => realSetImmediate(resolve));
  });
});

function installedVersion(name: string): string {
  const path = require.resolve(`${name}/package.json`, { paths: [APP_ROOT] });
  return (JSON.parse(readFileSync(path, 'utf8')) as { version: string }).version;
}

async function openLicenses(): Promise<OutfitServer> {
  const server = startOutfitServer();
  seedSession();
  await renderApp('/ayarlar');
  await waitFor(() => expect(screen.getByTestId('settings-licenses')).toBeTruthy());
  await fireEvent.press(screen.getByTestId('settings-licenses'));
  await waitFor(() => expect(screen.getByTestId('licenses-components')).toBeTruthy());
  return server;
}

const MODEL = {
  name: 'IS-Net',
  version: '1.0',
  license: 'Apache-2.0',
  copyright: 'Copyright 2022 The IS-Net Authors',
  notice:
    'This product includes the IS-Net model weights, distributed under the Apache License, Version 2.0.',
  text: 'Apache License\nVersion 2.0, January 2004',
};

const TERMS_NAME = 'Android Software Development Kit License';
const TERMS_URL = 'https://developer.android.com/studio/terms';
/** Aynı Google satırları her iki platform anahtarında (iPhone'da yine gösterilmemeli). */
const GOOGLE_SECTION = {
  components: [],
  texts: [],
  google: [
    { name: 'play-services-location', version: '21.3.0', terms: TERMS_NAME, termsUrl: TERMS_URL },
    { name: 'play-services-base', version: '18.5.0', terms: TERMS_NAME, termsUrl: TERMS_URL },
  ],
};
const NATIVE_GOOGLE = { format: 1, android: GOOGLE_SECTION, ios: GOOGLE_SECTION };

describe('üretilen lisans listesi (derleme)', () => {
  it('kurulu bağımlılıklarla tutarlı: doğrudan ve yerel kodlu her paket var, eski satır yok', () => {
    // Betik derlemesiz denetimde çıkış kodu 0 verir; tutarsızlıkta 1 ve eksikleri yazar. Dar
    // denetimdir (yalnız doğrudan + yerel kodlu); pakete dolaylı girenleri `--check` denetler.
    // node_modules taraması dolu makinede birkaç saniye sürebilir: süre bu teste özel.
    const output = execFileSync(process.execPath, ['scripts/build-licenses.mjs', '--verify'], {
      cwd: APP_ROOT,
      encoding: 'utf8',
    });
    expect(output).toContain('tutarlı');
  }, 60_000);

  it("derleme araçları listede yok (@expo/cli source map'te görünse de)", () => {
    const names = parseLicenseData(licenseData).components.map((c) => c.name);
    expect(names).not.toContain('@expo/cli');
    expect(names).not.toContain('metro');
    expect(names).toContain('expo');
  });

  it('her satırda ad, sürüm, lisans adı ve tam metin; kendi paketimiz yok; ada göre alfabetik', () => {
    const catalog = parseLicenseData(licenseData);
    expect(catalog.components.length).toBeGreaterThan(10);
    for (const component of catalog.components) {
      expect(component.name).not.toBe('');
      expect(component.version).not.toBe('');
      expect(component.license).not.toBe('');
      expect(component.text.length).toBeGreaterThan(20);
      expect(component.name.startsWith('@kombin/')).toBe(false);
    }
    const keys = catalog.components.map((c) => c.name.replace(/^@/, '').toLowerCase());
    expect([...keys].sort((a, b) => a.localeCompare(b, 'en'))).toEqual(keys);

    // Uygulamanın doğrudan bağımlılıkları kurulu sürümleriyle listede.
    const pkg = JSON.parse(readFileSync(join(APP_ROOT, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    const listed = new Set(catalog.components.map((c) => c.key));
    for (const name of Object.keys(pkg.dependencies)) {
      if (name.startsWith('@kombin/')) continue;
      expect(listed.has(`${name}@${installedVersion(name)}`)).toBe(true);
    }
  });

  it('her satırda telif bildirimi var (dosyasız paketlerde bilinen sahip)', () => {
    const catalog = parseLicenseData(licenseData);
    for (const component of catalog.components) {
      expect([component.key, component.copyright]).not.toEqual([component.key, '']);
    }
    const byName = new Map(catalog.components.map((c) => [c.name, c.copyright]));
    expect(byName.get('@react-native/virtualized-lists')).toBe(
      'Copyright (c) Meta Platforms, Inc. and affiliates.',
    );
    expect(byName.get('@radix-ui/react-compose-refs')).toBe('Copyright (c) 2022 WorkOS');
  });

  it('model seçilene kadar model satırı yok (M1b kararı bekleniyor)', () => {
    expect(parseLicenseData(licenseData).model).toBeNull();
  });

  it('bozuk dosya okunmaz (eksik liste gösterilmez)', () => {
    expect(() => parseLicenseData({})).toThrow();
    expect(() => parseLicenseData({ format: 1, components: [], texts: [] })).toThrow();
    expect(() =>
      parseLicenseData({
        format: 1,
        components: [{ name: 'a', version: '1', license: 'MIT', textId: 3 }],
        texts: ['x'],
      }),
    ).toThrow();
  });
});

describe('Y-09 / Y-10', () => {
  it('Y-01 Yasal son satırından açılır: açıklama, bölüm, satırlar; ağ isteği yok', async () => {
    const server = await openLicenses();
    const before = server.requests.length;
    expect(screen.getByText(T.intro)).toBeTruthy();
    expect(screen.getByText(T.sectionComponents)).toBeTruthy();
    expect(screen.queryByText(T.sectionModel)).toBeNull();

    const rn = `react-native@${installedVersion('react-native')}`;
    const row = screen.getByTestId(`license-${rn}`);
    expect(row).toHaveProp(
      'accessibilityLabel',
      `react-native, sürüm ${installedVersion('react-native')}, MIT`,
    );
    expect(within(row).getByText(`Sürüm ${installedVersion('react-native')} · MIT`)).toBeTruthy();
    // Kapsamlı ad "@tanstack/react-query" `@`'e bakılmadan "t" harfinde sıralanır.
    const names = within(screen.getByTestId('licenses-components'))
      .getAllByRole('button')
      .map((node) => String(node.props.accessibilityLabel).split(',')[0]);
    expect(names.indexOf('@tanstack/react-query')).toBeGreaterThan(names.indexOf('react-native'));

    await fireEvent.press(row);
    await waitFor(() => expect(screen.getByTestId('license-detail')).toBeTruthy());
    expect(screen.getByRole('header', { name: 'react-native' })).toBeTruthy();
    expect(screen.getByText(T.copyright)).toBeTruthy();
    expect(screen.getByTestId('license-copyright')).toHaveTextContent(
      'Copyright (c) Meta Platforms, Inc. and affiliates.',
    );
    expect(screen.queryByText(T.notice)).toBeNull();
    expect(screen.getByTestId('license-text')).toHaveTextContent(/Permission is hereby granted/);
    expect(screen.getByTestId('license-text')).toHaveProp('selectable', true);
    expect(server.requests.length).toBe(before);
  });

  it('model seçilmiş derleme: model bölümü en üstte; ayrıntıda NOTICE', async () => {
    setLicenseModelForTests(MODEL);
    await openLicenses();
    expect(screen.getByText(T.sectionModel)).toBeTruthy();
    const modelRow = screen.getByTestId('license-model:IS-Net@1.0');
    expect(modelRow).toHaveProp('accessibilityLabel', 'IS-Net, sürüm 1.0, Apache-2.0');
    await fireEvent.press(modelRow);
    await waitFor(() => expect(screen.getByTestId('license-notice')).toBeTruthy());
    expect(screen.getByText(T.notice)).toBeTruthy();
    expect(screen.getByTestId('license-copyright')).toHaveTextContent(MODEL.copyright);
  });

  it('okunamadı: genel hata + "Tekrar dene"; düzelince liste ağ isteği olmadan açılır', async () => {
    let broken = true;
    setLicenseSourceForTests(() =>
      broken ? Promise.reject(new Error('okunamadı')) : Promise.resolve(licenseData),
    );
    const server = startOutfitServer();
    seedSession();
    await renderApp('/lisanslar');
    await waitFor(() => expect(screen.getByTestId('licenses-error')).toBeTruthy());
    expect(screen.getByText(T.error)).toBeTruthy();
    const before = server.requests.length;
    broken = false;
    await fireEvent.press(screen.getByTestId('licenses-retry'));
    await waitFor(() => expect(screen.getByTestId('licenses-components')).toBeTruthy());
    expect(server.requests.length).toBe(before);
  });

  it('Y-10 anahtarı listede yoksa bilgi kutusu + "Listeye dön" (anlamsız "Tekrar dene" yok)', async () => {
    startOutfitServer();
    seedSession();
    await renderApp('/lisanslar');
    await waitFor(() => expect(screen.getByTestId('licenses-components')).toBeTruthy());
    await act(async () => {
      router.push({ pathname: '/lisans', params: { id: 'olmayan-paket@0.0.0' } });
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('license-not-found')).toBeTruthy());
    expect(screen.getByText(T.notFound)).toBeTruthy();
    expect(screen.queryByTestId('licenses-retry')).toBeNull();
    await fireEvent.press(screen.getByTestId('license-back'));
    await waitFor(() => expect(screen.getByTestId('licenses-components')).toBeTruthy());
    expect(screen.queryByTestId('screen-license')).toBeNull();
  });

  it("300 ms'den uzun okumada iskelet görünür", async () => {
    let finish: (value: unknown) => void = () => undefined;
    setLicenseSourceForTests(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    startOutfitServer();
    seedSession();
    await renderApp('/lisanslar');
    await waitFor(() => expect(screen.getByTestId('screen-licenses')).toBeTruthy());
    expect(screen.queryByTestId('licenses-loading')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('licenses-loading')).toBeTruthy());
    await act(async () => {
      finish(licenseData);
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('licenses-components')).toBeTruthy());
  });

  it('Android: listenin sonunda GOOGLE BİLEŞENLERİ; Y-10 şartlar kartı + "Tarayıcıda aç" (karar 55)', async () => {
    setLicenseSourceForTests(() =>
      Promise.resolve(withNativeLicenses(licenseData, NATIVE_GOOGLE, 'android')),
    );
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const server = await openLicenses();
    const before = server.requests.length;
    const section = screen.getByTestId('licenses-google');
    expect(within(section).getByText(T.sectionGoogle)).toBeTruthy();
    expect(within(section).getByText(T.googleNote)).toBeTruthy();
    const row = screen.getByTestId('license-google:play-services-location@21.3.0');
    expect(row).toHaveProp(
      'accessibilityLabel',
      `play-services-location, sürüm 21.3.0, ${TERMS_NAME}`,
    );
    expect(within(row).getByText(`Sürüm 21.3.0 · ${TERMS_NAME}`)).toBeTruthy();
    // Bölüm "Kütüphaneler ve diğer bileşenler"in altında, en sonda; Google satırları orada yok.
    expect(
      within(screen.getByTestId('licenses-components')).queryByText('play-services-location'),
    ).toBeNull();

    await fireEvent.press(row);
    await waitFor(() => expect(screen.getByTestId('license-google-detail')).toBeTruthy());
    expect(screen.getByRole('header', { name: 'play-services-location' })).toBeTruthy();
    expect(screen.getByText(T.terms)).toBeTruthy();
    expect(screen.getByTestId('license-terms-url')).toHaveTextContent(TERMS_URL);
    expect(screen.getByTestId('license-terms-url')).toHaveProp('selectable', true);
    expect(screen.queryByText(T.copyright)).toBeNull();
    expect(screen.queryByText(T.licenseText)).toBeNull();
    const open = screen.getByRole('link', { name: `${TERMS_NAME}, tarayıcıda aç` });
    expect(open).toHaveTextContent(T.openInBrowser);
    expect(server.requests.length).toBe(before);
    await fireEvent.press(open);
    expect(openURL).toHaveBeenCalledWith(TERMS_URL);
    openURL.mockRestore();
  });

  it('iPhone: Google bileşenleri bölümü yok (aynı dosya ios olarak birleştirilince)', async () => {
    setLicenseSourceForTests(() =>
      Promise.resolve(withNativeLicenses(licenseData, NATIVE_GOOGLE, 'ios')),
    );
    await openLicenses();
    expect(screen.queryByTestId('licenses-google')).toBeNull();
    expect(screen.queryByText(T.sectionGoogle)).toBeNull();
  });

  it('bağlantı yokken içerik tam; şeritte yalnız "Bağlantı yok."', async () => {
    await openLicenses();
    await act(async () => {
      onlineManager.setOnline(false);
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('offline-banner')).toBeTruthy());
    expect(screen.getByTestId('offline-banner')).toHaveProp('accessibilityLabel', 'Bağlantı yok.');
    expect(screen.getByTestId('licenses-components')).toBeTruthy();
  });
});

// G3 gardırop ekranları uçtan uca (expo-router test yardımcısı): G-01 ızgara, kota, boş ve dolu
// hâl, yüklenemeyen kartın onaysız "Kaldır"ı; G-08 kirli anahtarı, silme onayı, görünüm seçimi;
// G-06 etiketleme; G-04 kuyruğu durduran kutular.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { onlineManager } from '@tanstack/react-query';
import * as ImagePicker from 'expo-image-picker';
import { act, fireEvent, screen, waitFor, within } from 'expo-router/testing-library';
import { appQueryClient } from '../src/query/queryClient';
import { UPLOAD_QUEUE_STORAGE_KEY } from '../src/upload/engine';
import { uploadQueue } from '../src/upload/queue';
import type { QueueEntry, StoredQueue } from '../src/upload/types';
import { applyItemUpdate, findCachedItem } from '../src/wardrobe/hooks';
import { WARDROBE_TEXTS } from '../src/wardrobe/texts';
import { USER_ID, renderApp, resetApp, seedSession } from './appHarness';
import { fileSet, jsonResponse } from './helpers';
import { itemId, makeItem, media, startServer, uploadId } from './wardrobeFixtures';

/** `hold`: küçültme hiç bitmez (G-04 "hazırlanıyor" hâli); değilse çözülemez (dosya düşer). */
const mockManipulator = { hold: false };
jest.mock('expo-image-manipulator', () => ({
  SaveFormat: { JPEG: 'jpeg' },
  ImageManipulator: {
    manipulate: () => ({
      renderAsync: () =>
        mockManipulator.hold
          ? new Promise<never>(() => undefined)
          : Promise.reject(new Error('çözülemedi')),
    }),
  },
}));

beforeEach(async () => {
  await resetApp();
});

afterEach(() => {
  mockManipulator.hold = false;
  appQueryClient.clear();
});

async function openWardrobe() {
  seedSession();
  await renderApp('/gardirop');
  await waitFor(() => expect(screen.getByRole('header', { name: 'Gardırobum' })).toBeTruthy());
}

describe('G-01 gardırop', () => {
  it('kota satırı, parça kartları ve etiket bekleyen kutusu', async () => {
    startServer([makeItem(1), makeItem(2, { isTagged: false, category: null })], {
      total: 212,
      untagged: 14,
    });
    await openWardrobe();
    await waitFor(() =>
      expect(screen.getByTestId('wardrobe-quota')).toHaveTextContent('212 / 300 parça'),
    );
    expect(screen.getByText('14 parça etiket bekliyor')).toBeTruthy();
    expect(screen.getByTestId(`card-${itemId(1)}`)).toBeTruthy();
    expect(screen.getByLabelText('Parça, Kırmızı, Etiket bekliyor')).toBeTruthy();
  });

  it('boş gardırop: "Gardırobun boş" + "Gardırobunu yükle"', async () => {
    startServer([], { total: 0 });
    await openWardrobe();
    await waitFor(() => expect(screen.getByTestId('wardrobe-empty')).toBeTruthy());
    expect(screen.getByText('Gardırobun boş')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Gardırobunu yükle' })).toBeTruthy();
  });

  it('300 kotası dolu: kutu görünür, "Kıyafet ekle" galeriyi açmaz', async () => {
    startServer([makeItem(1)], { total: 300 });
    await openWardrobe();
    await waitFor(() => expect(screen.getByTestId('wardrobe-full')).toBeTruthy());
    expect(
      screen.getByText(
        'Gardırobun dolu (300 parça). Yeni eklemek için kullanmadığın parçaları sil.',
      ),
    ).toBeTruthy();
    await fireEvent.press(screen.getByTestId('add-clothes'));
    expect(ImagePicker.launchImageLibraryAsync).not.toHaveBeenCalled();
  });

  it('yer varken "Kıyafet ekle" galeri seçicisini açar (en çok 50, çoklu)', async () => {
    startServer([makeItem(1)], { total: 10 });
    await openWardrobe();
    await waitFor(() =>
      expect(screen.getByTestId('wardrobe-quota')).toHaveTextContent('10 / 300 parça'),
    );
    await fireEvent.press(screen.getByTestId('add-clothes'));
    expect(ImagePicker.launchImageLibraryAsync).toHaveBeenCalledWith(
      expect.objectContaining({ allowsMultipleSelection: true, selectionLimit: 50 }),
    );
  });

  it('yüklenemeyen kart (fotoğraf telefonda yok): yalnız "Kaldır", onaysız DELETE; 404 de başarı', async () => {
    const failed = makeItem(3, {
      status: 'FAILED',
      photo: null,
      cleanupStatus: null,
      activeView: null,
    });
    const server = startServer([makeItem(1), failed]);
    server.override = (request, path) =>
      request.method === 'DELETE' && path === `/wardrobe/items/${failed.id}`
        ? jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'Bulunamadı.' } })
        : null;
    await openWardrobe();
    await waitFor(() => expect(screen.getByTestId(`card-remove-${failed.id}`)).toBeTruthy());
    expect(screen.queryByTestId(`card-retry-${failed.id}`)).toBeNull();
    server.items = server.items.filter((i) => i.id !== failed.id);
    await fireEvent.press(screen.getByTestId(`card-remove-${failed.id}`));
    await waitFor(() =>
      expect(
        server.requests.some(
          (r) => r.method === 'DELETE' && r.url.endsWith(`/wardrobe/items/${failed.id}`),
        ),
      ).toBe(true),
    );
    // Onay penceresi yok; liste yenilenince kart kalkar.
    expect(screen.queryByText('Parça silinsin mi?')).toBeNull();
    await waitFor(() => expect(screen.queryByTestId(`card-${failed.id}`)).toBeNull());
  });
});

describe('G-01 sonraki sayfa', () => {
  it('sayfa yoldayken kaydedilen parça düzenlemesi, sayfa gelince geri dönmez', async () => {
    const server = startServer([makeItem(1), makeItem(2)]);
    let release: () => void = () => undefined;
    server.override = (_request, path) => {
      if (!path.startsWith('/wardrobe/items?')) return null;
      if (!path.includes('cursor=c2')) {
        return jsonResponse(200, { items: [makeItem(1)], nextCursor: 'c2' });
      }
      // `mockFetch` sözü bekler; sahte sunucunun türü yalnız eşzamanlı yanıt tanımlar.
      return new Promise<Response>((resolve) => {
        release = () => resolve(jsonResponse(200, { items: [makeItem(2)], nextCursor: null }));
      }) as unknown as Response;
    };
    await openWardrobe();
    await waitFor(() => expect(screen.getByTestId(`card-${itemId(1)}`)).toBeTruthy());
    await fireEvent(screen.getByTestId(`card-${itemId(1)}`), 'onEndReached');
    await waitFor(() =>
      expect(server.requests.some((r) => r.url.includes('cursor=c2'))).toBe(true),
    );
    await act(async () => applyItemUpdate(appQueryClient, makeItem(1, { isDirty: true })));
    await act(async () => release());
    await waitFor(() => expect(screen.getByTestId(`card-${itemId(2)}`)).toBeTruthy());
    expect(findCachedItem(appQueryClient, itemId(1))?.isDirty).toBe(true);
  });
});

describe('G-08 parça ayrıntısı', () => {
  async function openDetail(item = makeItem(1)) {
    const server = startServer([item]);
    seedSession();
    await renderApp(`/parca/${item.id}`);
    await waitFor(() =>
      expect(screen.getByRole('header', { name: 'Parça ayrıntısı' })).toBeTruthy(),
    );
    return server;
  }

  it('Kirli anahtarı tek dokunuşla kaydedilir (PATCH isDirty)', async () => {
    const server = await openDetail();
    await waitFor(() =>
      expect(screen.getByTestId('dirty-state')).toHaveTextContent('Şu an temiz.'),
    );
    await act(async () => {
      await fireEvent(screen.getByTestId('dirty-switch'), 'valueChange', true);
    });
    await waitFor(() =>
      expect(screen.getByTestId('dirty-state')).toHaveTextContent('Kirli. Önerilere girmez.'),
    );
    const patch = server.requests.find((r) => r.method === 'PATCH');
    expect(JSON.parse(patch?.body ?? '{}')).toEqual({ isDirty: true });
  });

  it('Kirli anahtarı bağlantı yokken eski hâline döner + "Bağlantı yok." + "Tekrar dene"', async () => {
    const server = await openDetail();
    await waitFor(() =>
      expect(screen.getByTestId('dirty-state')).toHaveTextContent('Şu an temiz.'),
    );
    server.override = (request) => {
      if (request.method === 'PATCH') throw new TypeError('Network request failed');
      return null;
    };
    await act(async () => {
      await fireEvent(screen.getByTestId('dirty-switch'), 'valueChange', true);
    });
    await waitFor(() => expect(screen.getByTestId('dirty-error')).toBeTruthy());
    expect(within(screen.getByTestId('dirty-error')).getByText('Bağlantı yok.')).toBeTruthy();
    expect(screen.getByTestId('dirty-state')).toHaveTextContent('Şu an temiz.');
    server.override = () => null;
    await fireEvent.press(
      within(screen.getByTestId('dirty-error')).getByRole('button', { name: 'Tekrar dene' }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('dirty-state')).toHaveTextContent('Kirli. Önerilere girmez.'),
    );
  });

  it('⋯ Sil: hazır parçada paylaşım cümleli onay; onaylanınca DELETE ve "Parça silindi."', async () => {
    const server = await openDetail();
    await fireEvent.press(await screen.findByTestId('detail-more'));
    await fireEvent.press(screen.getByTestId('menu-delete'));
    await waitFor(() => expect(screen.getByText('Parça silinsin mi?')).toBeTruthy());
    expect(
      screen.getByText(
        'Fotoğrafı ve paylaşımlarındaki küçük görseli silinir. Paylaşımlarının fotoğrafları kalır. Bu işlem geri alınamaz.',
      ),
    ).toBeTruthy();
    // Vazgeç silmez.
    expect(server.requests.some((r) => r.method === 'DELETE')).toBe(false);
    await fireEvent.press(screen.getByTestId('delete-dialog-confirm'));
    await waitFor(() =>
      expect(server.requests.some((r) => r.method === 'DELETE' && r.url.endsWith(itemId(1)))).toBe(
        true,
      ),
    );
  });

  it('işleniyor parçada kısa onay (paylaşım cümlesi yok)', async () => {
    await openDetail(
      makeItem(1, { status: 'PROCESSING', photo: null, cleanupStatus: null, activeView: null }),
    );
    await waitFor(() => expect(screen.getAllByText('İşleniyor').length).toBeGreaterThan(0));
    await fireEvent.press(screen.getByTestId('detail-more'));
    await fireEvent.press(screen.getByTestId('menu-delete'));
    await waitFor(() =>
      expect(screen.getByText('Fotoğrafı silinir. Bu işlem geri alınamaz.')).toBeTruthy(),
    );
    expect(screen.queryByText(/Paylaşımlarının fotoğrafları kalır/)).toBeNull();
  });

  it('silme bağlantı yokken pencere açık kalır, "Bağlantı yok."', async () => {
    const server = await openDetail();
    server.override = (request) => {
      if (request.method === 'DELETE') throw new TypeError('Network request failed');
      return null;
    };
    await fireEvent.press(await screen.findByTestId('detail-more'));
    await fireEvent.press(screen.getByTestId('menu-delete'));
    await fireEvent.press(await screen.findByTestId('delete-dialog-confirm'));
    await waitFor(() => expect(screen.getByTestId('delete-dialog-error')).toBeTruthy());
    expect(screen.getByText('Parça silinsin mi?')).toBeTruthy();
  });

  it('"Orijinal fotoğrafı kullan" yalnız hazır + kesik görüntü varken; onaysız PATCH preferredView', async () => {
    const server = await openDetail(
      makeItem(1, { cleanupStatus: 'DONE', cutout: media(99), activeView: 'CUTOUT' }),
    );
    await fireEvent.press(await screen.findByRole('button', { name: 'Orijinal fotoğrafı kullan' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Temizlenmiş hâlini kullan' })).toBeTruthy(),
    );
    expect(screen.getByText('Avatarda kart olarak görünür.')).toBeTruthy();
    const patch = server.requests.find((r) => r.method === 'PATCH');
    expect(JSON.parse(patch?.body ?? '{}')).toEqual({ preferredView: 'ORIGINAL' });
  });

  it('kesik görüntü yoksa (temizleniyor / temizlenemedi) seçim düğmesi yok; temizlenemedi kutusu', async () => {
    await openDetail(makeItem(1, { cleanupStatus: 'FAILED' }));
    await waitFor(() => expect(screen.getByTestId('cleanup-failed')).toBeTruthy());
    expect(screen.queryByTestId('view-choice')).toBeNull();
  });

  it('etiket bekleyen parça: kutu, "Seçilmedi" satırları ve "Etiketle"', async () => {
    await openDetail(makeItem(1, { isTagged: false, category: null, colors: [], seasons: [] }));
    await waitFor(() => expect(screen.getByTestId('untagged-box')).toBeTruthy());
    expect(screen.getAllByText('Seçilmedi')).toHaveLength(3);
    expect(screen.getByText('Her aktiviteye uygun')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Etiketle' })).toBeTruthy();
  });

  it('yüklenemedi (fotoğraf telefonda yok): anahtar/etiket/⋯ yok, yalnız "Kaldır"', async () => {
    await openDetail(
      makeItem(1, { status: 'FAILED', photo: null, cleanupStatus: null, activeView: null }),
    );
    await waitFor(() => expect(screen.getByTestId('detail-failed')).toBeTruthy());
    expect(screen.getByText('Yüklenemedi. Fotoğraf bu telefonda yok.')).toBeTruthy();
    expect(screen.queryByTestId('detail-retry')).toBeNull();
    expect(screen.queryByTestId('dirty-switch')).toBeNull();
    expect(screen.queryByTestId('detail-more')).toBeNull();
  });

  it('başka cihazdan silinen parça: "Bulunamadı." + "Gardıroba dön"', async () => {
    startServer([]);
    seedSession();
    await renderApp(`/parca/${itemId(5)}`);
    await waitFor(() => expect(screen.getByTestId('detail-not-found')).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Gardıroba dön' })).toBeTruthy();
  });
});

describe('G-06 etiketleme', () => {
  it('zorunlular eksikken "Kaydet" pasif ve neden yazılı; önerilen renk seçili gelir', async () => {
    const item = makeItem(1, {
      isTagged: false,
      category: null,
      colors: [],
      seasons: [],
      suggestedColor: 'NAVY',
    });
    const server = startServer([item]);
    seedSession();
    await renderApp(`/etiketleme?id=${item.id}`);
    await waitFor(() =>
      expect(screen.getByRole('header', { name: 'Etiketleri düzenle' })).toBeTruthy(),
    );
    expect(await screen.findByTestId('tag-reason')).toHaveTextContent(
      'Kaydetmek için kategori ve mevsim seç.',
    );
    expect(screen.getByTestId('tag-save')).toBeDisabled();
    expect(screen.getByTestId('tag-color-NAVY')).toBeSelected();

    await fireEvent.press(screen.getByTestId('tag-category-TOP'));
    await fireEvent.press(screen.getByTestId('tag-season-WINTER'));
    expect(screen.queryByTestId('tag-reason')).toBeNull();
    await fireEvent.press(screen.getByTestId('tag-save'));
    await waitFor(() => expect(server.requests.some((r) => r.method === 'PATCH')).toBe(true));
    const patch = server.requests.find((r) => r.method === 'PATCH');
    expect(JSON.parse(patch?.body ?? '{}')).toEqual({
      category: 'TOP',
      colors: ['NAVY'],
      seasons: ['WINTER'],
      activities: [],
    });
  });

  it('sıra modu: "3 / n", Atla ve Kaydet ve sonraki; bitince özet', async () => {
    const items = [1, 2].map((n) =>
      makeItem(n, {
        isTagged: false,
        category: null,
        colors: [],
        seasons: [],
        suggestedColor: 'RED',
      }),
    );
    startServer(items);
    seedSession();
    await renderApp('/etiketleme');
    await waitFor(() => expect(screen.getByTestId('tag-progress')).toHaveTextContent('1 / 2'));
    await fireEvent.press(screen.getByTestId('tag-skip'));
    await waitFor(() => expect(screen.getByTestId('tag-progress')).toHaveTextContent('2 / 2'));
    await fireEvent.press(screen.getByTestId('tag-category-BOTTOM'));
    await fireEvent.press(screen.getByTestId('tag-season-SUMMER'));
    await fireEvent.press(screen.getByTestId('tag-save'));
    await waitFor(() => expect(screen.getByTestId('tagging-done')).toBeTruthy());
    expect(
      screen.getByText(
        '1 parça etiketlendi. 1 parça hâlâ etiket bekliyor; gardıroptan istediğin zaman etiketleyebilirsin.',
      ),
    ).toBeTruthy();
    expect(screen.getByTestId('tag-skipped')).toBeTruthy();
  });
});

describe('G-04 yükleme kuyruğu (kalıcı kuyruktan)', () => {
  function entry(n: number, overrides: Partial<QueueEntry> = {}): QueueEntry {
    return {
      id: uploadId(n),
      batchId: uploadId(1),
      fileName: `IMG_20${n}.jpg`,
      fileUri: `file:///doc/kombin-uploads/${uploadId(n)}.jpg`,
      sourceHash: String(n).padStart(64, '0'),
      state: 'failed',
      serverItemId: null,
      failure: 'retry',
      waitReason: null,
      duplicateChecked: true,
      createdAt: Date.now(),
      ...overrides,
    };
  }

  async function seedQueue(data: Partial<StoredQueue['data']>, owner = USER_ID) {
    const record: StoredQueue = {
      version: 1,
      owner,
      data: {
        entries: [],
        rejected: [],
        stop: null,
        progress: { total: 0, uploaded: 0 },
        fullRejected: [],
        batchLimitNotice: false,
        unseenFailures: false,
        ...data,
      },
    };
    for (const e of record.data.entries) if (e.fileUri) fileSet().add(e.fileUri);
    await AsyncStorage.setItem(UPLOAD_QUEUE_STORAGE_KEY, JSON.stringify(record));
  }

  it('günlük sınır: kutu, pasif "Tümünü tekrar dene" + neden satırı, "Kaldır" açık ve onaysız', async () => {
    await seedQueue({
      entries: [entry(1), entry(2)],
      stop: { code: 'UPLOAD_FAILURE_LIMIT', reopenAt: Date.now() + 3_600_000 },
      progress: { total: 5, uploaded: 3 },
    });
    startServer([]);
    seedSession();
    await renderApp('/yukleme');
    await waitFor(() => expect(screen.getByTestId('stop-failure-limit')).toBeTruthy());
    expect(
      screen.getByText('Son yüklemelerin işlenemedi. Bir süre sonra tekrar dene.'),
    ).toBeTruthy();
    expect(screen.getByTestId('retry-all')).toBeDisabled();
    expect(screen.getByTestId('retry-reason')).toHaveTextContent(
      /Tekrar deneme .*saat \d\d:\d\d olunca açılır\./,
    );
    expect(screen.getByTestId(`retry-${uploadId(1)}`)).toBeDisabled();
    expect(screen.getByTestId('upload-progress')).toHaveTextContent('3 / 5 yüklendi');

    await fireEvent.press(screen.getByTestId(`remove-${uploadId(1)}`));
    await waitFor(() => expect(screen.queryByTestId(`row-${uploadId(1)}`)).toBeNull());
    expect(fileSet().has(entry(1).fileUri!)).toBe(false);
  });

  it('Kaldır sunucu hatasında genel metin, bağlantı yokken "Bağlantı yok." gösterir; satır kalır', async () => {
    await seedQueue({
      entries: [entry(1, { serverItemId: itemId(1) })],
      progress: { total: 1, uploaded: 0 },
    });
    const server = startServer([]);
    server.override = (request) =>
      request.method === 'DELETE'
        ? jsonResponse(500, {
            error: { code: 'INTERNAL_ERROR', message: 'Bir şeyler ters gitti.' },
          })
        : null;
    seedSession();
    await renderApp('/yukleme');
    await fireEvent.press(await screen.findByTestId(`remove-${uploadId(1)}`));
    const box = await screen.findByTestId(`remove-error-${uploadId(1)}`);
    expect(box).not.toHaveTextContent('Bağlantı yok.', { exact: false });
    expect(box).toHaveTextContent(WARDROBE_TEXTS.error, { exact: false });
    expect(screen.getByTestId(`row-${uploadId(1)}`)).toBeTruthy();

    server.override = (request) => {
      if (request.method === 'DELETE') throw new TypeError('Network request failed');
      return null;
    };
    await fireEvent.press(screen.getByTestId(`remove-${uploadId(1)}`));
    await waitFor(() =>
      expect(screen.getByTestId(`remove-error-${uploadId(1)}`)).toHaveTextContent('Bağlantı yok.', {
        exact: false,
      }),
    );
  });

  it('gardırop dolu durması: "Gardırobun dolu" satırları ve kaç tanesinin eklenmediği', async () => {
    await seedQueue({
      entries: [entry(1, { failure: 'full' }), entry(2, { failure: 'full' })],
      stop: { code: 'WARDROBE_FULL' },
      progress: { total: 4, uploaded: 2 },
    });
    startServer([], { total: 300 });
    seedSession();
    await renderApp('/yukleme');
    await waitFor(() => expect(screen.getByTestId('stop-full')).toBeTruthy());
    expect(screen.getByTestId('stop-full')).toHaveTextContent(/2 fotoğraf eklenmedi\./);
    expect(screen.getAllByText('Gardırobun dolu')).toHaveLength(2);
    expect(screen.getByTestId('retry-reason')).toHaveTextContent(
      'Parça silip yer açınca tekrar deneyebilirsin.',
    );
  });

  it('A23: "bağlantı gelince denetlenecek" yalnız bağlantı yokken yazar', async () => {
    startServer([]);
    seedSession();
    await renderApp('/yukleme');
    await waitFor(() => expect(screen.getByTestId('upload-empty')).toBeTruthy());
    const { id, fileName, fileUri, sourceHash } = entry(1);
    fileSet().add(fileUri!);
    await act(async () => {
      onlineManager.setOnline(false);
      uploadQueue.enqueue([{ id, fileName, fileUri: fileUri!, sourceHash }], {
        duplicateChecked: false,
        waitMs: 60_000,
      });
    });
    const row = () => screen.getByTestId(`row-${id}`);
    const pendingText = 'Gardırobunda olup olmadığı bağlantı gelince denetlenecek.';
    expect(within(row()).getByText(`${pendingText} Sırada`)).toBeTruthy();
    await act(async () => {
      onlineManager.setOnline(true);
    });
    expect(uploadQueue.entryForUpload(id)).toMatchObject({
      state: 'queued',
      duplicateChecked: false,
    });
    expect(within(row()).getByText('Sırada')).toBeTruthy();
    expect(screen.queryByText(pendingText, { exact: false })).toBeNull();
  });

  it('eklenmeyen dosyalar (413/422) adıyla; yeniden deneme yok', async () => {
    await seedQueue({
      rejected: [
        {
          id: uploadId(9),
          fileName: 'IMG_2060.jpg',
          reason: 'Fotoğraf çok büyük, başka bir fotoğraf seç.',
        },
      ],
      progress: { total: 1, uploaded: 1 },
    });
    startServer([]);
    seedSession();
    await renderApp('/yukleme');
    await waitFor(() => expect(screen.getByTestId(`rejected-${uploadId(9)}`)).toBeTruthy());
    expect(screen.getByText('IMG_2060.jpg')).toBeTruthy();
    expect(screen.getByText('Fotoğraf çok büyük, başka bir fotoğraf seç.')).toBeTruthy();
    expect(screen.queryByTestId(`retry-${uploadId(9)}`)).toBeNull();
  });
});

describe('G-04 bekleme ve boş hâl metinleri (Y1j)', () => {
  it('kuyruk boşken: "Yüklenmeyi bekleyen fotoğraf yok."', async () => {
    startServer([]);
    seedSession();
    await renderApp('/yukleme');
    await waitFor(() => expect(screen.getByTestId('upload-empty')).toBeTruthy());
    expect(
      within(screen.getByTestId('upload-empty')).getByText('Yüklenmeyi bekleyen fotoğraf yok.'),
    ).toBeTruthy();
  });

  it('seçilen fotoğraflar hazırlanırken: "Fotoğraflar hazırlanıyor…"', async () => {
    // Küçültme bitmez: ekran hazırlama hâlinde kalır.
    mockManipulator.hold = true;
    jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce({
      canceled: false,
      assets: [
        {
          uri: 'file:///cache/ImagePicker/secim-1.jpg',
          fileName: 'IMG_3001.jpg',
          fileSize: 2048,
          mimeType: 'image/jpeg',
          width: 3000,
          height: 4000,
        },
      ],
    });
    startServer([makeItem(1)], { total: 10 });
    await openWardrobe();
    await waitFor(() =>
      expect(screen.getByTestId('wardrobe-quota')).toHaveTextContent('10 / 300 parça'),
    );
    await fireEvent.press(screen.getByTestId('add-clothes'));
    await waitFor(() => expect(screen.getByTestId('upload-preparing')).toBeTruthy());
    expect(
      within(screen.getByTestId('upload-preparing')).getByText('Fotoğraflar hazırlanıyor…'),
    ).toBeTruthy();
    // Ekrandan çıkınca hazırlama iptal olur (sonraki testlere taşmaz).
    await fireEvent.press(screen.getByLabelText('Geri'));
    await waitFor(() => expect(screen.queryByTestId('upload-preparing')).toBeNull());
  });
});

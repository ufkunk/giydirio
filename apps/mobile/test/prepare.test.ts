// Seçimin hazırlanması (upload/prepare.ts; Kugisaki M3a Ö-2, K-2, K-4): seçicinin önbelleğe yazdığı
// orijinaller (EXIF/GPS) hazırlama bitince silinir, bir dosyadaki hata yalnız o dosyayı düşürür,
// kuyruk kopyaları iOS'ta yedeğe girmeyen önbellekte, Android'de belgeler klasöründedir; çıkış
// temizleyicisi iki klasörü ve ara klasörleri boşaltır.
import { Platform } from 'react-native';
import {
  deleteAllUploadFiles,
  discardPickedAssets,
  legacyUploadDirectoryFor,
  listUploadFiles,
  locateUploadFile,
  prepareSelection,
  uploadDirectory,
  uploadDirectoryFor,
  type PickedAsset,
} from '../src/upload/prepare';
import { UPLOAD_TEXTS } from '../src/wardrobe/texts';
import { fileSet } from './helpers';

const mockState = { saved: 0, failingUris: new Set<string>() };
const failingUris = mockState.failingUris;

jest.mock('expo-image-manipulator', () => ({
  SaveFormat: { JPEG: 'jpeg' },
  ImageManipulator: {
    manipulate: (uri: string) => ({
      renderAsync: () => {
        if (mockState.failingUris.has(uri)) return Promise.reject(new Error('çözülemedi'));
        return Promise.resolve({
          width: 1600,
          height: 1200,
          saveAsync: () => {
            mockState.saved += 1;
            const out = `file:///cache/ImageManipulator/out-${mockState.saved}.jpg`;
            (jest.requireMock('expo-file-system') as { __files: Set<string> }).__files.add(out);
            return Promise.resolve({ uri: out });
          },
        });
      },
    }),
  },
}));

function picked(name: string): PickedAsset {
  const uri = `file:///cache/ImagePicker/${name}`;
  fileSet().add(uri);
  return { uri, fileName: name, fileSize: 1024, mimeType: 'image/jpeg' };
}

beforeEach(() => {
  fileSet().clear();
  failingUris.clear();
});

describe('prepareSelection', () => {
  afterEach(() => jest.restoreAllMocks());

  it('seçici kopyaları (orijinaller) hazırlama bitince silinir; iOS kuyruk kopyası önbellek klasöründe', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    const assets = [picked('a.jpg'), picked('c.jpg')];
    const result = await prepareSelection(assets);
    expect(result.photos).toHaveLength(2);
    for (const asset of assets) expect(fileSet().has(asset.uri)).toBe(false);
    for (const photo of result.photos) {
      expect(photo.fileUri.startsWith('file:///cache/kombin-uploads/')).toBe(true);
      expect(fileSet().has(photo.fileUri)).toBe(true);
    }
  });

  it('özet okunamayan veya çözülemeyen dosya yalnız kendisini düşürür; kopyası yine silinir', async () => {
    const broken = picked('bozuk.jpg');
    const undecodable = picked('d.jpg');
    failingUris.add(undecodable.uri);
    const good = picked('e.jpg');
    const result = await prepareSelection([broken, undecodable, good]);
    expect(result.photos.map((p) => p.fileName)).toEqual(['e.jpg']);
    expect(result.rejected).toEqual([
      expect.objectContaining({ fileName: 'bozuk.jpg', reason: UPLOAD_TEXTS.unsupported }),
      expect.objectContaining({ fileName: 'd.jpg', reason: UPLOAD_TEXTS.unsupported }),
    ]);
    for (const asset of [broken, undecodable, good]) expect(fileSet().has(asset.uri)).toBe(false);
  });

  it('galerideki (önbellek dışı) dosyaya asla dokunulmaz', async () => {
    const gallery = 'file:///storage/DCIM/IMG_1.jpg';
    fileSet().add(gallery);
    await prepareSelection([
      { uri: gallery, fileName: 'IMG_1.jpg', fileSize: 1, mimeType: 'image/jpeg' },
    ]);
    expect(fileSet().has(gallery)).toBe(true);
    discardPickedAssets([{ uri: gallery, fileName: null, fileSize: null, mimeType: null }]);
    expect(fileSet().has(gallery)).toBe(true);
  });

  it('kullanılmayan seçim (× ile kapatıldı) seçici kopyalarını siler', () => {
    const asset = picked('f.jpg');
    discardPickedAssets([asset]);
    expect(fileSet().has(asset.uri)).toBe(false);
  });
});

describe('platforma göre kuyruk klasörü (Kugisaki 2. tur madde 2)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('iOS: kopyalar önbellekte (yedeğe girmez); öbür klasör belgeler', () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    expect(uploadDirectory().uri).toBe('file:///cache/kombin-uploads');
    expect(legacyUploadDirectoryFor('ios').uri).toBe('file:///doc/kombin-uploads');
  });

  it('Android: kopyalar belgelerde ("Önbelleği temizle" silmez); öbür klasör önbellek', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    expect(uploadDirectory().uri).toBe('file:///doc/kombin-uploads');
    expect(legacyUploadDirectoryFor('android').uri).toBe('file:///cache/kombin-uploads');
    const result = await prepareSelection([picked('g.jpg')]);
    expect(result.photos[0]?.fileUri.startsWith('file:///doc/kombin-uploads/')).toBe(true);
  });

  it.each(['ios', 'android'] as const)(
    '%s: kopya adından bulunur: önce bu platformun klasörü, sonra öbür klasör (A24)',
    (os) => {
      jest.replaceProperty(Platform, 'OS', os);
      const current = `${uploadDirectoryFor(os).uri}/a.jpg`;
      const legacy = `${legacyUploadDirectoryFor(os).uri}/a.jpg`;
      expect(locateUploadFile('a.jpg')).toBe(current);
      fileSet().add(legacy);
      expect(locateUploadFile('a.jpg')).toBe(legacy);
      fileSet().add(current);
      expect(locateUploadFile('a.jpg')).toBe(current);
    },
  );

  it.each(['ios', 'android'] as const)(
    '%s: listeleme iki klasörü de verir, çıkış ikisini de boşaltır',
    (os) => {
      jest.replaceProperty(Platform, 'OS', os);
      const current = `${uploadDirectoryFor(os).uri}/yeni.jpg`;
      const legacy = `${legacyUploadDirectoryFor(os).uri}/eski.jpg`;
      fileSet().add(current);
      fileSet().add(legacy);
      expect(listUploadFiles().sort()).toEqual([current, legacy].sort());
      deleteAllUploadFiles();
      expect(fileSet().size).toBe(0);
    },
  );
});

describe('deleteAllUploadFiles (çıkış / kullanıcı değişimi)', () => {
  it('kuyruk kopyalarını, seçici ve küçültme ara klasörlerini boşaltır', () => {
    for (const uri of [
      'file:///cache/kombin-uploads/x.jpg',
      'file:///cache/ImagePicker/y.jpg',
      'file:///cache/ImageManipulator/z.jpg',
      'file:///doc/kombin-uploads/eski.jpg',
    ]) {
      fileSet().add(uri);
    }
    fileSet().add('file:///cache/baska/kalir.jpg');
    deleteAllUploadFiles();
    expect([...fileSet()]).toEqual(['file:///cache/baska/kalir.jpg']);
  });
});

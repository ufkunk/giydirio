import { describe, expect, it } from 'vitest';
import {
  MASKS,
  maskMessage,
  maskScreen,
  maskStack,
  maskVersion,
} from '../src/client-errors/mask.ts';
import { maskClientError } from '../src/client-errors/store.ts';

const TOKEN = 'q3Xv9_Lr2mT8bN4kP0sW6yZ1cF5hJ7dA2eG9uI3oK8l'; // 43 karakter base64url

describe('istemci hata kaydı maskeleme (17.1, mimari 8.4)', () => {
  it('e-posta → [e-posta]', () => {
    expect(maskMessage('Gönderilemedi: ayse.k+test@ornek.com.tr adresine')).toBe(
      `Gönderilemedi: ${MASKS.email} adresine`,
    );
  });

  it('UUID → [kimlik] (büyük/küçük harf)', () => {
    expect(maskMessage('parça 3F2504E0-4F89-41D3-9A0C-0305E82C3301 yok')).toBe(
      `parça ${MASKS.id} yok`,
    );
  });

  it('mesajda 4+ rakam → [sayı]; 3 rakam kalır', () => {
    expect(maskMessage('kod 482913 tel 05321234567 hata 500')).toBe(
      `kod ${MASKS.number} tel ${MASKS.number} hata 500`,
    );
  });

  it('yığında :satır:sütun korunur, diğer 6+ rakam → [sayı], 5 rakam kalır', () => {
    const stack =
      'at render (app/feed.tsx:120:14)\nat x (index.bundle:1:2345678)\ncode=123456 id=12345';
    expect(maskStack(stack)).toBe(
      `at render (app/feed.tsx:120:14)\nat x (index.bundle:1:2345678)\ncode=${MASKS.number} id=12345`,
    );
  });

  it('24+ karakterlik base64/hex → [gizli]; dosya yolları korunur', () => {
    expect(maskMessage(`jeton ${TOKEN} bitti`)).toBe(`jeton ${MASKS.secret} bitti`);
    expect(maskStack('deadbeefcafebabe0123456789abcdef')).toBe(MASKS.secret);
    const path =
      'at node_modules/react-native/Libraries/Renderer/implementations/ReactFabric-dev.js:10:2';
    expect(maskStack(path)).toBe(path);
  });

  it('Bearer … → Bearer [gizli]', () => {
    expect(maskMessage(`Authorization: Bearer ${TOKEN}`)).toBe(`Authorization: ${MASKS.bearer}`);
    expect(maskMessage('bearer kisa')).toBe(MASKS.bearer);
  });

  it('maskeleme metni uzatırsa sınırda kırpılır (code point)', () => {
    const many = Array.from({ length: 100 }, () => 'a@b.co').join(' ');
    expect(Array.from(maskMessage(many)).length).toBeLessThanOrEqual(500);
  });

  it('ekran adı kurala uyan harflerle maskelenir', () => {
    expect(maskScreen('wardrobe/3f2504e0-4f89-41d3-9a0c-0305e82c3301')).toBe('wardrobe/kimlik');
    expect(maskScreen('feed/index')).toBe('feed/index');
    expect(maskScreen('order/123456')).toBe('order/sayi');
  });

  it('sürüm alanında numaralar korunur, e-posta maskelenir', () => {
    expect(maskVersion('iOS 17.5 (21F79)', 32)).toBe('iOS 17.5 (21F79)');
    expect(maskVersion('x@y.com', 32)).toBe(MASKS.email);
  });

  it('özet maskelenmiş mesaj + yığından çıkar: farklı jetonlu aynı hata aynı özeti verir', () => {
    const base = { appVersion: '1.0.3', osVersion: 'iOS 17.5', screen: 'feed/index' };
    const a = maskClientError({ ...base, message: `Bearer ${TOKEN}` });
    const b = maskClientError({ ...base, message: 'Bearer başka-bir-jeton' });
    expect(Buffer.from(a.fingerprint).equals(Buffer.from(b.fingerprint))).toBe(true);
    expect(a.fingerprint).toHaveLength(32);
    expect(a.stack).toBe('');
  });

  it('kontrol karakterleri ve eşsiz vekil yarımları U+FFFD olur; uzunluk değişmez (Ö2)', () => {
    expect(maskMessage('a\u0000b\u001Fc\u007Fd\u0085e\ud800')).toBe('a�b�c�d�e�');
    // Mesaj ve yığında satır sonu ve sekme kalır, sürüm alanında kalmaz.
    expect(maskStack('at a (x.ts:1:2)\r\n\tat b\u0000')).toBe('at a (x.ts:1:2)\r\n\tat b�');
    expect(maskVersion('17.5\n\u0000', 32)).toBe('17.5��');
    // Geçerli vekil çifti (emoji) korunur.
    expect(maskMessage('hata \u{1F600}')).toBe('hata \u{1F600}');
    const long = '\u0000'.repeat(500);
    expect(Array.from(maskMessage(long))).toHaveLength(500);
  });
});

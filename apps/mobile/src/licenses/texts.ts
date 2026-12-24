// Y-09 / Y-10 metinleri (g6-lisans-1, -2, -360; requirements KOMBIN-YASAL-06; karar 44 ile onaylı).
// Genel hata metni contract `INTERNAL_ERROR` iletisidir. Maketlerde olmayanlar Y1j ile onaylıdır.
import { ERROR_CODES } from '@kombin/contract';

export const LICENSE_TEXTS = {
  title: 'Açık kaynak lisansları',
  intro: 'Aşağıdaki açık kaynak bileşenleri kullanıyoruz. Ayrıntı için birine dokun.',
  sectionModel: 'ARKA PLAN TEMİZLEME MODELİ',
  sectionComponents: 'KÜTÜPHANELER VE DİĞER BİLEŞENLER',
  /** Karar 55 (S-260; g6-lisans-1, -2, -360; onay S-262'de bekliyor): yalnız Android. */
  sectionGoogle: 'GOOGLE BİLEŞENLERİ',
  googleNote: "Bu bileşenler açık kaynak değildir; Google'ın şartlarıyla kullanılır.",
  terms: 'ŞARTLAR',
  openInBrowser: 'Tarayıcıda aç',
  /** Ekran okuyucu: "Android Software Development Kit License, tarayıcıda aç" (bağlantı). */
  openInBrowserLabel: (terms: string) => `${terms}, tarayıcıda aç`,
  /** "Sürüm 5.62.0 · MIT". */
  versionLine: (version: string, license: string) => `Sürüm ${version} · ${license}`,
  /** Ekran okuyucu: "react-native, sürüm 0.76.3, MIT". */
  rowLabel: (name: string, version: string, license: string) =>
    `${name}, sürüm ${version}, ${license}`,
  copyright: 'TELİF BİLDİRİMİ',
  notice: 'NOTICE METNİ',
  licenseText: 'LİSANS METNİ',
  loading: 'Lisanslar yükleniyor',
  error: ERROR_CODES.INTERNAL_ERROR.message,
  retry: 'Tekrar dene',
  /** Y-10 anahtarı listede yok (eski bağlantı); maketlerde yok. */
  notFound: 'Bu bileşen listede bulunamadı.',
  backToList: 'Listeye dön',
} as const;

// S-05, S-06, S-07 metinleri (g2-hesap-10, -11; `_kaynak/g2.mjs`; KOMBIN-YASAL-01 rev. 16.1,
// KOMBIN-BILDIRIM-01 rev. 16.4, sözleşme bölüm 3). Maketlerde taslak olan metinler requirements
// "Ek: Onaylı arayüz metinleri (Y1j)" ile onaylıdır.
import { ERROR_CODES, type AcceptanceDocument } from '@kombin/contract';

export const LEGAL_DOC_TITLES: Record<AcceptanceDocument, string> = {
  TERMS_OF_USE: 'Kullanıcı sözleşmesi',
  COMMUNITY_GUIDELINES: 'Topluluk kuralları',
};

export const A = {
  // S-05
  legalUpdateTitle: 'Sözleşmeleri onayla',
  legalUpdateBody: ERROR_CODES.LEGAL_ACCEPTANCE_REQUIRED.message,
  legalFirstTitle: "Giydirio'ya hoş geldin",
  legalFirstBody:
    'Devam etmek için Kullanıcı sözleşmesini ve Topluluk kurallarını kabul etmelisin.',
  /** g2-hesap-10: "Sürüm 2 · okumak için dokun". */
  docVersion: (version: number) => `Sürüm ${version} · okumak için dokun`,
  /** `meta` henüz yokken sürüm yazılmaz. */
  docOpen: 'Okumak için dokun',
  legalVersionMismatch: ERROR_CODES.LEGAL_VERSION_MISMATCH.message,
  acceptButton: 'Kabul et ve devam et',
  /** M2a "Gönderiliyor" ile aynı. */
  acceptBusy: 'Gönderiliyor',
  signOut: 'Çıkış yap',
  deleteAccount: 'Hesabımı sil',

  // S-06
  suspendedTitle: ERROR_CODES.ACCOUNT_SUSPENDED.message,
  /** g2-hesap-10. */
  suspendedBody: 'Bir yanlışlık olduğunu düşünüyorsan bize yaz.',
  /** g2-hesap-10. */
  supportLabel: 'Destek',
  suspendedSignOut: 'Çıkış',

  // S-07
  removedTitle: (count: number) =>
    count > 1 ? 'Paylaşımların kaldırıldı' : 'Paylaşımın kaldırıldı',
  removedBody: (count: number) =>
    count > 1
      ? `${count} paylaşımın topluluk kurallarına aykırı bulunduğu için kaldırıldı.`
      : 'Paylaşımın topluluk kurallarına aykırı bulunduğu için kaldırıldı.',
  guidelines: 'Topluluk kuralları',
  ok: 'Tamam',
} as const;

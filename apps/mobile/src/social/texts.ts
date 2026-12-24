// G5 arkadaşlar ve bildirim metinleri (P-20, P-21, P-22, P-40, zil ve sekme rozetleri). Kaynak:
// onaylı maketler g5-paylasim-8, -9, -10, -13 ve requirements KOMBIN-ARKADAS-01..04,
// KOMBIN-BILDIRIM-01 (karar 37 ile gereksinime alınan metinler). Hata metinleri contract
// `ERROR_CODES`'tandır. Maketlerde olmayanlar Y1j ile onaylıdır.
import { ERROR_CODES } from '@kombin/contract';

/** Sayı rozeti: 100 ve üstünde "99+" (README 6.6, sözleşme 6.8). */
export function badgeLabel(count: number): string {
  return count >= 100 ? '99+' : String(count);
}

export const FRIENDS_TEXTS = {
  title: 'Arkadaşlar',
  searchPlaceholder: 'Kullanıcı adıyla ara',
  friendsTab: 'Arkadaşlarım',
  requestsTab: 'İstekler',
  pendingLabel: (count: number) => `${count} bekleyen istek`,
  emptyTitle: 'Henüz arkadaşın yok',
  emptyBody: 'Arkadaşlarını kullanıcı adıyla arayıp istek gönderebilirsin.',
  searchFriends: 'Arkadaş ara',
  noRequests: 'Bekleyen istek yok',
  accept: 'Kabul et',
  reject: 'Reddet',
  friends: 'Arkadaşsınız',
  addFriend: 'Arkadaş ekle',
  requestSent: 'İstek gönderildi',
  requestSentLabel: 'İstek gönderildi. Geri çekmek için dokun',
  /** Ekran okuyucu ipucu; satırın adı zaten "{ad}, @{kullanıcı adı}" (Y1j). */
  openProfile: 'Profili açar',
  offline: 'Bağlantı yok.',
  retry: 'Tekrar dene',
  error: 'Bir şeyler ters gitti, tekrar dene.',
  loading: 'Yükleniyor',
  notPending: ERROR_CODES.REQUEST_NOT_PENDING.message,
  notFound: ERROR_CODES.NOT_FOUND.message,
  alreadyFriends: ERROR_CODES.ALREADY_FRIENDS.message,
  requestLimit: ERROR_CODES.FRIEND_REQUEST_LIMIT.message,
} as const;

export const SEARCH_TEXTS = {
  placeholder: 'Kullanıcı adıyla ara',
  cancel: 'Vazgeç',
  clear: 'Aramayı temizle',
  hint: 'Aramak için kullanıcı adının en az 3 harfini yaz.',
  noResultTitle: 'Kullanıcı bulunamadı',
  noResultBody: 'Kullanıcı adını kontrol et. Görünen adla arama yapılmaz.',
  searching: 'Aranıyor…',
  results: 'Arama sonuçları',
} as const;

export const PROFILE_TEXTS = {
  more: 'Daha fazla',
  back: 'Geri',
  friendsOnly: ERROR_CODES.NOT_FRIENDS.message,
  noSharesTitle: 'Henüz paylaşımı yok',
  notFoundTitle: ERROR_CODES.NOT_FOUND.message,
  notFoundBody: 'Bu hesap artık görüntülenemiyor.',
  unfriend: 'Arkadaşlıktan çıkar',
  unfriendTitle: 'Arkadaşlıktan çıkar?',
  unfriendBody: (name: string) =>
    `${name} ile birbirinizin paylaşımlarını artık göremezsiniz. Ona bildirim gitmez.`,
  unfriendConfirm: 'Çıkar',
  cancel: 'Vazgeç',
  openShare: 'Paylaşımı aç',
} as const;

export const NOTIFICATION_TEXTS = {
  title: 'Bildirimler',
  bell: 'Bildirimler',
  bellLabel: (count: number) =>
    count > 0 ? `Bildirimler, ${badgeLabel(count)} okunmamış` : 'Bildirimler',
  emptyTitle: 'Bildirimin yok',
  emptyBody: 'Beğeniler, arkadaşlarının yeni paylaşımları ve kabul edilen istekler burada görünür.',
  isNew: 'Yeni',
  liked: ' kombinini beğendi',
  likersOne: (a: string) => a,
  likersTwo: (a: string, b: string) => `${a} ve ${b}`,
  likersMany: (a: string, others: number) => `${a} ve ${others} kişi`,
  newSharePrefix: 'Arkadaşın ',
  newShareSuffix: ' yeni bir kombin paylaştı',
  acceptedSuffix: ' arkadaşlık isteğini kabul etti, artık arkadaşsınız',
  removed: 'Paylaşımın topluluk kurallarına aykırı bulunduğu için kaldırıldı.',
  offline: 'Bağlantı yok.',
  error: 'Bir şeyler ters gitti, tekrar dene.',
  retry: 'Tekrar dene',
  loading: 'Yükleniyor',
} as const;

// K7 sözleşme şemaları (7, 12.3-12.6, 13, 14, 15.2-15.4): istek doğrulaması ve yanıtların `strict`
// olması (başkasına dönen yanıtta e-posta veya fazla alan şemada reddedilir).
import { describe, expect, it } from 'vitest';
import {
  createShareFieldsSchema,
  friendRequestResponseSchema,
  notificationSchema,
  notificationsReadRequestSchema,
  shareItemIdsSchema,
  userProfileResponseSchema,
  userSearchQuerySchema,
} from '../src/index.ts';

const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

const UUID = '3b2f6c1e-8a51-4c6f-9d0e-2a7b5f4c1d90';
const UUID2 = '9c2f6c1e-8a51-4c6f-9d0e-2a7b5f4c1d91';
const TS = '2026-12-09T08:15:30.123Z';
const USER = { id: UUID, username: 'ali_k', displayName: 'Ali K.' };
const MEDIA = { mediaId: UUID, width: 1080, height: 1350, sizes: ['small', 'large'] };

describe('7.1 arama sorgusu', () => {
  it('3-20 karakter', () => {
    expect(ok(userSearchQuerySchema, { q: 'ali' })).toBe(true);
    expect(ok(userSearchQuerySchema, { q: 'al' })).toBe(false);
    expect(ok(userSearchQuerySchema, { q: 'a'.repeat(21) })).toBe(false);
  });
});

describe('7.2 profil yanıtı strict', () => {
  it('e-posta veya arkadaş sayısı eklenirse reddedilir', () => {
    const base = { user: USER, relationship: { status: 'NONE', requestId: null }, isMe: false };
    expect(ok(userProfileResponseSchema, base)).toBe(true);
    expect(ok(userProfileResponseSchema, { ...base, friendCount: 3 })).toBe(false);
    expect(ok(userProfileResponseSchema, { ...base, user: { ...USER, email: 'a@b.c' } })).toBe(
      false,
    );
  });
});

describe('7.8 istek yanıtı', () => {
  it('üç sonuç türü', () => {
    const request = { id: UUID, createdAt: TS };
    expect(ok(friendRequestResponseSchema, { result: 'REQUEST_SENT', request })).toBe(true);
    expect(ok(friendRequestResponseSchema, { result: 'ALREADY_SENT', request })).toBe(true);
    expect(ok(friendRequestResponseSchema, { result: 'BECAME_FRIENDS', friend: USER })).toBe(true);
    expect(ok(friendRequestResponseSchema, { result: 'BECAME_FRIENDS', request })).toBe(false);
  });
});

describe('12.3 metin parçaları', () => {
  it('itemIds JSON dizi, en çok 10, yinelenmez; caption isteğe bağlı', () => {
    const parsed = createShareFieldsSchema.parse({ wearLogId: UUID, itemIds: `["${UUID2}"]` });
    expect(parsed.itemIds).toEqual([UUID2]);
    expect(ok(createShareFieldsSchema, { wearLogId: UUID, itemIds: '[]', caption: '' })).toBe(true);
    expect(ok(createShareFieldsSchema, { wearLogId: UUID, itemIds: 'değil' })).toBe(false);
    expect(ok(createShareFieldsSchema, { wearLogId: UUID, itemIds: `["${UUID}","${UUID}"]` })).toBe(
      false,
    );
    expect(ok(createShareFieldsSchema, { wearLogId: UUID })).toBe(false);
    expect(
      ok(
        shareItemIdsSchema,
        Array.from({ length: 11 }, () => UUID),
      ),
    ).toBe(false);
    expect(ok(shareItemIdsSchema, ['x'])).toBe(false);
  });
});

describe('14 bildirimler', () => {
  it('türe göre alanlar; SHARE_LIKE en az 1 en çok 2 son beğenen', () => {
    const base = { id: UUID, sortAt: TS, read: false };
    const share = { id: UUID, thumbnail: MEDIA };
    expect(
      ok(notificationSchema, {
        ...base,
        type: 'SHARE_LIKE',
        share,
        likers: { count: 3, recent: [USER, USER] },
      }),
    ).toBe(true);
    expect(
      ok(notificationSchema, {
        ...base,
        type: 'SHARE_LIKE',
        share,
        likers: { count: 1, recent: [] },
      }),
    ).toBe(false);
    expect(ok(notificationSchema, { ...base, type: 'FRIEND_REQUEST_ACCEPTED', actor: USER })).toBe(
      true,
    );
    expect(ok(notificationSchema, { ...base, type: 'SHARE_REMOVED' })).toBe(true);
    expect(ok(notificationSchema, { ...base, type: 'SHARE_REMOVED', actor: USER })).toBe(false);
  });

  it('14.2: 1-100 kimlik veya all: true', () => {
    expect(ok(notificationsReadRequestSchema, { ids: [UUID] })).toBe(true);
    expect(ok(notificationsReadRequestSchema, { ids: [] })).toBe(false);
    expect(
      ok(notificationsReadRequestSchema, { ids: Array.from({ length: 101 }, () => UUID) }),
    ).toBe(false);
    expect(ok(notificationsReadRequestSchema, { all: true })).toBe(true);
    expect(ok(notificationsReadRequestSchema, { all: false })).toBe(false);
  });
});

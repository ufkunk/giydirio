// K7 kişiler uçları gerçek Postgres ile: 6.8 rozetler, 7.1-7.11 arama, profil, arkadaşlık ve istekler,
// 15.2-15.4 engelleme. Odak: yetki, engelin iki yönlü etkisi, askıdaki kullanıcı ve e-postanın hiçbir
// yanıtta görünmemesi.
import {
  acceptFriendRequestResponseSchema,
  badgesResponseSchema,
  blockResponseSchema,
  blocksResponseSchema,
  friendRequestResponseSchema,
  friendsResponseSchema,
  incomingRequestsResponseSchema,
  meResponseSchema,
  outgoingRequestsResponseSchema,
  userProfileResponseSchema,
  userSearchResponseSchema,
} from '@kombin/contract';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/db.ts';
import { DAY_MS, HOUR_MS } from '../src/lib/clock.ts';
import { RateLimiter } from '../src/rate-limit/limiter.ts';
import { RULES } from '../src/rate-limit/rules.ts';
import { PgRateLimitStore } from '../src/rate-limit/store.ts';
import { buildAuthApp, registerAndVerify, type AuthHarness } from './auth-helpers.ts';
import {
  FakeClock,
  K7_TABLES,
  TEST_CONFIG,
  createTestPrisma,
  describeDb,
  truncate,
} from './helpers.ts';
import { request } from './wardrobe-helpers.ts';

const NOW = new Date('2026-12-15T09:10:00.000Z');

type User = { token: string; userId: string; email: string; username: string };

/** Yanıt gövdesinde hiçbir kullanıcının e-postası yok. */
function expectNoEmail(res: LightMyRequestResponse, users: readonly User[]): void {
  for (const u of users) expect(res.body).not.toContain(u.email);
  expect(res.body).not.toMatch(/@ornek\.test/);
}

describeDb('arkadaşlık, arama, profil, engel ve rozetler (Postgres, K7)', () => {
  let prisma: PrismaClient;
  let h: AuthHarness;
  let me: User;
  let ali: User;
  let can: User;

  beforeAll(() => {
    prisma = createTestPrisma();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await truncate(prisma, K7_TABLES);
    h = await buildAuthApp(prisma, { clock: new FakeClock(NOW) });
    me = await registerAndVerify(h);
    ali = await registerAndVerify(h);
    can = await registerAndVerify(h);
  });
  afterEach(async () => {
    await h.app.close();
  });

  const all = () => [me, ali, can];

  const befriend = (a: string, b: string) =>
    prisma.$executeRaw`
      INSERT INTO friendships (user_low_id, user_high_id, created_at)
      VALUES (LEAST(${a}::uuid, ${b}::uuid), GREATEST(${a}::uuid, ${b}::uuid), ${NOW})`;
  const blockRow = (blocker: string, blocked: string) =>
    prisma.userBlock.create({ data: { blockerId: blocker, blockedId: blocked } });
  const suspend = (userId: string) =>
    prisma.$executeRaw`UPDATE users SET suspended_at = ${NOW} WHERE id = ${userId}::uuid`;
  const sendRequest = (from: User, to: User) =>
    request(h.app, 'POST', '/api/v1/friend-requests', from.token, { userId: to.userId });

  describe('kimlik doğrulama', () => {
    it.each([
      ['GET', '/api/v1/badges'],
      ['GET', '/api/v1/users/search?q=abc'],
      ['GET', '/api/v1/users/00000000-0000-4000-8000-000000000000'],
      ['GET', '/api/v1/users/00000000-0000-4000-8000-000000000000/shares'],
      ['GET', '/api/v1/friends'],
      ['DELETE', '/api/v1/friends/00000000-0000-4000-8000-000000000000'],
      ['GET', '/api/v1/friend-requests/incoming'],
      ['GET', '/api/v1/friend-requests/outgoing'],
      ['POST', '/api/v1/friend-requests'],
      ['DELETE', '/api/v1/friend-requests/00000000-0000-4000-8000-000000000000'],
      ['POST', '/api/v1/friend-requests/00000000-0000-4000-8000-000000000000/accept'],
      ['POST', '/api/v1/friend-requests/00000000-0000-4000-8000-000000000000/reject'],
      ['POST', '/api/v1/blocks'],
      ['DELETE', '/api/v1/blocks/00000000-0000-4000-8000-000000000000'],
      ['GET', '/api/v1/blocks'],
    ] as const)('%s %s jetonsuz 401', async (method, url) => {
      const res = await request(h.app, method, url, null);
      expect(res.statusCode).toBe(401);
    });

    it('"gövde yok" uçları dolu gövdeyi 400 ile reddeder, hiçbir şey yazılmaz (1.5)', async () => {
      const sent = await sendRequest(me, ali);
      expect(sent.statusCode, sent.body).toBe(201);
      const requestId = sent.json().request.id as string;
      const cases = [
        ['POST', `/api/v1/friend-requests/${requestId}/accept`, ali],
        ['POST', `/api/v1/friend-requests/${requestId}/reject`, ali],
        ['DELETE', `/api/v1/friend-requests/${requestId}`, me],
        ['DELETE', `/api/v1/friends/${ali.userId}`, me],
        ['DELETE', `/api/v1/blocks/${ali.userId}`, me],
        ['PUT', '/api/v1/shares/00000000-0000-4000-8000-000000000000/like', me],
        ['DELETE', '/api/v1/shares/00000000-0000-4000-8000-000000000000/like', me],
        ['DELETE', '/api/v1/shares/00000000-0000-4000-8000-000000000000', me],
      ] as const;
      for (const [method, url, who] of cases) {
        const res = await request(h.app, method, url, who.token, { x: 1 });
        expect(res.statusCode, `${method} ${url}`).toBe(400);
        expect(res.json().error.code).toBe('VALIDATION_ERROR');
      }
      // İstek hâlâ bekliyor; gövdesiz kabul çalışır.
      const accepted = await request(
        h.app,
        'POST',
        `/api/v1/friend-requests/${requestId}/accept`,
        ali.token,
      );
      expect(accepted.statusCode, accepted.body).toBe(200);
    });
  });

  // ---------------------------------------------------------------- 7.1
  describe('7.1 GET /users/search', () => {
    it('önekle bulur; kendisi, askıdaki ve engel ilişkisindeki çıkmaz; e-posta yok', async () => {
      const prefix = me.username.slice(0, 4).toLowerCase(); // `kul_` ortak önek
      const res = await request(h.app, 'GET', `/api/v1/users/search?q=${prefix}`, me.token);
      expect(res.statusCode, res.body).toBe(200);
      const body = userSearchResponseSchema.parse(res.json());
      const ids = body.items.map((i) => i.user.id);
      expect(ids).toContain(ali.userId);
      expect(ids).toContain(can.userId);
      expect(ids).not.toContain(me.userId);
      expect(body.items.find((i) => i.user.id === ali.userId)!.relationship).toEqual({
        status: 'NONE',
        requestId: null,
      });
      expectNoEmail(res, all());

      await blockRow(ali.userId, me.userId); // ali beni engelledi: bana görünmez
      await suspend(can.userId);
      const after = userSearchResponseSchema.parse(
        (await request(h.app, 'GET', `/api/v1/users/search?q=${prefix}`, me.token)).json(),
      );
      expect(after.items.map((i) => i.user.id)).not.toContain(ali.userId);
      expect(after.items.map((i) => i.user.id)).not.toContain(can.userId);
    });

    it('ilişki durumları; büyük harf duyarsız; geçersiz karakter boş; kısa sorgu 400', async () => {
      const sent = await sendRequest(me, ali);
      expect(sent.statusCode).toBe(201);
      const res = await request(
        h.app,
        'GET',
        `/api/v1/users/search?q=${ali.username.toUpperCase()}`,
        me.token,
      );
      const body = userSearchResponseSchema.parse(res.json());
      expect(body.items[0]!.relationship).toEqual({
        status: 'REQUEST_SENT',
        requestId: sent.json().request.id,
      });
      const theirs = userSearchResponseSchema.parse(
        (await request(h.app, 'GET', `/api/v1/users/search?q=${me.username}`, ali.token)).json(),
      );
      expect(theirs.items[0]!.relationship.status).toBe('REQUEST_RECEIVED');

      const odd = await request(h.app, 'GET', '/api/v1/users/search?q=a%C3%A7%C4%B1k', me.token);
      expect(odd.statusCode).toBe(200);
      expect(odd.json()).toEqual({ items: [] });
      const short = await request(h.app, 'GET', '/api/v1/users/search?q=ab', me.token);
      expect(short.statusCode).toBe(400);
    });
  });

  // ---------------------------------------------------------------- 7.2
  describe('7.2 GET /users/{id}', () => {
    it('kendisi isMe; başkası NONE; arkadaş sayısı ve e-posta dönmez', async () => {
      const self = await request(h.app, 'GET', `/api/v1/users/${me.userId}`, me.token);
      expect(userProfileResponseSchema.parse(self.json()).isMe).toBe(true);
      const other = await request(h.app, 'GET', `/api/v1/users/${ali.userId}`, me.token);
      expect(other.statusCode).toBe(200);
      const body = userProfileResponseSchema.parse(other.json()); // strict: fazla alan yok
      expect(body).toMatchObject({ isMe: false, relationship: { status: 'NONE' } });
      expectNoEmail(other, all());
    });

    it('engel (iki yön), askı, yok ve biçimsiz kimlik 404', async () => {
      await blockRow(me.userId, ali.userId);
      expect(
        (await request(h.app, 'GET', `/api/v1/users/${ali.userId}`, me.token)).statusCode,
      ).toBe(404);
      expect(
        (await request(h.app, 'GET', `/api/v1/users/${me.userId}`, ali.token)).statusCode,
      ).toBe(404);
      await suspend(can.userId);
      expect(
        (await request(h.app, 'GET', `/api/v1/users/${can.userId}`, me.token)).statusCode,
      ).toBe(404);
      expect(
        (
          await request(
            h.app,
            'GET',
            '/api/v1/users/00000000-0000-4000-8000-000000000000',
            me.token,
          )
        ).statusCode,
      ).toBe(404);
      expect((await request(h.app, 'GET', '/api/v1/users/xyz', me.token)).statusCode).toBe(404);
    });
  });

  // ---------------------------------------------------------------- 7.3
  describe('7.3 GET /users/{id}/shares', () => {
    it('arkadaş olmayan 403 NOT_FRIENDS; arkadaş ve kendisi 200; engelli 404', async () => {
      const stranger = await request(h.app, 'GET', `/api/v1/users/${ali.userId}/shares`, me.token);
      expect(stranger.statusCode).toBe(403);
      expect(stranger.json().error.code).toBe('NOT_FRIENDS');
      await befriend(me.userId, ali.userId);
      const friend = await request(h.app, 'GET', `/api/v1/users/${ali.userId}/shares`, me.token);
      expect(friend.statusCode).toBe(200);
      expect(friend.json()).toEqual({ items: [], nextCursor: null });
      expect(
        (await request(h.app, 'GET', `/api/v1/users/${me.userId}/shares`, me.token)).statusCode,
      ).toBe(200);
      await blockRow(ali.userId, me.userId);
      expect(
        (await request(h.app, 'GET', `/api/v1/users/${ali.userId}/shares`, me.token)).statusCode,
      ).toBe(404);
      const bad = await request(
        h.app,
        'GET',
        `/api/v1/users/${me.userId}/shares?cursor=bozuk!`,
        me.token,
      );
      expect(bad.json().error.code).toBe('INVALID_CURSOR');
    });
  });

  // ---------------------------------------------------------------- 7.8-7.11
  describe('7.8-7.11 arkadaşlık istekleri', () => {
    it('201 REQUEST_SENT, tekrar 200 ALREADY_SENT, karşı istek BECAME_FRIENDS + bildirim', async () => {
      const first = await sendRequest(me, ali);
      expect(first.statusCode, first.body).toBe(201);
      const sent = friendRequestResponseSchema.parse(first.json());
      expect(sent.result).toBe('REQUEST_SENT');
      const again = await sendRequest(me, ali);
      expect(again.statusCode).toBe(200);
      expect(again.json()).toMatchObject({ result: 'ALREADY_SENT' });

      const mutual = await sendRequest(ali, me);
      expect(mutual.statusCode).toBe(200);
      expect(friendRequestResponseSchema.parse(mutual.json())).toEqual({
        result: 'BECAME_FRIENDS',
        friend: { id: me.userId, username: me.username, displayName: 'Ayşe K.' },
      });
      expect(await prisma.friendship.count()).toBe(1);
      // Kabul eden ali; benim isteğim kabul edildi: bana FRIEND_REQUEST_ACCEPTED, aktör ali.
      const notes = await prisma.notification.findMany({ where: { recipientId: me.userId } });
      expect(notes).toMatchObject([{ type: 'FRIEND_REQUEST_ACCEPTED', actorId: ali.userId }]);
      expect((await sendRequest(me, ali)).json().error.code).toBe('ALREADY_FRIENDS');
    });

    it('kendine 422, yok/engelli/askıda 404, biçim 400', async () => {
      expect((await sendRequest(me, me)).json().error.code).toBe('CANNOT_TARGET_SELF');
      await blockRow(ali.userId, me.userId);
      expect((await sendRequest(me, ali)).statusCode).toBe(404);
      await suspend(can.userId);
      expect((await sendRequest(me, can)).statusCode).toBe(404);
      const bad = await request(h.app, 'POST', '/api/v1/friend-requests', me.token, {
        userId: 'x',
      });
      expect(bad.statusCode).toBe(400);
    });

    it('kayan 24 saatte 50 (geri çekilen dahil) → 429 FRIEND_REQUEST_LIMIT ve Retry-After', async () => {
      const first = new Date(NOW.getTime() - 20 * HOUR_MS);
      await prisma.$executeRaw`
        INSERT INTO friend_requests (sender_id, recipient_id, status, created_at, resolved_at)
        SELECT ${me.userId}::uuid, ${ali.userId}::uuid, 'WITHDRAWN',
               ${first}::timestamptz + (g || ' seconds')::interval, ${NOW}
          FROM generate_series(0, 49) g`;
      const res = await sendRequest(me, can);
      expect(res.statusCode).toBe(429);
      expect(res.json().error.code).toBe('FRIEND_REQUEST_LIMIT');
      expect(Number(res.headers['retry-after'])).toBe(4 * 3600);
      // 24 saat geçince düşer.
      h.clock.advance(4 * HOUR_MS + 1000);
      expect((await sendRequest(me, can)).statusCode).toBe(201);
    });

    it('gelen/giden listeler; askıdaki gönderen görünmez; e-posta yok', async () => {
      await sendRequest(ali, me);
      await sendRequest(can, me);
      await sendRequest(me, ali); // karşılıklı → arkadaş; gelen listeden düşer
      const incoming = await request(h.app, 'GET', '/api/v1/friend-requests/incoming', me.token);
      const body = incomingRequestsResponseSchema.parse(incoming.json());
      expect(body.items.map((i) => i.sender.id)).toEqual([can.userId]);
      expectNoEmail(incoming, all());
      const outgoing = outgoingRequestsResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/friend-requests/outgoing', can.token)).json(),
      );
      expect(outgoing.items.map((i) => i.recipient.id)).toEqual([me.userId]);
      await suspend(can.userId);
      const after = incomingRequestsResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/friend-requests/incoming', me.token)).json(),
      );
      expect(after.items).toEqual([]);
    });

    it('geri çekme: yalnız gönderen, ikinci kez 409', async () => {
      const id = (await sendRequest(me, ali)).json().request.id as string;
      const url = `/api/v1/friend-requests/${id}`;
      expect((await request(h.app, 'DELETE', url, ali.token)).statusCode).toBe(404);
      expect((await request(h.app, 'DELETE', url, me.token)).statusCode).toBe(204);
      const again = await request(h.app, 'DELETE', url, me.token);
      expect(again.json().error.code).toBe('REQUEST_NOT_PENDING');
    });

    it('kabul: yalnız alıcı; FRIEND_REQUEST_ACCEPTED gönderene; tekrar 409; askıdaki gönderen 404', async () => {
      const id = (await sendRequest(me, ali)).json().request.id as string;
      const url = `/api/v1/friend-requests/${id}/accept`;
      expect((await request(h.app, 'POST', url, me.token)).statusCode).toBe(404);
      expect((await request(h.app, 'POST', url, can.token)).statusCode).toBe(404);
      const ok = await request(h.app, 'POST', url, ali.token);
      expect(ok.statusCode, ok.body).toBe(200);
      expect(acceptFriendRequestResponseSchema.parse(ok.json()).friend.id).toBe(me.userId);
      expect(
        await prisma.notification.count({
          where: { recipientId: me.userId, type: 'FRIEND_REQUEST_ACCEPTED', actorId: ali.userId },
        }),
      ).toBe(1);
      expect((await request(h.app, 'POST', url, ali.token)).json().error.code).toBe(
        'REQUEST_NOT_PENDING',
      );

      const id2 = (await sendRequest(can, ali)).json().request.id as string;
      await suspend(can.userId);
      expect(
        (await request(h.app, 'POST', `/api/v1/friend-requests/${id2}/accept`, ali.token))
          .statusCode,
      ).toBe(404);
    });

    it('ret 204, gönderene bildirim yok; giden listeden düşer', async () => {
      const id = (await sendRequest(me, ali)).json().request.id as string;
      const res = await request(h.app, 'POST', `/api/v1/friend-requests/${id}/reject`, ali.token);
      expect(res.statusCode).toBe(204);
      expect(await prisma.notification.count()).toBe(0);
      const out = outgoingRequestsResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/friend-requests/outgoing', me.token)).json(),
      );
      expect(out.items).toEqual([]);
      expect(
        (await request(h.app, 'POST', `/api/v1/friend-requests/${id}/reject`, ali.token)).json()
          .error.code,
      ).toBe('REQUEST_NOT_PENDING');
    });
  });

  // ---------------------------------------------------------------- 7.4 / 7.5
  describe('7.4 / 7.5 arkadaşlar', () => {
    it('Türkçe alfabetik sıra, sayfalama, askıdaki görünmez ve friendCount ile aynı küme', async () => {
      await prisma.user.update({ where: { id: ali.userId }, data: { displayName: 'Çağrı' } });
      await prisma.user.update({ where: { id: can.userId }, data: { displayName: 'Cem' } });
      const dilek = await registerAndVerify(h, { displayName: 'Dilek' });
      for (const u of [ali, can, dilek]) await befriend(me.userId, u.userId);

      const first = await request(h.app, 'GET', '/api/v1/friends?limit=2', me.token);
      const page1 = friendsResponseSchema.parse(first.json());
      expect(page1.items.map((i) => i.user.displayName)).toEqual(['Cem', 'Çağrı']);
      expectNoEmail(first, [...all(), dilek as User]);
      const page2 = friendsResponseSchema.parse(
        (
          await request(
            h.app,
            'GET',
            `/api/v1/friends?limit=2&cursor=${page1.nextCursor}`,
            me.token,
          )
        ).json(),
      );
      expect(page2.items.map((i) => i.user.displayName)).toEqual(['Dilek']);
      expect(page2.nextCursor).toBeNull();

      await suspend(can.userId);
      const list = friendsResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/friends', me.token)).json(),
      );
      const meBody = meResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/me', me.token)).json(),
      );
      expect(list.items).toHaveLength(2);
      expect(meBody.me.friendCount).toBe(list.items.length);
    });

    it('metin imlecinde kontrol karakteri veya eşsiz vekil 400 INVALID_CURSOR (500 değil)', async () => {
      await befriend(me.userId, ali.userId);
      await befriend(me.userId, can.userId);
      // Önek, sunucunun ürettiği imleçten okunur (sahte imleç yalnız anahtarda farklı olsun).
      const real = friendsResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/friends?limit=1', me.token)).json(),
      ).nextCursor!;
      const prefix = (
        JSON.parse(Buffer.from(real, 'base64url').toString('utf8')) as [string, string, string]
      )[0];
      const forgeWith = (key: string) =>
        Buffer.from(JSON.stringify([prefix, key, ali.userId]), 'utf8').toString('base64url');
      // Kontrol karakteri yokken sahte imleç geçerlidir (denetim yalnız kontrol karakterine bakar).
      expect(
        (await request(h.app, 'GET', `/api/v1/friends?cursor=${forgeWith('Ali')}`, me.token))
          .statusCode,
      ).toBe(200);
      for (const key of ['A\u0000li', 'Ali\u0007', '\u007f', 'A\u0085', 'A\ud800']) {
        const res = await request(
          h.app,
          'GET',
          `/api/v1/friends?cursor=${forgeWith(key)}`,
          me.token,
        );
        expect(res.statusCode, JSON.stringify(key)).toBe(400);
        expect(res.json().error.code).toBe('INVALID_CURSOR');
      }
    });

    it('arkadaşlıktan çıkarma 204; tekrar ve arkadaş olmayan 404', async () => {
      await befriend(me.userId, ali.userId);
      const url = `/api/v1/friends/${ali.userId}`;
      expect((await request(h.app, 'DELETE', url, me.token)).statusCode).toBe(204);
      expect(await prisma.friendship.count()).toBe(0);
      expect((await request(h.app, 'DELETE', url, me.token)).statusCode).toBe(404);
      expect((await request(h.app, 'DELETE', '/api/v1/friends/abc', me.token)).statusCode).toBe(
        404,
      );
    });
  });

  // ---------------------------------------------------------------- 15.2-15.4
  describe('15.2-15.4 engelleme', () => {
    it('201, tekrar 200; arkadaşlık silinir, bekleyen istekler CANCELLED; liste ve kaldırma', async () => {
      await befriend(me.userId, ali.userId);
      await sendRequest(can, me);
      await sendRequest(me, ali); // arkadaş: 409, satır yok
      const blocked = await request(h.app, 'POST', '/api/v1/blocks', me.token, {
        userId: ali.userId,
      });
      expect(blocked.statusCode, blocked.body).toBe(201);
      expect(blockResponseSchema.parse(blocked.json()).blocked.id).toBe(ali.userId);
      expect(
        (await request(h.app, 'POST', '/api/v1/blocks', me.token, { userId: ali.userId }))
          .statusCode,
      ).toBe(200);
      expect(await prisma.friendship.count()).toBe(0);

      await request(h.app, 'POST', '/api/v1/blocks', me.token, { userId: can.userId });
      const req = await prisma.friendRequest.findFirstOrThrow({ where: { senderId: can.userId } });
      expect(req.status).toBe('CANCELLED');

      const list = await request(h.app, 'GET', '/api/v1/blocks', me.token);
      const body = blocksResponseSchema.parse(list.json());
      expect(body.items.map((i) => i.user.id).sort()).toEqual([ali.userId, can.userId].sort());
      expectNoEmail(list, all());

      // Engellenen bana istek atamaz, beni aramada görmez.
      expect((await sendRequest(ali, me)).statusCode).toBe(404);
      expect(
        (await request(h.app, 'DELETE', `/api/v1/blocks/${ali.userId}`, me.token)).statusCode,
      ).toBe(204);
      expect(
        (await request(h.app, 'DELETE', `/api/v1/blocks/${ali.userId}`, me.token)).statusCode,
      ).toBe(204);
      // Arkadaşlık geri gelmez.
      expect(await prisma.friendship.count()).toBe(0);
    });

    it('kendine 422; yok 404; askıdaki engellenebilir', async () => {
      expect(
        (await request(h.app, 'POST', '/api/v1/blocks', me.token, { userId: me.userId })).json()
          .error.code,
      ).toBe('CANNOT_TARGET_SELF');
      expect(
        (
          await request(h.app, 'POST', '/api/v1/blocks', me.token, {
            userId: '00000000-0000-4000-8000-000000000000',
          })
        ).statusCode,
      ).toBe(404);
      await suspend(can.userId);
      expect(
        (await request(h.app, 'POST', '/api/v1/blocks', me.token, { userId: can.userId }))
          .statusCode,
      ).toBe(201);
    });
  });

  // ---------------------------------------------------------------- 6.8
  describe('6.8 GET /badges', () => {
    it('USER: openModerationCases null; bekleyen istek ve okunmamış bildirim sayıları', async () => {
      await sendRequest(ali, me);
      await sendRequest(can, me);
      await suspend(can.userId);
      // ali'nin isteğini kabul ettim → ali'ye FRIEND_REQUEST_ACCEPTED.
      const res = await request(h.app, 'GET', '/api/v1/badges', me.token);
      expect(badgesResponseSchema.parse(res.json())).toEqual({
        pendingFriendRequests: 1,
        unreadNotifications: 0,
        openModerationCases: null,
      });
      await sendRequest(me, ali);
      const ali1 = badgesResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/badges', ali.token)).json(),
      );
      expect(ali1.unreadNotifications).toBe(1);
      // Aktör (ben) aliyi engellersem bildirim ali'nin sayısından düşer (okuma anı süzgeci).
      await blockRow(me.userId, ali.userId);
      const ali2 = badgesResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/badges', ali.token)).json(),
      );
      expect(ali2.unreadNotifications).toBe(0);
    });

    it('moderatör: kendisi hakkındaki ve kendi şikayet ettiği kayıt sayılmaz; kapalı sayılmaz', async () => {
      await prisma.user.update({ where: { id: me.userId }, data: { role: 'MODERATOR' } });
      const open = (targetUserId: string, username: string) =>
        prisma.moderationCase.create({
          data: { targetType: 'USER', targetUserId, targetUsername: username },
        });
      await open(ali.userId, ali.username);
      const reported = await open(can.userId, can.username);
      await open(me.userId, me.username); // benim hakkımda
      await prisma.moderationCase.create({
        data: {
          targetType: 'USER',
          targetUserId: null,
          targetUsername: 'silinen',
          status: 'RESOLVED',
          outcome: 'DISMISSED',
          resolvedAt: NOW,
        },
      });
      const before = badgesResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/badges', me.token)).json(),
      );
      expect(before.openModerationCases).toBe(2);
      await prisma.report.create({
        data: {
          caseId: reported.id,
          targetType: 'USER',
          reporterId: me.userId,
          reason: 'HARASSMENT',
          friendRequests30d: 0,
        },
      });
      const after = badgesResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/badges', me.token)).json(),
      );
      expect(after.openModerationCases).toBe(1);
      // Rol düşünce sonraki çağrı null (rol her istekte veritabanından).
      await prisma.user.update({ where: { id: me.userId }, data: { role: 'USER' } });
      const user = badgesResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/badges', me.token)).json(),
      );
      expect(user.openModerationCases).toBeNull();
    });

    it('sahip hakkındaki kayıt yalnız sahibe; sahibin şikayeti başka moderatör yoksa sahibe (OWN_REPORT)', async () => {
      await prisma.user.update({ where: { id: me.userId }, data: { role: 'OWNER' } });
      const aboutOwner = await prisma.moderationCase.create({
        data: { targetType: 'USER', targetUserId: me.userId, targetUsername: me.username },
      });
      const ownReport = await prisma.moderationCase.create({
        data: { targetType: 'USER', targetUserId: can.userId, targetUsername: can.username },
      });
      await prisma.report.create({
        data: {
          caseId: ownReport.id,
          targetType: 'USER',
          reporterId: me.userId,
          reason: 'SPAM_OR_FAKE_ACCOUNT',
          friendRequests30d: 0,
        },
      });
      const owner = badgesResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/badges', me.token)).json(),
      );
      expect(owner.openModerationCases).toBe(2);
      await prisma.user.update({ where: { id: ali.userId }, data: { role: 'MODERATOR' } });
      const owner2 = badgesResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/badges', me.token)).json(),
      );
      expect(owner2.openModerationCases).toBe(1); // yalnız ABOUT_SELF
      const mod = badgesResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/badges', ali.token)).json(),
      );
      expect(mod.openModerationCases).toBe(1); // sahibin şikayeti; sahip hakkındaki değil
      expect(aboutOwner.id).toBeDefined();
    });

    it('6.8 ve 15.2: genel 600/dk dolunca 429 RATE_LIMITED + Retry-After (pencere sonuna kalan)', async () => {
      // Bu iki ucun kendi sayacı yok; 429'u oturumlu genel sayaç (1.9) verir, başlık orada konur.
      const limiter = new RateLimiter(new PgRateLimitStore(prisma), TEST_CONFIG.ipHmacKey, h.clock);
      const filled = await limiter.reserveAmount(
        RULES.userGeneralMin,
        me.userId,
        RULES.userGeneralMin.limit,
      );
      expect(filled.allowed).toBe(true);
      const cases = [
        await request(h.app, 'GET', '/api/v1/badges', me.token),
        await request(h.app, 'POST', '/api/v1/blocks', me.token, { userId: ali.userId }),
      ];
      for (const res of cases) {
        expect(res.statusCode, res.body).toBe(429);
        expect(res.json().error.code).toBe('RATE_LIMITED');
        // NOW = 09:10:00 → dakika penceresinin sonuna 60 sn.
        expect(res.headers['retry-after']).toBe('60');
        expect(res.json().error.details.retryAfterSeconds).toBe(60);
      }
      expect(await prisma.userBlock.count()).toBe(0);
    });

    it('okunmamış bildirim sayısı 100 ile sınırlı', async () => {
      await prisma.$executeRaw`
        INSERT INTO notifications (recipient_id, type, created_at, sort_at)
        SELECT ${me.userId}::uuid, 'SHARE_REMOVED', ${NOW}, ${NOW} FROM generate_series(1, 101)`;
      const res = badgesResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/badges', me.token)).json(),
      );
      expect(res.unreadNotifications).toBe(100);
      // 90 günden eski bildirim sayılmaz.
      const old = new Date(NOW.getTime() - 91 * DAY_MS);
      await prisma.$executeRaw`DELETE FROM notifications`;
      await prisma.$executeRaw`
        INSERT INTO notifications (recipient_id, type, created_at, sort_at)
        VALUES (${me.userId}::uuid, 'SHARE_REMOVED', ${old}, ${old})`;
      const later = badgesResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/badges', me.token)).json(),
      );
      expect(later.unreadNotifications).toBe(0);
    });
  });

  // ---------------------------------------------------------------- K7 inceleme K-3: yarışlar
  describe('eşzamanlılık (K-3)', () => {
    const ROUNDS = 8;
    const pairState = async (a: string, b: string) => ({
      friends: await prisma.friendship.count({
        where: {
          OR: [
            { userLowId: a, userHighId: b },
            { userLowId: b, userHighId: a },
          ],
        },
      }),
      pending: await prisma.friendRequest.count({
        where: {
          status: 'PENDING',
          OR: [
            { senderId: a, recipientId: b },
            { senderId: b, recipientId: a },
          ],
        },
      }),
      blocked: await prisma.userBlock.count({
        where: {
          OR: [
            { blockerId: a, blockedId: b },
            { blockerId: b, blockedId: a },
          ],
        },
      }),
    });
    const reset = async () => {
      await prisma.$executeRaw`DELETE FROM friendships`;
      await prisma.$executeRaw`DELETE FROM friend_requests`;
      await prisma.$executeRaw`DELETE FROM user_blocks`;
      await prisma.$executeRaw`DELETE FROM notifications`;
    };

    it('karşılıklı eşzamanlı istek: tek arkadaşlık, 500 yok, bekleyen istek kalmaz', async () => {
      for (let i = 0; i < ROUNDS; i++) {
        await reset();
        const [x, y] = await Promise.all([sendRequest(me, ali), sendRequest(ali, me)]);
        expect([x.statusCode, y.statusCode].sort()).toEqual([200, 201]);
        const results = [x.json().result, y.json().result].sort();
        expect(results).toEqual(['BECAME_FRIENDS', 'REQUEST_SENT']);
        expect(await pairState(me.userId, ali.userId)).toEqual({
          friends: 1,
          pending: 0,
          blocked: 0,
        });
        expect(
          await prisma.notification.count({ where: { type: 'FRIEND_REQUEST_ACCEPTED' } }),
        ).toBe(1);
      }
    });

    it('çift kabul: biri 200, öbürü 409; tek arkadaşlık, tek bildirim', async () => {
      for (let i = 0; i < ROUNDS; i++) {
        await reset();
        const id = (await sendRequest(me, ali)).json().request.id as string;
        const url = `/api/v1/friend-requests/${id}/accept`;
        const res = await Promise.all([
          request(h.app, 'POST', url, ali.token),
          request(h.app, 'POST', url, ali.token),
        ]);
        expect(res.map((r) => r.statusCode).sort()).toEqual([200, 409]);
        expect((await pairState(me.userId, ali.userId)).friends).toBe(1);
        expect(await prisma.notification.count()).toBe(1);
      }
    });

    it('engel ile gönderim/kabul yarışı: engel dururken ne bekleyen istek ne arkadaşlık kalır', async () => {
      for (let i = 0; i < ROUNDS; i++) {
        await reset();
        const [sent, blocked] = await Promise.all([
          sendRequest(me, ali),
          request(h.app, 'POST', '/api/v1/blocks', ali.token, { userId: me.userId }),
        ]);
        expect([201, 404]).toContain(sent.statusCode);
        expect(blocked.statusCode).toBe(201);
        expect(await pairState(me.userId, ali.userId)).toEqual({
          friends: 0,
          pending: 0,
          blocked: 1,
        });
      }
      for (let i = 0; i < ROUNDS; i++) {
        await reset();
        const id = (await sendRequest(me, ali)).json().request.id as string;
        const [accepted, blocked] = await Promise.all([
          request(h.app, 'POST', `/api/v1/friend-requests/${id}/accept`, ali.token),
          request(h.app, 'POST', '/api/v1/blocks', me.token, { userId: ali.userId }),
        ]);
        expect([200, 404, 409]).toContain(accepted.statusCode);
        expect(blocked.statusCode).toBe(201);
        expect(await pairState(me.userId, ali.userId)).toEqual({
          friends: 0,
          pending: 0,
          blocked: 1,
        });
      }
    });

    it('engel kilit altında yeniden denetlenir: engelli çifte gelen istek listesi ve rozet süzülür', async () => {
      // Engelden önce yazılmış (yarışta kalmış) bekleyen istek: gelen listede ve rozette görünmez,
      // kabulü 404 olur (ek güvence; normalde 15.2 bu satırı CANCELLED yapar).
      const id = (await sendRequest(me, ali)).json().request.id as string;
      await blockRow(ali.userId, me.userId);
      const incoming = incomingRequestsResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/friend-requests/incoming', ali.token)).json(),
      );
      expect(incoming.items).toEqual([]);
      const badges = badgesResponseSchema.parse(
        (await request(h.app, 'GET', '/api/v1/badges', ali.token)).json(),
      );
      expect(badges.pendingFriendRequests).toBe(0);
      const accept = await request(
        h.app,
        'POST',
        `/api/v1/friend-requests/${id}/accept`,
        ali.token,
      );
      expect(accept.statusCode).toBe(404);
      expect(await prisma.friendship.count()).toBe(0);
    });
  });
});

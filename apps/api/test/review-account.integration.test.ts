// K8b `create-review-account` (sözleşme 19.1, mimari 8.3; requirements KOMBIN-NFR-05 "Deneme hesabının
// içeriği", karar 49) gerçek Postgres ile: hesapla giriş yapılır, yasal kabul beklemez; 8 örnek parça
// (fotoğraf + kesik görüntü sunulur), arkadaş listesinde örnek arkadaşlar, akışta onların paylaşımları
// var; paylaşım şikayet edilir, sahibi engellenir. Örnek arkadaşlarla giriş yapılamaz; başka kişiler
// onları aramada, profilde ve istek ucunda göremez; deneme hesabı silinince onlar da silinir.
// Ad/e-posta çakışması (eşzamanlı dahil, çıkış 1) ve transaction ortasındaki hata hiçbir satır ve
// dosya bırakmaz.
import { mkdtempSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  displayNameSchema,
  feedResponseSchema,
  friendsResponseSchema,
  notificationsResponseSchema,
  wardrobeListResponseSchema,
} from '@kombin/contract';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { runCli } from '../src/cli/run.ts';
import type { Config } from '../src/config.ts';
import type { PrismaClient, Tx } from '../src/db.ts';
import { deleteAccountTx } from '../src/account/deletion.ts';
import { deleteOrphanSampleAccounts, runCleanupDaily } from '../src/jobs/cleanup-daily.ts';
import { createPasswordHasher } from '../src/lib/password.ts';
import { MediaStorage } from '../src/media/storage.ts';
import { buildAuthApp, post, registerAndVerify, type AuthHarness } from './auth-helpers.ts';
import {
  FAST_ARGON2,
  K8_TABLES,
  TEST_CONFIG,
  createTestPrisma,
  describeDb,
  truncate,
} from './helpers.ts';
import { request, silentLog } from './wardrobe-helpers.ts';

const AREAS = ['items', 'cutouts', 'shares', 'copies', 'tmp', 'uploads'] as const;
const passwords = createPasswordHasher(FAST_ARGON2);

describeDb('create-review-account (Postgres, K8b)', () => {
  let prisma: PrismaClient;
  let h: AuthHarness;
  let mediaDir: string;

  beforeAll(() => {
    prisma = createTestPrisma();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await truncate(prisma, K8_TABLES);
    mediaDir = mkdtempSync(path.join(tmpdir(), 'kombin-review-'));
    // API aynı medya klasörünü sunar (komut ve API aynı volume'ü görür).
    h = await buildAuthApp(prisma, { media: new MediaStorage(mediaDir) });
  });
  afterEach(async () => {
    await h.app.close();
  });

  function cli(args: string[], beforeCommit?: (tx: Tx) => Promise<void>) {
    const out: string[] = [];
    const err: string[] = [];
    const exit = runCli(['create-review-account', ...args], {
      io: { out: (l) => out.push(l), err: (l) => err.push(l) },
      loadConfig: () => ({ domain: 'kombin.test', mediaDir }) as Config,
      // Komut kendi istemcisini kapatır; testin istemcisi açık kalsın diye ayrı istemci.
      createPrisma: () => createTestPrisma(),
      passwords,
      ...(beforeCommit ? { reviewBeforeCommit: beforeCommit } : {}),
    });
    return { exit, out, err };
  }

  async function fileCounts(): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    for (const area of AREAS) {
      counts[area] = (await readdir(path.join(mediaDir, area)).catch(() => [])).length;
    }
    return counts;
  }

  async function rowCounts() {
    return {
      users: await prisma.user.count(),
      usernames: await prisma.username.count(),
      items: await prisma.wardrobeItem.count(),
      media: await prisma.mediaFile.count(),
      shares: await prisma.share.count(),
      friendships: await prisma.friendship.count(),
      notifications: await prisma.notification.count(),
    };
  }

  async function login(identifier: string, password: string) {
    return post(h.app, '/api/v1/auth/login', { identifier, password });
  }

  it('hesap + 8 parça + 2 örnek arkadaş ve paylaşımları; şikayet ve engelleme çalışır', async () => {
    const run = cli([]);
    expect(await run.exit).toBe(0);
    const password = run.out.find((l) => l.includes('Şifre:'))!.split('Şifre: ')[1]!;
    expect(password).toMatch(/^[A-Za-z0-9_-]{24}$/);
    const output = run.out.join('\n');
    expect(output).toContain('inceleme@kombin.test');
    expect(output).toContain('8 gardırop parçası, 2 örnek arkadaş');
    // Çıktıda yalnız deneme hesabının şifresi var: örnek arkadaşların e-postası/şifresi yazılmaz.
    expect(output).not.toContain('ornek.invalid');
    expect(run.out.filter((l) => l.includes('Şifre'))).toHaveLength(1);

    const res = await login('giydirio_inceleme', password);
    expect(res.statusCode, res.body).toBe(200);
    const token = res.json().token as string;
    const me = await request(h.app, 'GET', '/api/v1/me', token);
    expect(me.statusCode).toBe(200);
    expect(me.json().me.legal.pendingDocuments).toEqual([]);

    // Gardırop: 8 hazır, etiketli parça; fotoğraf ve kesik görüntü sunulur (oturumla).
    const list = wardrobeListResponseSchema.parse(
      (await request(h.app, 'GET', '/api/v1/wardrobe/items?limit=50', token)).json(),
    );
    expect(list.items).toHaveLength(8);
    for (const item of list.items) {
      expect(item).toMatchObject({
        status: 'READY',
        cleanupStatus: 'DONE',
        activeView: 'CUTOUT',
        isTagged: true,
      });
      for (const media of [item.photo!, item.cutout!]) {
        for (const size of ['small', 'large']) {
          const file = await request(h.app, 'GET', `/api/v1/media/${media.mediaId}/${size}`, token);
          expect(file.statusCode).toBe(200);
          expect(file.headers['content-type']).toBe('image/webp');
        }
      }
    }
    expect(
      (await request(h.app, 'GET', `/api/v1/media/${list.items[0]!.photo!.mediaId}/small`, null))
        .statusCode,
    ).toBe(401);

    // Arkadaşlar: 2 örnek arkadaş, adları ayırt edilebilir.
    const friends = friendsResponseSchema.parse(
      (await request(h.app, 'GET', '/api/v1/friends', token)).json(),
    );
    expect(friends.items).toHaveLength(2);
    for (const f of friends.items) {
      expect(f.user.displayName.startsWith('Örnek Arkadaş')).toBe(true);
      expect(f.user.username.startsWith('ornek_')).toBe(true);
      expect(displayNameSchema.safeParse(f.user.displayName).success).toBe(true);
    }

    // Akış: iki paylaşım, ikisi de örnek arkadaşlardan; fotoğraf sunulur. Bildirimler de var.
    const feed = feedResponseSchema.parse(
      (await request(h.app, 'GET', '/api/v1/feed', token)).json(),
    );
    expect(feed.items).toHaveLength(2);
    const friendIds = new Set(friends.items.map((f) => f.user.id));
    for (const share of feed.items) {
      expect(friendIds.has(share.author.id)).toBe(true);
      const photo = await request(
        h.app,
        'GET',
        `/api/v1/media/${share.photo!.mediaId}/large`,
        token,
      );
      expect(photo.statusCode).toBe(200);
    }
    const notifications = notificationsResponseSchema.parse(
      (await request(h.app, 'GET', '/api/v1/notifications', token)).json(),
    );
    expect(notifications.items.map((n) => n.type)).toEqual([
      'FRIEND_NEW_SHARE',
      'FRIEND_NEW_SHARE',
    ]);

    // Şikayet: paylaşım şikayet edilir ve şikayet edenden gizlenir.
    const [first, second] = feed.items;
    const report = await request(h.app, 'POST', '/api/v1/reports', token, {
      targetType: 'SHARE',
      shareId: first!.id,
      reason: 'HARASSMENT',
    });
    expect(report.statusCode, report.body).toBe(201);
    // Engelleme: öteki paylaşımın sahibi engellenir, arkadaşlık kalkar.
    const blocked = await request(h.app, 'POST', '/api/v1/blocks', token, {
      userId: second!.author.id,
    });
    expect(blocked.statusCode, blocked.body).toBe(201);
    const after = feedResponseSchema.parse(
      (await request(h.app, 'GET', '/api/v1/feed', token)).json(),
    );
    expect(after.items).toHaveLength(0);

    // Örnek arkadaşlarla giriş yapılamaz: şifreleri ayrı ayrı rastgele üretildi ve hiçbir yere
    // yazılmadı (özetleri deneme hesabınınkinden ve birbirinden farklı; deneme şifresi tutmaz).
    const reviewer = await prisma.user.findUniqueOrThrow({
      where: { usernameKey: 'giydirio_inceleme' },
      select: { passwordHash: true },
    });
    const samples = await prisma.user.findMany({
      where: { usernameKey: { startsWith: 'ornek_' } },
      select: { username: true, email: true, emailVerifiedAt: true, passwordHash: true },
    });
    expect(samples).toHaveLength(2);
    const hashes = new Set([reviewer.passwordHash, ...samples.map((s) => s.passwordHash)]);
    expect(hashes.size).toBe(3);
    for (const s of samples) {
      expect(s.email.endsWith('@ornek.invalid')).toBe(true);
      expect(s.emailVerifiedAt).not.toBeNull(); // saatlik temizlik doğrulanmamış hesap sanıp silmez
      expect(s.passwordHash).toMatch(/^\$argon2id\$/);
      expect(await passwords.verify(s.passwordHash, password)).toBe(false);
      expect(output).not.toContain(s.email);
      const attempt = await login(s.username, password);
      expect(attempt.statusCode).toBe(401);
      expect(attempt.json().error.code).toBe('INVALID_CREDENTIALS');
    }

    // Diskte yalnız kalıcı dosyalar: 8 × 2 parça medyası × 2 boyut + 2 paylaşım × 2 boyut.
    expect(await fileCounts()).toEqual({
      items: 16,
      cutouts: 16,
      shares: 4,
      copies: 0,
      tmp: 0,
      uploads: 0,
    });
  }, 60_000);

  async function createAndLogin(): Promise<{ token: string; password: string }> {
    const run = cli([]);
    expect(await run.exit).toBe(0);
    const password = run.out.find((l) => l.includes('Şifre:'))!.split('Şifre: ')[1]!;
    const res = await login('giydirio_inceleme', password);
    expect(res.statusCode, res.body).toBe(200);
    return { token: res.json().token as string, password };
  }

  const sampleIds = async () =>
    (
      await prisma.user.findMany({
        where: { email: { endsWith: '@ornek.invalid' } },
        select: { id: true },
        orderBy: { id: 'asc' },
      })
    ).map((u) => u.id);

  it('örnek hesaplar başkasına görünmez: arama, profil, profil ızgarası ve istek 404', async () => {
    const reviewer = await createAndLogin();
    const other = await registerAndVerify(h);
    const [sample] = await sampleIds();

    const search = await request(h.app, 'GET', '/api/v1/users/search?q=ornek', other.token);
    expect(search.statusCode).toBe(200);
    expect(search.json().items).toEqual([]);
    // Deneme hesabı da aramada görmez (zaten arkadaşı); arkadaş listesinde görür.
    const own = await request(h.app, 'GET', '/api/v1/users/search?q=ornek', reviewer.token);
    expect(own.json().items).toEqual([]);

    for (const url of [`/api/v1/users/${sample}`, `/api/v1/users/${sample}/shares`]) {
      const res = await request(h.app, 'GET', url, other.token);
      expect(res.statusCode, url).toBe(404);
    }
    const friendRequest = await request(h.app, 'POST', '/api/v1/friend-requests', other.token, {
      userId: sample,
    });
    expect(friendRequest.statusCode).toBe(404);
    expect(await prisma.friendRequest.count()).toBe(0);
    // 15.2 engelleme de 404 (karar 49: örnek hesap yalnız arkadaşına görünür); engel satırı yazılmaz.
    const strangerBlock = await request(h.app, 'POST', '/api/v1/blocks', other.token, {
      userId: sample,
    });
    expect(strangerBlock.statusCode).toBe(404);
    expect(await prisma.userBlock.count()).toBe(0);

    // Deneme hesabı (arkadaşı) profili ve ızgarayı görür.
    expect(
      (await request(h.app, 'GET', `/api/v1/users/${sample}`, reviewer.token)).statusCode,
    ).toBe(200);
    expect(
      (await request(h.app, 'GET', `/api/v1/users/${sample}/shares`, reviewer.token)).statusCode,
    ).toBe(200);
  }, 60_000);

  it('deneme hesabı silinince ona bağlı örnek arkadaşlar da silinir (engellenen dahil)', async () => {
    const reviewer = await createAndLogin();
    const [a, b] = await sampleIds();
    // Biri engellendi (arkadaşlık kalktı, bağ engel satırı); öteki arkadaş.
    expect(
      (await request(h.app, 'POST', '/api/v1/blocks', reviewer.token, { userId: b })).statusCode,
    ).toBe(201);
    const del = await request(h.app, 'POST', '/api/v1/me/account-deletion', reviewer.token, {
      password: reviewer.password,
      confirm: true,
    });
    expect(del.statusCode, del.body).toBe(204);
    expect(await prisma.user.count({ where: { id: { in: [a!, b!] } } })).toBe(0);
    expect(await rowCounts()).toMatchObject({
      users: 0,
      items: 0,
      media: 0,
      shares: 0,
      friendships: 0,
    });
    // Adlar kilitlenir (silinen hesap kuralı: silmeden 2 yıl, karar 57).
    expect(
      await prisma.username.count({
        where: { usernameKey: { startsWith: 'ornek_' }, accountDeletedAt: { not: null } },
      }),
    ).toBe(2);
    // Medya giden kutusuna girdi (dosyaları `media.purge` siler).
    expect(await prisma.mediaDeletionQueue.count()).toBe(8 * 2 + 2);
  }, 60_000);

  it('engeli kaldırılan örnek arkadaş sahipsiz kalır; cleanup.daily onu aynı silme yoluyla siler', async () => {
    const reviewer = await createAndLogin();
    const [a, b] = await sampleIds();
    // a: engellenir (deneme hesabının tekrarı 200), sonra engel kaldırılır → arkadaşlık da engel de yok.
    for (const expected of [201, 200]) {
      const res = await request(h.app, 'POST', '/api/v1/blocks', reviewer.token, { userId: a });
      expect(res.statusCode, res.body).toBe(expected);
    }
    expect((await request(h.app, 'DELETE', `/api/v1/blocks/${a}`, reviewer.token)).statusCode).toBe(
      204,
    );
    // Engeli kaldırılmış örnek hesaba yeniden engel 404 (artık arkadaşı değil).
    expect(
      (await request(h.app, 'POST', '/api/v1/blocks', reviewer.token, { userId: a })).statusCode,
    ).toBe(404);

    // Deneme hesabı silinir: b (arkadaş) birlikte gider, a bağsız olduğu için kalır.
    const del = await request(h.app, 'POST', '/api/v1/me/account-deletion', reviewer.token, {
      password: reviewer.password,
      confirm: true,
    });
    expect(del.statusCode, del.body).toBe(204);
    expect(await sampleIds()).toEqual([a]);
    expect(await prisma.user.count({ where: { id: b! } })).toBe(0);

    // Başka bir kullanıcının arkadaşı olan örnek hesap (elle kurulmuş bağ) temizliğe girmez.
    const other = await registerAndVerify(h);
    await prisma.$executeRaw`
      INSERT INTO usernames (username_key, created_at) VALUES ('ornek_bagli', now())`;
    const [kept] = await prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO users (email, username, username_key, display_name, password_hash,
                         email_verified_at, age_check_passed_at, created_at, updated_at)
      VALUES ('ornek-bagli@ornek.invalid', 'ornek_bagli', 'ornek_bagli', 'Örnek Bağlı', 'x',
              now(), now(), now(), now())
      RETURNING id`;
    await prisma.$executeRaw`
      INSERT INTO friendships (user_low_id, user_high_id, created_at)
      VALUES (LEAST(${kept!.id}::uuid, ${other.userId}::uuid),
              GREATEST(${kept!.id}::uuid, ${other.userId}::uuid), now())`;
    // Arkadaşı ve engeli olmayan doğrulanmış normal kullanıcı da temizliğe girmez (K9 K-4).
    const loner = await registerAndVerify(h);

    const purgeBefore = await prisma.mediaDeletionQueue.count();
    const counts = await runCleanupDaily({
      prisma,
      clock: { now: () => new Date() },
      log: silentLog,
      keys: TEST_CONFIG,
    });
    expect(counts.orphan_sample_accounts).toBe(1);
    expect(await sampleIds()).toEqual([kept!.id]);
    // Aynı silme yolu: ad kilitlenir, paylaşım medyası giden kutusunda.
    expect(
      await prisma.username.count({
        where: { usernameKey: { startsWith: 'ornek_' }, accountDeletedAt: { not: null } },
      }),
    ).toBe(2);
    expect(await prisma.mediaDeletionQueue.count()).toBe(purgeBefore + 1);
    expect(await prisma.share.count()).toBe(0);
    // Gerçek kullanıcı etkilenmez; ikinci çalıştırma bir şey silmez.
    expect(await prisma.user.count({ where: { id: other.userId } })).toBe(1);
    expect(await prisma.user.count({ where: { id: loner.userId } })).toBe(1);
    expect(
      await prisma.friendship.count({
        where: { OR: [{ userLowId: loner.userId }, { userHighId: loner.userId }] },
      }),
    ).toBe(0);
    expect(
      (
        await runCleanupDaily({
          prisma,
          clock: { now: () => new Date() },
          log: silentLog,
          keys: TEST_CONFIG,
        })
      ).orphan_sample_accounts,
    ).toBe(0);
  }, 60_000);

  it('cleanup.daily: bir örnek hesabın silme hatası öbürünü durdurmaz; hata işi başarısız sayar (K9 K-3)', async () => {
    const reviewer = await createAndLogin();
    const [a, b] = await sampleIds();
    // Arkadaşlıktan çıkarma (engelsiz) de bağı koparır: ikisi de sahipsiz.
    for (const id of [a, b]) {
      expect(
        (await request(h.app, 'DELETE', `/api/v1/friends/${id}`, reviewer.token)).statusCode,
      ).toBe(204);
    }
    const now = new Date();
    const result = await deleteOrphanSampleAccounts(
      prisma,
      TEST_CONFIG,
      now,
      async (tx, keys, id, at) => {
        if (id === a) throw new Error('test: silme hatası');
        return deleteAccountTx(tx, keys, id, at);
      },
    );
    expect(result).toEqual({ deleted: 1, failed: 1 });
    // Hatalı hesap geri alındı ve kaldı; sıradaki silindi. Deneme hesabı yerinde.
    expect(await sampleIds()).toEqual([a]);
    expect(await prisma.user.count({ where: { usernameKey: 'giydirio_inceleme' } })).toBe(1);
    // Ertesi çalıştırmada hatalı hesap yine adaydır ve silinir.
    const counts = await runCleanupDaily({
      prisma,
      clock: { now: () => new Date() },
      log: silentLog,
      keys: TEST_CONFIG,
    });
    expect(counts.orphan_sample_accounts).toBe(1);
    expect(await sampleIds()).toEqual([]);
  }, 60_000);

  it('cleanup.daily: hesap hatası öbür adımları durdurmaz, iş sonunda hata atar (yeniden denensin)', async () => {
    const reviewer = await createAndLogin();
    const [a] = await sampleIds();
    expect(
      (await request(h.app, 'DELETE', `/api/v1/friends/${a}`, reviewer.token)).statusCode,
    ).toBe(204);
    await expect(
      runCleanupDaily({
        prisma,
        clock: { now: () => new Date() },
        log: silentLog,
        keys: TEST_CONFIG,
        deleteAccount: () => Promise.reject(new Error('test: silme hatası')),
      }),
    ).rejects.toThrow('orphan_sample_accounts');
    expect(await sampleIds()).toContain(a);
  }, 60_000);

  it('başka bir arkadaşı da olan örnek hesap silinmez; gerçek kullanıcı silinmesi örnekleri etkilemez', async () => {
    const reviewer = await createAndLogin();
    const other = await registerAndVerify(h);
    const [a, b] = await sampleIds();
    await prisma.$executeRaw`
      INSERT INTO friendships (user_low_id, user_high_id, created_at)
      VALUES (LEAST(${a}::uuid, ${other.userId}::uuid), GREATEST(${a}::uuid, ${other.userId}::uuid), now())`;
    const del = await request(h.app, 'POST', '/api/v1/me/account-deletion', reviewer.token, {
      password: reviewer.password,
      confirm: true,
    });
    expect(del.statusCode, del.body).toBe(204);
    expect(await sampleIds()).toEqual([a]);
    expect(await prisma.user.count({ where: { id: b! } })).toBe(0);
  }, 60_000);

  it('eşzamanlı aynı ad: biri 0, öteki çakışma mesajıyla 1; yarım veri ve dosya kalmaz', async () => {
    const first = cli([]);
    const second = cli([]);
    const exits = await Promise.all([first.exit, second.exit]);
    expect([...exits].sort()).toEqual([0, 1]);
    const loser = exits[0] === 1 ? first : second;
    expect(loser.err[0]).toBe('HATA: Bu kullanıcı adı veya e-posta zaten kullanılıyor');
    expect(await rowCounts()).toMatchObject({ users: 3, items: 8, media: 18, shares: 2 });
    expect(await fileCounts()).toEqual({
      items: 16,
      cutouts: 16,
      shares: 4,
      copies: 0,
      tmp: 0,
      uploads: 0,
    });
  }, 60_000);

  it('aynı ad ikinci kez: çıkış 1, hiçbir satır ve dosya yazılmaz', async () => {
    expect(await cli([]).exit).toBe(0);
    const rows = await rowCounts();
    const files = await fileCounts();
    const again = cli(['--email', 'baska@kombin.test']);
    expect(await again.exit).toBe(1);
    expect(again.err[0]).toBe('HATA: Bu kullanıcı adı veya e-posta zaten kullanılıyor');
    expect(await rowCounts()).toEqual(rows);
    expect(await fileCounts()).toEqual(files);
    // Aynı e-posta, başka ad: yine çıkış 1.
    const sameEmail = cli(['--username', 'baska_inceleme']);
    expect(await sameEmail.exit).toBe(1);
    expect(await rowCounts()).toEqual(rows);
  }, 60_000);

  it('transaction ortasında hata: hiçbir satır ve dosya kalmaz', async () => {
    const usageBefore = await prisma.mediaUsage.findUnique({ where: { id: 1 } });
    const run = cli([], async () => {
      throw new Error('test: commit öncesi hata');
    });
    await expect(run.exit).rejects.toThrow('test: commit öncesi hata');
    expect(await rowCounts()).toEqual({
      users: 0,
      usernames: 0,
      items: 0,
      media: 0,
      shares: 0,
      friendships: 0,
      notifications: 0,
    });
    expect(await fileCounts()).toEqual({
      items: 0,
      cutouts: 0,
      shares: 0,
      copies: 0,
      tmp: 0,
      uploads: 0,
    });
    const usageAfter = await prisma.mediaUsage.findUnique({ where: { id: 1 } });
    expect(usageAfter?.totalBytes).toBe(usageBefore?.totalBytes);
    // Sonra temiz bir çalıştırma başarılı olur.
    expect(await cli([]).exit).toBe(0);
  }, 60_000);
});

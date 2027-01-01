// K8 zamanlı işler gerçek Postgres ile: `cleanup.daily` (saklama süreleri; KOMBIN-ARKADAS-02 "30
// günden eski sonuçlanmış istek veritabanında bulunmaz") ve `media.reconcile` (kota sayacı düzeltme,
// eksik dosya sayımı, sahipsiz dosya süpürmesi).
import { utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../src/db.ts';
import { MemoryEmailSender } from '../src/email/sender.ts';
import { DAILY_CHUNK, runCleanupDaily } from '../src/jobs/cleanup-daily.ts';
import { handleEmailAlert } from '../src/jobs/email.ts';
import { MemoryJobQueue } from '../src/jobs/enqueue.ts';
import {
  ORPHAN_BRAKE_ALERT,
  ORPHAN_MAX_RATIO,
  orphanBrakeReason,
  orphanPercent,
  runMediaReconcile,
} from '../src/jobs/media-reconcile.ts';
import { JOBS } from '../src/jobs/queues.ts';
import type { JobLogger } from '../src/jobs/registry.ts';
import { DAY_MS } from '../src/lib/clock.ts';
import type { MediaStorage } from '../src/media/storage.ts';
import {
  PASSWORD,
  buildAuthApp,
  post,
  registerAndVerify,
  registerBody,
  type AuthHarness,
} from './auth-helpers.ts';
import {
  FakeClock,
  K8_TABLES,
  TEST_CONFIG,
  createTestMediaStorage,
  createTestPrisma,
  describeDb,
  truncate,
} from './helpers.ts';
import { mediaDeps, request, runQueued, silentLog, solidJpeg, upload } from './wardrobe-helpers.ts';

const NOW = new Date('2026-12-15T03:20:00.000Z');
const ago = (days: number, extraMs = 0) => new Date(NOW.getTime() - days * DAY_MS - extraMs);

describe('media.reconcile emniyet freni (birim)', () => {
  it('oran sınırı: tam %5 silinir, üstü durur; boş disk ve boş tablo', () => {
    const at = (orphanFiles: number, diskFiles = 20, mediaFilesEmpty = false) =>
      orphanBrakeReason({ mediaFilesEmpty, diskFiles, orphanFiles });
    expect(ORPHAN_MAX_RATIO).toBe(0.05);
    expect(at(0)).toBeNull();
    expect(at(1)).toBeNull();
    expect(at(2)).toBe('ORPHAN_RATIO');
    expect(at(1, 19)).toBe('ORPHAN_RATIO');
    expect(at(0, 0, true)).toBeNull();
    expect(at(0, 5, true)).toBe('MEDIA_FILES_EMPTY');
  });

  it('uyarının sayısı: satırsız dosya yüzdesi; boş tabloda 100, boş diskte 0', () => {
    const at = (orphanFiles: number, diskFiles: number, mediaFilesEmpty = false) =>
      orphanPercent({ mediaFilesEmpty, diskFiles, orphanFiles });
    expect(at(1, 3)).toBe(33.33);
    expect(at(0, 5, true)).toBe(100);
    expect(at(0, 0, true)).toBe(0);
  });
});

describeDb('zamanlı işler (Postgres, K8)', () => {
  let prisma: PrismaClient;
  let h: AuthHarness;
  let storage: MediaStorage;

  beforeAll(() => {
    prisma = createTestPrisma();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await truncate(prisma, K8_TABLES);
    storage = createTestMediaStorage();
    h = await buildAuthApp(prisma, {
      clock: new FakeClock(NOW),
      media: storage,
      capacity: { current: () => Promise.resolve({ registrationOpen: true, uploadsOpen: true }) },
    });
  });
  afterEach(async () => {
    await h.app.close();
  });

  const daily = (at: Date = NOW) =>
    runCleanupDaily({ prisma, clock: new FakeClock(at), log: silentLog, keys: TEST_CONFIG });

  describe('cleanup.daily', () => {
    it('KOMBIN-ARKADAS-02: 30 günden eski sonuçlanmış istek silinir; yenisi ve bekleyen kalır', async () => {
      const a = await registerAndVerify(h);
      const b = await registerAndVerify(h);
      const c = await registerAndVerify(h);
      const insert = (from: string, to: string, status: string, resolvedAt: Date | null) =>
        prisma.$executeRaw`
          INSERT INTO friend_requests (sender_id, recipient_id, status, created_at, resolved_at)
          VALUES (${from}::uuid, ${to}::uuid, ${status}::"FriendRequestStatus", ${ago(60)}, ${resolvedAt})`;
      await insert(a.userId, b.userId, 'REJECTED', ago(30, 1000));
      await insert(b.userId, a.userId, 'WITHDRAWN', ago(31));
      await insert(a.userId, c.userId, 'ACCEPTED', ago(29));
      await insert(c.userId, b.userId, 'PENDING', null);
      const counts = await daily();
      expect(counts.friend_requests).toBe(2);
      const left = await prisma.friendRequest.findMany({ orderBy: { status: 'asc' } });
      expect(left.map((r) => r.status).sort()).toEqual(['ACCEPTED', 'PENDING']);
    });

    it('bildirim 90, sonuçlanan kayıt 1 yıl, eylem 2 yıl, engel listesi, işletim tabloları', async () => {
      const a = await registerAndVerify(h);
      await prisma.$executeRaw`
        INSERT INTO notifications (recipient_id, type, created_at, sort_at)
        VALUES (${a.userId}::uuid, 'SHARE_REMOVED', ${ago(91)}, ${ago(91)}),
               (${a.userId}::uuid, 'SHARE_REMOVED', ${ago(89)}, ${ago(89)})`;
      const [oldCase] = await prisma.$queryRaw<{ id: string }[]>`
        INSERT INTO moderation_cases (target_type, target_user_id, target_username, status, outcome,
                                      first_report_at, resolved_at)
        VALUES ('USER', ${a.userId}::uuid, ${a.username}, 'RESOLVED', 'DISMISSED', ${ago(400)}, ${ago(366)})
        RETURNING id`;
      await prisma.$executeRaw`
        INSERT INTO reports (case_id, target_type, reporter_id, reason, friend_requests_30d, created_at)
        VALUES (${oldCase!.id}::uuid, 'USER', NULL, 'OTHER', 0, ${ago(400)})`;
      await prisma.$executeRaw`
        INSERT INTO moderation_cases (target_type, target_user_id, target_username, status, outcome,
                                      first_report_at, resolved_at)
        VALUES ('USER', ${a.userId}::uuid, ${a.username}, 'RESOLVED', 'DISMISSED', ${ago(300)}, ${ago(200)})`;
      await prisma.$executeRaw`
        INSERT INTO moderation_actions (action, actor_type, actor_username, target_username, created_at,
                                        retention_starts_at)
        VALUES ('DISMISS', 'MODERATOR', 'mod', 'hedef', ${ago(800)}, ${ago(731)}),
               ('DISMISS', 'MODERATOR', 'mod', 'hedef', ${ago(700)}, ${ago(700)}),
               ('SUSPEND_ACCOUNT', 'MODERATOR', 'mod', 'hedef', ${ago(900)}, NULL)`;
      await prisma.$executeRaw`
        INSERT INTO email_block_list (email_hmac, created_at, expires_at)
        VALUES (${Buffer.alloc(32, 1)}, ${ago(400)}, ${ago(1)}), (${Buffer.alloc(32, 2)}, ${ago(10)}, ${ago(-300)})`;
      await prisma.$executeRaw`
        INSERT INTO ops_daily_counters (day, counter_key, count)
        VALUES (${ago(31)}::date, 'cleanup_done', 1), (${ago(29)}::date, 'cleanup_done', 1)`;
      await prisma.$executeRaw`
        INSERT INTO ops_alert_events (alert_key, value, created_at)
        VALUES ('disk_70', 70.5, ${ago(181)}), ('disk_70', 71, ${ago(10)})`;
      await prisma.$executeRaw`
        INSERT INTO email_daily_usage (day, total_count) VALUES (${ago(91)}::date, 3), (${ago(1)}::date, 4)`;

      const counts = await daily();
      expect(counts).toMatchObject({
        notifications: 1,
        moderation_cases: 1,
        moderation_actions: 1,
        email_block_list: 1,
        ops_daily_counters: 1,
        ops_alert_events: 1,
        email_daily_usage: 1,
      });
      expect(await prisma.notification.count()).toBe(1);
      expect(await prisma.report.count()).toBe(0);
      expect(await prisma.moderationCase.count()).toBe(1);
      // Askı kaydı askı sürdükçe kalır (retention_starts_at NULL).
      expect(await prisma.moderationAction.count()).toBe(2);
      expect(await prisma.emailBlockListEntry.count()).toBe(1);
      expect(await prisma.opsAlertEvent.count()).toBe(1);
    });

    describe('KOMBIN-HESAP-05 karar 57: silinen hesabın adı silmeden 2 yıl kilitli', () => {
      const nameRow = (key: string) => prisma.username.findUnique({ where: { usernameKey: key } });

      it('2 yıl dolmadan 409; 2 yıl + 1 gün sonra temizlik adı siler, aynı adla kayıt açılır; diğer adlara dokunulmaz', async () => {
        const gone = await registerAndVerify(h);
        const del = await request(h.app, 'POST', '/api/v1/me/account-deletion', gone.token, {
          password: PASSWORD,
          confirm: true,
        });
        expect(del.statusCode, del.body).toBe(204);
        const key = gone.username.toLowerCase();
        expect((await nameRow(key))?.accountDeletedAt).toEqual(NOW);

        // Dolmadan: ad alınamaz, temizlik dokunmaz.
        const taken = await post(
          h.app,
          '/api/v1/auth/register',
          registerBody({ username: gone.username }),
        );
        expect(taken.statusCode).toBe(409);
        expect(taken.json().error.code).toBe('USERNAME_TAKEN');
        expect((await daily()).deleted_usernames).toBe(0);
        expect(await nameRow(key)).not.toBeNull();

        // Dokunulmaması gerekenler: etkin hesap, doğrulanmamış hesap, 2 yılı dolmamış silinmiş ad,
        // süresi geçmiş ayırma satırı (saatlik temizliğin işi). Hepsinin `created_at`'i eski.
        const active = await registerAndVerify(h);
        const unverifiedBody = registerBody();
        expect((await post(h.app, '/api/v1/auth/register', unverifiedBody)).statusCode).toBe(202);
        const unverifiedKey = String(unverifiedBody.username).toLowerCase();
        await prisma.$executeRaw`
          UPDATE usernames SET created_at = ${ago(1000)}
           WHERE username_key IN (${active.username.toLowerCase()}, ${unverifiedKey})
             AND reserved_until IS NULL`;
        await prisma.$executeRaw`
          INSERT INTO usernames (username_key, created_at, account_deleted_at)
          VALUES ('dolmamis_ad', ${ago(800)},
                  ${NOW}::timestamptz - interval '2 years' + interval '1 day')`;
        await prisma.$executeRaw`
          INSERT INTO usernames (username_key, created_at, reserved_until)
          VALUES ('eski_ayirma', ${ago(1000)}, ${ago(1000, -3_600_000)})`;

        // Silme zamanı 2 yıl + 1 gün öncesine çekilir.
        await prisma.$executeRaw`
          UPDATE usernames
             SET account_deleted_at = ${NOW}::timestamptz - interval '2 years' - interval '1 day'
           WHERE username_key = ${key}`;
        expect((await daily()).deleted_usernames).toBe(1);
        expect(await nameRow(key)).toBeNull();
        for (const k of [
          active.username.toLowerCase(),
          unverifiedKey,
          'dolmamis_ad',
          'eski_ayirma',
        ]) {
          expect(await nameRow(k), k).not.toBeNull();
        }
        expect(await prisma.user.count({ where: { id: active.userId } })).toBe(1);
        expect(
          await prisma.user.count({ where: { usernameKey: unverifiedKey, emailVerifiedAt: null } }),
        ).toBe(1);

        // Aynı adla yeni kayıt açılır.
        const again = await registerAndVerify(h, { username: gone.username });
        expect(again.username).toBe(gone.username);
      });

      it('sınır: takvimle 2 yıl (UTC), 730 gün değil; tam sınır kalır, 1 ms eskisi silinir', async () => {
        // 2028-03-01'den geri: 2 takvim yılı 2026-03-01T00:00Z, 730 gün 2026-03-02T00:00Z (29 Şubat 2028).
        const at = new Date('2028-03-01T00:00:00.000Z');
        const rows: [string, string, boolean][] = [
          ['tam_sinir', '2026-03-01T00:00:00.000Z', true],
          ['bir_ms_eski', '2026-02-28T23:59:59.999Z', false],
          ['gun_730_icinde', '2026-03-01T12:00:00.000Z', true],
        ];
        for (const [k, deletedAt] of rows) {
          await prisma.$executeRaw`
            INSERT INTO usernames (username_key, created_at, account_deleted_at)
            VALUES (${k}, ${new Date('2025-01-01T00:00:00.000Z')}, ${new Date(deletedAt)})`;
        }
        expect((await daily(at)).deleted_usernames).toBe(1);
        for (const [k, , kept] of rows) expect((await nameRow(k)) !== null, k).toBe(kept);

        // 29 Şubat'tan geri sayım 28 Şubat'a düşer (Postgres takvimi).
        const leap = new Date('2028-02-29T03:20:00.000Z');
        await prisma.$executeRaw`
          INSERT INTO usernames (username_key, created_at, account_deleted_at)
          VALUES ('artik_tam', ${new Date('2025-01-01T00:00:00.000Z')}, ${new Date('2026-02-28T03:20:00.000Z')}),
                 ('artik_eski', ${new Date('2025-01-01T00:00:00.000Z')}, ${new Date('2026-02-28T03:19:59.999Z')})`;
        expect((await daily(leap)).deleted_usernames).toBe(1);
        expect(await nameRow('artik_tam')).not.toBeNull();
        expect(await nameRow('artik_eski')).toBeNull();
      });
    });

    it(`${DAILY_CHUNK}'den çok satır parça parça silinir`, async () => {
      const a = await registerAndVerify(h);
      await prisma.$executeRaw`
        INSERT INTO notifications (recipient_id, type, created_at, sort_at)
        SELECT ${a.userId}::uuid, 'SHARE_REMOVED', ${ago(100)}, ${ago(100)}
          FROM generate_series(1, ${DAILY_CHUNK + 5})`;
      expect((await daily()).notifications).toBe(DAILY_CHUNK + 5);
      expect(await prisma.notification.count()).toBe(0);
    });
  });

  describe('media.reconcile', () => {
    const twoDaysAgo = () => new Date(Date.now() - 2 * DAY_MS);
    const variantFile = (key: string, size: '1080' | '320') =>
      path.join(storage.root, 'items', `${key}_${size}.webp`);
    const hex = (i: number) => i.toString(16).padStart(32, '0');

    /** Kayıt dışı, 24 saatten yeni dosyalar: diskte sayılır, sahipsiz adayı değildir. */
    async function youngFiles(n: number) {
      for (let i = 0; i < n; i++) await writeFile(variantFile(hex(0x1000 + i), '320'), 'y');
    }

    async function liveItem() {
      const me = await registerAndVerify(h);
      const res = await upload(h.app, me.token, await solidJpeg());
      expect(res.statusCode, res.body).toBe(202);
      await runQueued(h.jobs, mediaDeps(prisma, h.clock, storage), JOBS.itemProcess);
      const [media] = await prisma.mediaFile.findMany({ where: { ownerId: me.userId } });
      expect(media?.processedAt).not.toBeNull();
      return media!;
    }

    function captureLog() {
      const warns: { obj: object; msg: string }[] = [];
      return {
        warns,
        log: {
          ...silentLog,
          warn: (obj: object, msg: string) => {
            warns.push({ obj, msg });
          },
        } satisfies JobLogger,
      };
    }

    const reconcile = (log: JobLogger = silentLog, jobs = new MemoryJobQueue()) =>
      runMediaReconcile({ prisma, storage, clock: { now: () => new Date() }, log, jobs });

    it('sayaç düzeltilir, eksik dosya sayılır, 24 saatten eski sahipsiz dosya silinir; 2 günlük canlı dosya kalır', async () => {
      const media = await liveItem();
      const [real] = await prisma.$queryRaw<{ total: bigint }[]>`
        SELECT coalesce(sum(large_bytes + small_bytes), 0)::bigint AS total FROM media_files`;

      await prisma.$executeRaw`UPDATE media_usage SET total_bytes = 0, share_bytes = 0 WHERE id = 1`;
      // Canlı dosya 2 günlük: satırı olduğu için silinmez.
      const live = storage.variantPath(media.storageKey, 'large');
      await utimes(live, twoDaysAgo(), twoDaysAgo());
      // Sahipsiz: eski ve yeni dosya (yenisi korunur). 1 sahipsiz / 22 disk dosyası < %5.
      const oldOrphan = variantFile('a'.repeat(32), '1080');
      const newOrphan = variantFile('b'.repeat(32), '320');
      await writeFile(oldOrphan, 'x');
      await writeFile(newOrphan, 'y');
      await utimes(oldOrphan, twoDaysAgo(), twoDaysAgo());
      await youngFiles(19);
      // Eksik dosya: işlenmiş satırın küçük boyutu silinir.
      await storage.remove(storage.variantPath(media.storageKey, 'small'));

      const result = await reconcile();
      expect(result.usageDriftBytes).toBe(Number(real!.total));
      expect(result.missingFiles).toBe(1);
      expect(result.diskFiles).toBe(22);
      expect(result.orphanBrake).toBeNull();
      expect(result.orphanFilesFound).toBe(1);
      expect(result.orphanFilesRemoved).toBe(1);
      expect(await storage.exists(oldOrphan)).toBe(false);
      expect(await storage.exists(newOrphan)).toBe(true);
      expect(await storage.exists(live)).toBe(true);
      const usage = await prisma.mediaUsage.findUnique({ where: { id: 1 } });
      expect(usage?.totalBytes).toBe(real!.total);
      expect(usage?.reconciledAt).not.toBeNull();
    });

    it(`emniyet freni: sahipsiz dosya %${ORPHAN_MAX_RATIO * 100}'i aşarsa hiçbir dosya silinmez, sayılarla uyarı`, async () => {
      const media = await liveItem();
      const live = storage.variantPath(media.storageKey, 'large');
      await utimes(live, twoDaysAgo(), twoDaysAgo());
      const orphans = [variantFile('a'.repeat(32), '1080'), variantFile('c'.repeat(32), '320')];
      for (const f of orphans) {
        await writeFile(f, 'x');
        await utimes(f, twoDaysAgo(), twoDaysAgo());
      }
      const { warns, log } = captureLog();
      const result = await reconcile(log);
      expect(result).toMatchObject({
        orphanBrake: 'ORPHAN_RATIO',
        orphanFilesFound: 2,
        orphanFilesRemoved: 0,
        diskFiles: 4,
      });
      for (const f of [...orphans, live]) expect(await storage.exists(f)).toBe(true);
      expect(warns).toContainEqual({
        obj: expect.objectContaining({
          reason: 'ORPHAN_RATIO',
          diskFiles: 4,
          orphanFiles: 2,
          maxRatio: ORPHAN_MAX_RATIO,
        }),
        msg: expect.stringContaining('emniyet freni'),
      });
    });

    it('emniyet freni: media_files boşken diskte dosya varsa hiçbir dosya silinmez', async () => {
      // Yanlış veritabanı / boş geri yükleme: diskteki her dosya "sahipsiz" görünür.
      const files = [hex(1), hex(2), hex(3)].map((k) => variantFile(k, '1080'));
      for (const f of files) {
        await writeFile(f, 'x');
        await utimes(f, twoDaysAgo(), twoDaysAgo());
      }
      await youngFiles(100); // oran altında kalsa da boş tablo tek başına freni çeker
      expect(await prisma.mediaFile.count()).toBe(0);
      const { warns, log } = captureLog();
      const result = await reconcile(log);
      expect(result).toMatchObject({
        orphanBrake: 'MEDIA_FILES_EMPTY',
        orphanFilesFound: 3,
        orphanFilesRemoved: 0,
      });
      for (const f of files) expect(await storage.exists(f)).toBe(true);
      expect(warns.map((w) => w.obj)).toContainEqual(
        expect.objectContaining({ reason: 'MEDIA_FILES_EMPTY', diskFiles: 103, orphanFiles: 3 }),
      );
      // Sahip yok: olay panele yazılır, e-posta işi eklenmez; oran dosya yaşından bağımsız 100.
      const events = await prisma.opsAlertEvent.findMany();
      expect(events.map((e) => [e.alertKey, Number(e.value), e.ownerEmailSentAt])).toEqual([
        [ORPHAN_BRAKE_ALERT, 100, null],
      ]);
    });

    describe('A34: fren uyarısı', () => {
      const orphanKeys = ['a'.repeat(32), 'c'.repeat(32)];
      const orphanFiles = () => orphanKeys.map((k) => variantFile(k, '320'));

      async function makeOwner() {
        const owner = await registerAndVerify(h);
        return prisma.user.update({ where: { id: owner.userId }, data: { role: 'OWNER' } });
      }
      async function writeOrphans() {
        for (const f of orphanFiles()) {
          await writeFile(f, 'x');
          await utimes(f, twoDaysAgo(), twoDaysAgo());
        }
      }
      /** 2 canlı + 2 sahipsiz dosya: oran %50, fren tutar. */
      async function engageBrake() {
        await liveItem();
        await writeOrphans();
      }

      it('sahibe bir kez gider, fren sürdükçe yinelenmez, bırakıp yeniden tutunca yine gider', async () => {
        const owner = await makeOwner();
        await engageBrake();
        const jobs = new MemoryJobQueue();
        await reconcile(silentLog, jobs);
        const alert = {
          userId: owner.id,
          kind: 'OPS_ALERT',
          alertKey: ORPHAN_BRAKE_ALERT,
          value: 50,
          urgent: false,
        };
        expect(jobs.of(JOBS.emailAlert)).toEqual([alert]);
        await reconcile(silentLog, jobs);
        await reconcile(silentLog, jobs);
        expect(jobs.of(JOBS.emailAlert)).toHaveLength(1);
        expect(await prisma.opsAlertEvent.count()).toBe(1);

        for (const f of orphanFiles()) await storage.remove(f);
        expect((await reconcile(silentLog, jobs)).orphanBrake).toBeNull();
        expect(jobs.of(JOBS.emailAlert)).toHaveLength(1);
        await writeOrphans();
        await reconcile(silentLog, jobs);
        expect(jobs.of(JOBS.emailAlert)).toEqual([alert, alert]);
        expect(await prisma.opsAlertEvent.count()).toBe(2);
      });

      it('fren tutmazsa olay ve e-posta yok', async () => {
        await makeOwner();
        await liveItem();
        const jobs = new MemoryJobQueue();
        expect((await reconcile(silentLog, jobs)).orphanBrake).toBeNull();
        expect(jobs.jobs).toEqual([]);
        expect(await prisma.opsAlertEvent.count()).toBe(0);
      });

      it('e-postada yalnız sayı var: dosya anahtarı, yol, kullanıcı adı, kimlik ve adres yok', async () => {
        const owner = await makeOwner();
        await engageBrake();
        const jobs = new MemoryJobQueue();
        await reconcile(silentLog, jobs);
        const sender = new MemoryEmailSender();
        const deps = { prisma, clock: h.clock, log: silentLog, sender, config: TEST_CONFIG };
        expect(await handleEmailAlert(deps, jobs.of(JOBS.emailAlert)[0]!)).toBe('sent');
        const mail = sender.sent[0]!;
        expect(mail.to).toBe(owner.email);
        expect(mail.text).toContain('hiçbir dosyayı silmedi');
        expect(mail.text).toContain('Ölçülen değer: 50\n');
        const content = `${mail.subject}\n${mail.text}`.toLowerCase();
        const files = await prisma.mediaFile.findMany();
        const users = await prisma.user.findMany();
        const secrets = [
          ...orphanKeys,
          ...files.flatMap((f) => [f.id, f.storageKey]),
          ...users.flatMap((u) => [u.id, u.email, u.usernameKey]),
          storage.root,
        ];
        for (const s of secrets) expect(content).not.toContain(s.toLowerCase());
        expect(content).not.toMatch(/@|[0-9a-f]{32}|\.webp|items\//);
      });

      it('e-posta işi eklenemezse iş hata verir, olay yazılmaz; yeniden deneme uyarıyı gönderir', async () => {
        await makeOwner();
        await engageBrake();
        const jobs = new MemoryJobQueue();
        jobs.failNextTxEnqueue = new Error('kuyruk');
        await expect(reconcile(silentLog, jobs)).rejects.toThrow('kuyruk');
        expect(await prisma.opsAlertEvent.count()).toBe(0);
        await reconcile(silentLog, jobs);
        expect(jobs.of(JOBS.emailAlert)).toHaveLength(1);
        expect(await prisma.opsAlertEvent.count()).toBe(1);
        for (const f of orphanFiles()) expect(await storage.exists(f)).toBe(true);
      });

      it('K-1: silme hatası uyarının yeniden kurulmasını ve öbür dosyaları engellemez; yol sızmaz', async () => {
        await makeOwner();
        await engageBrake();
        const jobs = new MemoryJobQueue();
        await reconcile(silentLog, jobs);
        expect(await prisma.opsAlertEvent.count()).toBe(1);

        // Oran düşer (2 / 64), iki sahipsizden biri silinemez.
        await youngFiles(60);
        const [blocked, removable] = orphanFiles() as [string, string];
        const remove = storage.remove.bind(storage);
        const spy = vi.spyOn(storage, 'remove').mockImplementation((file) =>
          file === blocked
            ? Promise.reject(
                Object.assign(new Error(`EACCES: permission denied, unlink '${file}'`), {
                  code: 'EACCES',
                }),
              )
            : remove(file),
        );
        const logged: object[] = [];
        const push = (obj: object, msg: string) => void logged.push({ ...obj, msg });
        const err = await reconcile({ info: push, warn: push, error: push }, jobs).catch(
          (e: unknown) => e,
        );
        spy.mockRestore();
        expect((err as Error).message).toBe('media.reconcile: 1 sahipsiz dosya silinemedi');
        expect((err as Error).cause).toBeUndefined();
        expect(await storage.exists(blocked)).toBe(true);
        expect(await storage.exists(removable)).toBe(false);
        expect(logged).toContainEqual(
          expect.objectContaining({ reason: 'orphan_remove_failed', codes: { EACCES: 1 } }),
        );
        expect(logged).toContainEqual(
          expect.objectContaining({ orphanFilesFound: 2, orphanFilesRemoved: 1 }),
        );
        for (const s of [...orphanKeys, '.webp', 'permission denied']) {
          expect(JSON.stringify(logged)).not.toContain(s);
        }
        expect(await prisma.opsAlertEvent.count()).toBe(1);

        // Fren yeniden tutar (1 / 3): ikinci olay ve e-posta.
        for (let i = 0; i < 60; i++) await storage.remove(variantFile(hex(0x1000 + i), '320'));
        expect((await reconcile(silentLog, jobs)).orphanBrake).toBe('ORPHAN_RATIO');
        expect(await prisma.opsAlertEvent.count()).toBe(2);
        expect(jobs.of(JOBS.emailAlert)).toHaveLength(2);
      });

      it('K-1: uyarı durumu yazılamazsa fren tutmasa da hiçbir dosya silinmez; yeniden deneme siler', async () => {
        await engageBrake();
        await youngFiles(60);
        // İlk transaction kota sayacıdır, ikincisi uyarı yazımı.
        let transactions = 0;
        const failing = new Proxy(prisma, {
          get(target, prop) {
            if (prop === '$transaction' && ++transactions === 2) {
              return () => Promise.reject(new Error('uyarı yazımı'));
            }
            const value: unknown = Reflect.get(target, prop, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        const spy = vi.spyOn(storage, 'remove');
        const clock = { now: () => new Date() };
        const jobs = new MemoryJobQueue();
        await expect(
          runMediaReconcile({ prisma: failing, storage, clock, log: silentLog, jobs }),
        ).rejects.toThrow('uyarı yazımı');
        expect(transactions).toBe(2);
        expect(spy).not.toHaveBeenCalled();
        for (const f of orphanFiles()) expect(await storage.exists(f)).toBe(true);

        expect((await reconcile(silentLog, jobs)).orphanFilesRemoved).toBe(2);
        for (const f of orphanFiles()) expect(await storage.exists(f)).toBe(false);
      });

      it('K-3: iki eşzamanlı koşu tek olay ve tek e-posta üretir', async () => {
        await makeOwner();
        await liveItem();
        // Durum satırı önceden var: ikinci koşuyu INSERT çakışması değil satır kilidi bekletir.
        await reconcile();
        expect(await prisma.opsAlertState.count()).toBe(1);
        await writeOrphans();

        // Olayı yazan koşu, öbürü durum satırının kilidinde bekleyene kadar commit etmez.
        const jobs = new MemoryJobQueue();
        const enqueue = jobs.enqueueInTx.bind(jobs);
        const gate = vi.spyOn(jobs, 'enqueueInTx').mockImplementation(async (...args) => {
          await vi.waitFor(
            async () => {
              const [row] = await prisma.$queryRaw<{ n: number }[]>`
                SELECT count(*)::int AS n FROM pg_stat_activity
                 WHERE datname = current_database() AND wait_event_type = 'Lock'`;
              expect(row!.n).toBeGreaterThan(0);
            },
            { timeout: 4_000 },
          );
          await enqueue(...args);
        });
        const results = await Promise.all([reconcile(silentLog, jobs), reconcile(silentLog, jobs)]);
        expect(results.map((r) => r.orphanBrake)).toEqual(['ORPHAN_RATIO', 'ORPHAN_RATIO']);
        expect(gate).toHaveBeenCalledTimes(1);
        expect(jobs.of(JOBS.emailAlert)).toHaveLength(1);
        expect(await prisma.opsAlertEvent.count()).toBe(1);
      });
    });
  });
});

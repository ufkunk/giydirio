// K8 sunucu komutları gerçek Postgres ile (sözleşme 19.1): `grant-moderator`, `revoke-moderator`,
// `set-owner` (karar 20 sınırları, oturumların 14 güne çekilmesi), `banned-words` (süzgeçle aynı
// normalize, kayıt ucunda etkisi) ve `codes` (`block-email` kod gönderimini durdurur, `reset-limits`
// kaldırır, `list-capped` yalnız hesabı olan adresi gösterir).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { targetEmailHmac } from '../src/auth/keys.ts';
import { parseImport } from '../src/cli/banned-words.ts';
import { runCli } from '../src/cli/run.ts';
import type { Config } from '../src/config.ts';
import type { PrismaClient } from '../src/db.ts';
import { DAY_MS } from '../src/lib/clock.ts';
import { hmacSha256 } from '../src/lib/crypto.ts';
import { RULES } from '../src/rate-limit/rules.ts';
import {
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
  createTestPrisma,
  describeDb,
  truncate,
} from './helpers.ts';

const NOW = new Date('2026-12-15T09:00:00.000Z');

describe('banned-words import ayrıştırma (birim)', () => {
  it('normalize eder, --substring tanır, yorum ve boş satırı atlar, geçersizi satır numarasıyla verir', () => {
    const r = parseImport('# yorum\n\nKÖTÜ söz\nçirkin --substring\n!!!\n' + 'a'.repeat(65));
    expect(r.entries).toEqual([
      { term: 'kotu soz', mode: 'WHOLE_WORD' },
      { term: 'cirkin', mode: 'SUBSTRING' },
    ]);
    expect(r.invalidLines).toEqual([5, 6]);
  });
});

describeDb('sunucu komutları (Postgres, K8)', () => {
  let prisma: PrismaClient;
  let h: AuthHarness;
  const clock = new FakeClock(NOW);

  beforeAll(() => {
    prisma = createTestPrisma();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await truncate(prisma, K8_TABLES);
    clock.set(NOW);
    h = await buildAuthApp(prisma, { clock });
  });
  afterEach(async () => {
    await h.app.close();
  });

  async function cli(...argv: string[]) {
    const out: string[] = [];
    const err: string[] = [];
    const exit = await runCli(argv, {
      io: { out: (l) => out.push(l), err: (l) => err.push(l) },
      loadConfig: () => ({ ...TEST_CONFIG, domain: 'kombin.test' }) as unknown as Config,
      createPrisma: () => createTestPrisma(),
      clock,
    });
    return { exit, out, err };
  }

  const roleOf = async (id: string) =>
    (await prisma.user.findUniqueOrThrow({ where: { id }, select: { role: true } })).role;

  describe('roller', () => {
    it('grant-moderator: rol verilir, oturum en çok 14 güne çekilir; üçüncü moderatör reddedilir', async () => {
      const [a, b, c] = [
        await registerAndVerify(h),
        await registerAndVerify(h),
        await registerAndVerify(h),
      ];
      const before = await prisma.session.findFirstOrThrow({ where: { userId: a.userId } });
      expect(before.absoluteExpiresAt).toBeNull();

      const ok = await cli('grant-moderator', a.username);
      expect(ok.exit, ok.err.join()).toBe(0);
      expect(await roleOf(a.userId)).toBe('MODERATOR');
      const after = await prisma.session.findFirstOrThrow({ where: { userId: a.userId } });
      const cap = NOW.getTime() + 14 * DAY_MS;
      expect(after.absoluteExpiresAt?.getTime()).toBe(cap);
      expect(after.expiresAt.getTime()).toBeLessThanOrEqual(cap);

      // Aynı kişiye ikinci kez: değişiklik yok, çıkış 0.
      expect((await cli('grant-moderator', a.username.toUpperCase())).exit).toBe(0);
      expect((await cli('grant-moderator', b.username)).exit).toBe(0);
      const third = await cli('grant-moderator', c.username);
      expect(third.exit).toBe(1);
      expect(third.err[0]).toMatch(/En çok 2 moderatör/);
      expect(await roleOf(c.userId)).toBe('USER');

      // revoke sonrası yer açılır.
      expect((await cli('revoke-moderator', b.username)).exit).toBe(0);
      expect(await roleOf(b.userId)).toBe('USER');
      expect((await cli('grant-moderator', c.username)).exit).toBe(0);
    });

    it('yetki/hata: olmayan ad, askıdaki ve doğrulanmamış hesap 1; sahip revoke ile düşürülemez', async () => {
      expect((await cli('grant-moderator', 'yok_boyle_biri')).exit).toBe(1);
      const s = await registerAndVerify(h);
      await prisma.user.update({ where: { id: s.userId }, data: { suspendedAt: NOW } });
      const suspended = await cli('grant-moderator', s.username);
      expect(suspended.exit).toBe(1);
      expect(suspended.err[0]).toMatch(/Askıdaki/);

      const body = registerBody();
      expect((await post(h.app, '/api/v1/auth/register', body)).statusCode).toBe(202);
      expect((await cli('set-owner', String(body.username))).exit).toBe(1);

      const o = await registerAndVerify(h);
      expect((await cli('set-owner', o.username)).exit).toBe(0);
      const revoke = await cli('revoke-moderator', o.username);
      expect(revoke.exit).toBe(1);
      expect(await roleOf(o.userId)).toBe('OWNER');
      expect((await cli('grant-moderator', o.username)).exit).toBe(1);
    });

    it('set-owner: tek sahip, eski sahip USER olur; moderatör sahip olunca sayıdan düşer', async () => {
      const a = await registerAndVerify(h);
      const b = await registerAndVerify(h);
      expect((await cli('set-owner', a.username)).exit).toBe(0);
      expect((await cli('grant-moderator', b.username)).exit).toBe(0);
      const moved = await cli('set-owner', b.username);
      expect(moved.exit).toBe(0);
      expect(moved.out[0]).toContain(a.username);
      expect(await roleOf(a.userId)).toBe('USER');
      expect(await roleOf(b.userId)).toBe('OWNER');
      expect(await prisma.user.count({ where: { role: 'OWNER' } })).toBe(1);
      expect(await prisma.user.count({ where: { role: 'MODERATOR' } })).toBe(0);
    });
  });

  describe('banned-words', () => {
    it('add/list/remove; eklenen terim kayıtta görünen adı reddeder (60 sn önbellek sonrası)', async () => {
      expect((await cli('banned-words', 'add', 'Çirkin', '--substring')).exit).toBe(0);
      expect((await cli('banned-words', 'add', 'kötü söz')).exit).toBe(0);
      const list = await cli('banned-words', 'list');
      expect(list.out).toEqual(['Toplam 2 terim', '  cirkin (kelime içi)', '  kotu soz']);

      clock.advance(61_000);
      const res = await post(
        h.app,
        '/api/v1/auth/register',
        registerBody({ displayName: 'Çok ÇİRKİNadam' }),
      );
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json().error).toMatchObject({
        code: 'BANNED_CONTENT',
        details: { field: 'displayName' },
      });

      expect((await cli('banned-words', 'remove', 'kötü SÖZ')).exit).toBe(0);
      const missing = await cli('banned-words', 'remove', 'kotu soz');
      expect(missing.exit).toBe(1);
      expect((await cli('banned-words', 'add', '!!!')).exit).toBe(2);
      expect((await cli('banned-words', 'sil')).exit).toBe(2);
      expect(await prisma.bannedWord.count()).toBe(1);
    });
  });

  describe('codes', () => {
    const keys = TEST_CONFIG;

    it('block-email kod gönderimini durdurur (nötr yanıt, kod yok); reset-limits kaldırır', async () => {
      const u = await registerAndVerify(h);
      h.jobs.clear();
      const blocked = await cli('codes', 'block-email', u.email.toUpperCase(), '--days', '30');
      expect(blocked.exit, blocked.err.join()).toBe(0);
      const row = await prisma.codeEmailBlock.findUniqueOrThrow({
        where: { targetEmailHmac: targetEmailHmac(keys, u.email) },
      });
      expect(row.blockedUntil.getTime()).toBe(NOW.getTime() + 30 * DAY_MS);

      const first = await post(h.app, '/api/v1/auth/password-reset/request', { email: u.email });
      expect(first.statusCode).toBe(202);
      expect(h.jobs.lastCode(u.email, 'PASSWORD_RESET')).toBeNull();

      // Günlük sayacı da yapay olarak dolu: reset ikisini birden siler.
      await prisma.$executeRaw`
        INSERT INTO rate_limit_counters (rule, key_type, key_hash, window_start, count, expires_at)
        VALUES (${RULES.codeEmailDay.name}, 'TARGET_EMAIL', ${hmacSha256(keys.ipHmacKey, u.email)},
                ${new Date('2026-12-15T00:00:00.000Z')}, 10, ${new Date('2026-12-16T00:00:00.000Z')})
        ON CONFLICT (rule, key_type, key_hash, window_start) DO UPDATE SET count = 10`;
      const reset = await cli('codes', 'reset-limits', u.email);
      expect(reset.exit).toBe(0);
      expect(reset.out[0]).toBe('Sıfırlandı: günlük kod sayacı silindi, kod durdurması kaldırıldı');
      expect(await prisma.codeEmailBlock.count()).toBe(0);

      const again = await post(h.app, '/api/v1/auth/password-reset/request', { email: u.email });
      expect(again.statusCode).toBe(202);
      expect(h.jobs.lastCode(u.email, 'PASSWORD_RESET')).not.toBeNull();
    });

    it('kullanım hataları 2: --days 0/31/harf, geçersiz e-posta, eksik argüman', async () => {
      for (const days of ['0', '31', 'x', '1.5']) {
        expect((await cli('codes', 'block-email', 'a@b.test', '--days', days)).exit, days).toBe(2);
      }
      expect((await cli('codes', 'block-email', 'gecersiz', '--days', '3')).exit).toBe(2);
      expect((await cli('codes', 'reset-limits')).exit).toBe(2);
      expect((await cli('codes')).exit).toBe(2);
      expect(await prisma.codeEmailBlock.count()).toBe(0);
    });

    it('list-capped: hesabı olan adres açık, hesapsız adres gizli; eski dizi listelenmez', async () => {
      const u = await registerAndVerify(h);
      await prisma.$executeRaw`
        INSERT INTO email_code_cap_streaks (target_email_hmac, last_capped_on, streak_days)
        VALUES (${targetEmailHmac(keys, u.email)}, '2026-12-15'::date, 3),
               (${targetEmailHmac(keys, 'yok@ornek.test')}, '2026-12-14'::date, 1),
               (${targetEmailHmac(keys, 'eski@ornek.test')}, '2026-12-10'::date, 5)`;
      const list = await cli('codes', 'list-capped');
      expect(list.exit).toBe(0);
      expect(list.out).toEqual([
        'Tavana ulaşan adres: 2',
        `  ${u.email}: 3 gün üst üste, son gün 2026-12-15`,
        '  (hesabı olmayan adres): 1 gün üst üste, son gün 2026-12-14',
      ]);
    });
  });
});

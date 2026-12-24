// Migration sonrası şema davranışı (K2, Toge Inumaki): elle yazılan CHECK'ler, kısmi/unique
// dizinler, FK ON DELETE zincirleri ve media_files trigger'ı. Kaynak: docs/kombin/schema.md.
//
// Bağlantı prisma/prisma.config.mjs ile aynı kaynaktan okunur: DATABASE_URL ortam değişkeni,
// yoksa varsa apps/api/.env (process.loadEnvFile; ortamdaki değeri ezmez). İkisi de yoksa
// testler atlanır; KOMBIN_REQUIRE_DB=1 ise atlanmaz, test HATA verir (CI'da sessiz atlama olmasın).
// Migration'lar o veritabanına uygulanmış olmalıdır (`npm run db:migrate:deploy -w @kombin/api`).
// Her test kendi transaction'ında çalışır ve sonunda ROLLBACK yapar: veritabanında hiçbir veri
// bırakmaz. Test ve geliştirme veritabanı içindir (sabit test kullanıcı adları kullanır; aynı
// adlar varsa çakışır). Beklenen hatalar SAVEPOINT ile yakalanır.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const envFile = resolve(import.meta.dirname, '../.env');
if (existsSync(envFile)) {
  process.loadEnvFile(envFile);
}
const databaseUrl = process.env.DATABASE_URL;
const requireDb = process.env.KOMBIN_REQUIRE_DB === '1';

describe.runIf(requireDb && !databaseUrl)('şema entegrasyonu: veritabanı zorunlu', () => {
  it('KOMBIN_REQUIRE_DB=1 iken DATABASE_URL (veya apps/api/.env) tanımlı olmalı', () => {
    expect.fail(
      'KOMBIN_REQUIRE_DB=1 ama DATABASE_URL yok (ortamda da apps/api/.env içinde de); şema testleri atlanmadı, başarısız sayıldı.',
    );
  });
});

type Q = <R extends pg.QueryResultRow = Record<string, unknown>>(
  sql: string,
  params?: unknown[],
) => Promise<R[]>;

interface DbError {
  code?: string;
  constraint?: string;
  message: string;
}

describe.skipIf(!databaseUrl)('şema entegrasyonu (DATABASE_URL)', () => {
  let client: pg.Client;

  beforeAll(async () => {
    client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    const { rows } = await client.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM _prisma_migrations
        WHERE migration_name IN ('20261214000000_init', '20261214000100_media_accounting')
          AND finished_at IS NOT NULL AND rolled_back_at IS NULL`,
    );
    if (rows[0]?.n !== '2') {
      throw new Error(
        "Kombin migration'ları uygulanmamış: önce `npm run db:migrate:deploy -w @kombin/api`.",
      );
    }
  });

  afterAll(async () => {
    await client?.end();
  });

  /** Testi tek transaction'da çalıştırır, sonunda her durumda geri alır. */
  async function tx(fn: (q: Q) => Promise<void>): Promise<void> {
    await client.query('BEGIN');
    try {
      await fn(async (sql, params) => (await client.query(sql, params)).rows);
    } finally {
      await client.query('ROLLBACK');
    }
  }

  /** İfadenin verilen kod (ve varsa kısıt adı) ile reddedildiğini doğrular; transaction sürer. */
  async function rejects(
    sql: string,
    params: unknown[],
    code: string,
    constraint?: string,
  ): Promise<void> {
    await client.query('SAVEPOINT expect_error');
    let err: DbError | undefined;
    try {
      await client.query(sql, params);
    } catch (e) {
      err = e as DbError;
    }
    await client.query('ROLLBACK TO SAVEPOINT expect_error');
    expect(err, `hata bekleniyordu: ${sql}`).toBeDefined();
    expect({ code: err?.code, constraint: err?.constraint }).toEqual({
      code,
      constraint: constraint ?? err?.constraint,
    });
  }

  // ---------- Sabit veri yardımcıları ----------

  const hex32 = `replace(gen_random_uuid()::text, '-', '')`;
  const bytes32 = (b = 1) => Buffer.alloc(32, b);

  async function user(q: Q, name: string, role = 'USER'): Promise<string> {
    await q(`INSERT INTO usernames (username_key) VALUES (lower($1))`, [name]);
    const rows = await q<{ id: string }>(
      `INSERT INTO users (email, username, username_key, display_name, password_hash, role,
                          email_verified_at, age_check_passed_at, updated_at)
       VALUES (lower($1) || '@example.test', $1, lower($1), 'Ad', 'h', $2::"UserRole", now(), now(), now())
       RETURNING id`,
      [name, role],
    );
    return rows[0]!.id;
  }

  async function item(q: Q, owner: string, status = 'PROCESSING'): Promise<string> {
    const ready = status === 'READY';
    const rows = await q<{ id: string }>(
      `INSERT INTO wardrobe_items (owner_id, client_upload_id, status, cleanup_status, ready_at, updated_at)
       VALUES ($1, gen_random_uuid(), $2::"ProcessingStatus",
               CASE WHEN $3 THEN 'PENDING'::"CleanupStatus" END, CASE WHEN $3 THEN now() END, now())
       RETURNING id`,
      [owner, status, ready],
    );
    return rows[0]!.id;
  }

  async function media(
    q: Q,
    owner: string,
    kind: string,
    link: { item?: string; cutout?: string; share?: string; copy?: string },
    large = 0,
    small = 0,
  ): Promise<string> {
    const prefixes: Readonly<Record<string, string>> = {
      ITEM_PHOTO: 'items',
      ITEM_CUTOUT: 'cutouts',
      SHARE_PHOTO: 'shares',
      SHARE_ITEM_COPY: 'copies',
    };
    const prefix = prefixes[kind];
    const rows = await q<{ id: string }>(
      `INSERT INTO media_files (owner_id, kind, wardrobe_item_id, cutout_item_id, share_id, share_item_copy_id,
                                storage_key, large_bytes, small_bytes)
       VALUES ($1, $2::"MediaKind", $3, $4, $5, $6, $7 || '/' || ${hex32}, $8, $9)
       RETURNING id`,
      [
        owner,
        kind,
        link.item ?? null,
        link.cutout ?? null,
        link.share ?? null,
        link.copy ?? null,
        prefix,
        large,
        small,
      ],
    );
    return rows[0]!.id;
  }

  async function wearLog(q: Q, owner: string): Promise<string> {
    const rows = await q<{ id: string }>(
      `INSERT INTO wear_logs (user_id, local_date, outfit_key, activity, manual_season)
       VALUES ($1, current_date, $2, 'CASUAL', 'SUMMER') RETURNING id`,
      [owner, bytes32(Math.floor(Math.random() * 255))],
    );
    return rows[0]!.id;
  }

  async function share(
    q: Q,
    author: string,
    wearLogId: string | null,
    status = 'PROCESSING',
  ): Promise<string> {
    const rows = await q<{ id: string }>(
      `INSERT INTO shares (author_id, client_request_id, wear_log_id, activity, manual_season, status, updated_at)
       VALUES ($1, gen_random_uuid(), $2, 'CASUAL', 'SUMMER', $3::"ProcessingStatus", now()) RETURNING id`,
      [author, wearLogId, status],
    );
    return rows[0]!.id;
  }

  async function usage(q: Q): Promise<{ total: string; share: string }> {
    const rows = await q<{ total: string; share: string }>(
      `SELECT total_bytes::text AS total, share_bytes::text AS share FROM media_usage WHERE id = 1`,
    );
    return rows[0]!;
  }

  // ---------- Kurulum ----------

  it('ICU Türkçe harmanlaması var ve media_usage tek satırla kurulu', async () => {
    await tx(async (q) => {
      const sorted = await q<{ w: string }>(
        `SELECT w FROM (VALUES ('ı'), ('i'), ('h'), ('ç'), ('c'), ('d')) v(w) ORDER BY w COLLATE "tr-TR-x-icu"`,
      );
      expect(sorted.map((r) => r.w)).toEqual(['c', 'ç', 'd', 'h', 'ı', 'i']);
      const rows = await q<{ id: number }>(`SELECT id FROM media_usage`);
      expect(rows).toEqual([{ id: 1 }]);
      await rejects(
        `INSERT INTO media_usage (id) VALUES (2)`,
        [],
        '23514',
        'media_usage_singleton_chk',
      );
    });
  });

  // ---------- 3.1 Hesap ----------

  it('user_preferences.avatar_id yalnız NULL veya 1..20', async () => {
    await tx(async (q) => {
      const u = await user(q, 'avatar_u');
      await q(`INSERT INTO user_preferences (user_id, updated_at) VALUES ($1, now())`, [u]);
      for (const ok of [null, 1, 20]) {
        await q(`UPDATE user_preferences SET avatar_id = $2 WHERE user_id = $1`, [u, ok]);
      }
      for (const bad of [0, 21, -1]) {
        await rejects(
          `UPDATE user_preferences SET avatar_id = $2 WHERE user_id = $1`,
          [u, bad],
          '23514',
          'user_preferences_avatar_id_chk',
        );
      }
    });
  });

  it('users: e-posta küçük harf, ad anahtarı, tek sahip, askıdaki hesap USER', async () => {
    await tx(async (q) => {
      await q(`INSERT INTO usernames (username_key) VALUES ('mixed_case')`);
      await rejects(
        `INSERT INTO users (email, username, username_key, display_name, password_hash, age_check_passed_at, updated_at)
         VALUES ('Ali@example.test', 'Mixed_Case', 'mixed_case', 'Ad', 'h', now(), now())`,
        [],
        '23514',
        'users_email_lowercase_chk',
      );
      await rejects(
        `INSERT INTO users (email, username, username_key, display_name, password_hash, age_check_passed_at, updated_at)
         VALUES ('a@example.test', 'Other', 'mixed_case', 'Ad', 'h', now(), now())`,
        [],
        '23514',
        'users_username_key_chk',
      );
      await rejects(
        `INSERT INTO users (email, username, username_key, display_name, password_hash, age_check_passed_at, updated_at)
         VALUES ('a@example.test', 'Mixed_Case', 'mixed_case', '   ', 'h', now(), now())`,
        [],
        '23514',
        'users_display_name_chk',
      );
      // Dolu bir geliştirme veritabanında var olan sahip bu transaction içinde geçici düşürülür.
      await q(`UPDATE users SET role = 'USER' WHERE role = 'OWNER'`);
      await user(q, 'owner_one', 'OWNER');
      await q(`INSERT INTO usernames (username_key) VALUES ('owner_two')`);
      await rejects(
        `INSERT INTO users (email, username, username_key, display_name, password_hash, role, age_check_passed_at, updated_at)
         VALUES ('o2@example.test', 'owner_two', 'owner_two', 'Ad', 'h', 'OWNER', now(), now())`,
        [],
        '23505',
        'users_single_owner_key',
      );
      const mod = await user(q, 'mod_one', 'MODERATOR');
      await rejects(
        `UPDATE users SET suspended_at = now() WHERE id = $1`,
        [mod],
        '23514',
        'users_suspended_consistency_chk',
      );
      await q(
        `UPDATE users SET suspended_at = now(), role = 'USER', suspended_was_moderator = true WHERE id = $1`,
        [mod],
      );
    });
  });

  it('usernames: biçim, silinmiş hesap kilidi ayırma olamaz, hesaplı ad satırı silinemez (RESTRICT)', async () => {
    await tx(async (q) => {
      await rejects(
        `INSERT INTO usernames (username_key) VALUES ('Ali')`,
        [],
        '23514',
        'usernames_key_format_chk',
      );
      await rejects(
        `INSERT INTO usernames (username_key, account_deleted_at, reserved_until) VALUES ('kilit', now(), now() + interval '1 hour')`,
        [],
        '23514',
        'usernames_lock_vs_reservation_chk',
      );
      await rejects(
        `INSERT INTO usernames (username_key, reserved_until) VALUES ('uzun', now() + interval '26 hours')`,
        [],
        '23514',
        'usernames_reserved_window_chk',
      );
      await rejects(
        `INSERT INTO usernames (username_key, reserved_by_key_hash) VALUES ('ozet', $1)`,
        [bytes32()],
        '23514',
        'usernames_key_hash_chk',
      );
      await user(q, 'restrict_u');
      await rejects(
        `DELETE FROM usernames WHERE username_key = 'restrict_u'`,
        [],
        '23503',
        'users_username_key_fkey',
      );
    });
  });

  // ---------- 3.2 Kodlar ----------

  it('verification_codes: tuzak tutarlılığı, RESTRICT ve tuzağa çevirme sonrası silme', async () => {
    await tx(async (q) => {
      const u = await user(q, 'code_u');
      const insert = `INSERT INTO verification_codes (user_id, is_decoy, purpose, target_email_hmac, code_hmac,
                        requester_ip_hmac, expires_at)
                      VALUES ($1, $2, 'EMAIL_VERIFY', $3, $4, $5, now() + interval '15 minutes')`;
      await rejects(
        insert,
        [u, true, bytes32(1), bytes32(2), bytes32(3)],
        '23514',
        'verification_codes_decoy_chk',
      );
      await rejects(
        insert,
        [null, false, bytes32(1), bytes32(2), bytes32(3)],
        '23514',
        'verification_codes_decoy_chk',
      );
      await rejects(
        insert,
        [u, false, Buffer.alloc(31), bytes32(2), bytes32(3)],
        '23514',
        'verification_codes_hmac_len_chk',
      );
      await rejects(
        `INSERT INTO verification_codes (user_id, purpose, target_email_hmac, code_hmac, requester_ip_hmac, expires_at)
         VALUES ($1, 'PASSWORD_RESET', $2, $2, $2, now() + interval '61 minutes')`,
        [u, bytes32()],
        '23514',
        'verification_codes_ttl_chk',
      );
      await q(insert, [u, false, bytes32(1), bytes32(2), bytes32(3)]);
      // Aynı yuva (e-posta + amaç + IP) tek satır; tuzaklar da dahil.
      await rejects(
        insert,
        [null, true, bytes32(1), bytes32(9), bytes32(3)],
        '23505',
        'verification_codes_email_purpose_ip_key',
      );
      await rejects(
        `UPDATE verification_codes SET locked_at = now() WHERE user_id = $1`,
        [u],
        '23514',
        'verification_codes_locked_chk',
      );

      // Gerçek kod varken kullanıcı silinemez (rev. 1.4, K-3).
      await rejects(
        `DELETE FROM users WHERE id = $1`,
        [u],
        '23503',
        'verification_codes_user_id_fkey',
      );
      // schema.md 3.2 "Tuzağa çevirme" 2. adımı; sonra silme başarılı, satır kalır.
      await q(
        `UPDATE verification_codes SET is_decoy = true, user_id = NULL,
                code_hmac = sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8'))
          WHERE user_id = $1`,
        [u],
      );
      await rejects(
        `UPDATE verification_codes SET consumed_at = now() WHERE target_email_hmac = $1`,
        [bytes32(1)],
        '23514',
        'verification_codes_decoy_unconsumed_chk',
      );
      await q(`DELETE FROM users WHERE id = $1`, [u]);
      const left = await q(
        `SELECT 1 FROM verification_codes WHERE target_email_hmac = $1 AND is_decoy`,
        [bytes32(1)],
      );
      expect(left).toHaveLength(1);
    });
  });

  it('rate_limit_counters: IP içeren satır 25 saatten uzun yaşayamaz, kural adı biçimi', async () => {
    await tx(async (q) => {
      const ins = `INSERT INTO rate_limit_counters (rule, key_type, key_hash, window_start, expires_at)
                   VALUES ($1, $2::"RateLimitKeyType", $3, now(), now() + $4::interval)`;
      await rejects(
        ins,
        ['register_ip_hour', 'IP', bytes32(), '26 hours'],
        '23514',
        'rate_limit_counters_ip_retention_chk',
      );
      await q(ins, ['upload_crash_day', 'USER', bytes32(), '26 hours']);
      await rejects(
        ins,
        ['upload_crash_day', 'USER', bytes32(2), '9 days'],
        '23514',
        'rate_limit_counters_retention_chk',
      );
      await rejects(
        ins,
        ['Upper', 'USER', bytes32(3), '1 hour'],
        '23514',
        'rate_limit_counters_rule_format_chk',
      );
      await rejects(
        ins,
        ['a'.repeat(36), 'USER', bytes32(3), '1 hour'],
        '23514',
        'rate_limit_counters_rule_format_chk',
      );
    });
  });

  // ---------- 3.3 Gardırop ve medya ----------

  it('wardrobe_items: dizi kolonları NOT NULL, renk/etiket tutarlılığı', async () => {
    await tx(async (q) => {
      const u = await user(q, 'wardrobe_u');
      await rejects(
        `INSERT INTO wardrobe_items (owner_id, client_upload_id, colors, updated_at) VALUES ($1, gen_random_uuid(), NULL, now())`,
        [u],
        '23502',
      );
      const i = await item(q, u);
      await rejects(
        `UPDATE wardrobe_items SET colors = '{RED,BLUE,BLACK}' WHERE id = $1`,
        [i],
        '23514',
        'wardrobe_items_colors_len_chk',
      );
      await rejects(
        `UPDATE wardrobe_items SET is_tagged = true WHERE id = $1`,
        [i],
        '23514',
        'wardrobe_items_tagged_chk',
      );
      await q(
        `UPDATE wardrobe_items SET category = 'TOP', colors = '{RED}', seasons = '{SUMMER}', is_tagged = true WHERE id = $1`,
        [i],
      );
      await rejects(
        `UPDATE wardrobe_items SET open_attempts = 11 WHERE id = $1`,
        [i],
        '23514',
        'wardrobe_items_open_attempts_chk',
      );
    });
  });

  it("wardrobe_items: temizleme durumu yalnız READY'de, kurulum özeti son durumda kalamaz", async () => {
    await tx(async (q) => {
      const u = await user(q, 'cleanup_u');
      const i = await item(q, u);
      await rejects(`UPDATE wardrobe_items SET status = 'READY' WHERE id = $1`, [i], '23514');
      await rejects(
        `UPDATE wardrobe_items SET cleanup_status = 'PENDING' WHERE id = $1`,
        [i],
        '23514',
        'wardrobe_items_cleanup_status_chk',
      );
      await q(`UPDATE wardrobe_items SET uploader_install_hash = $2 WHERE id = $1`, [i, bytes32()]);
      await q(
        `UPDATE wardrobe_items SET status = 'READY', cleanup_status = 'PENDING', ready_at = now() WHERE id = $1`,
        [i],
      );
      await rejects(
        `UPDATE wardrobe_items SET cleanup_status = 'DONE' WHERE id = $1`,
        [i],
        '23514',
        'wardrobe_items_install_hash_chk',
      );
      await q(
        `UPDATE wardrobe_items SET cleanup_status = 'DONE', uploader_install_hash = NULL WHERE id = $1`,
        [i],
      );

      // FAILED parçada (cleanup_status NULL) özet kalamaz: düz "=" ile NULL olup geçerdi.
      const f = await item(q, u);
      await q(`UPDATE wardrobe_items SET uploader_install_hash = $2 WHERE id = $1`, [f, bytes32()]);
      await rejects(
        `UPDATE wardrobe_items SET status = 'FAILED' WHERE id = $1`,
        [f],
        '23514',
        'wardrobe_items_install_hash_chk',
      );
      await q(
        `UPDATE wardrobe_items SET status = 'FAILED', uploader_install_hash = NULL WHERE id = $1`,
        [f],
      );
      await rejects(
        `UPDATE wardrobe_items SET cutout_open_attempts = -1 WHERE id = $1`,
        [f],
        '23514',
        'wardrobe_items_cutout_attempts_chk',
      );
    });
  });

  it('media_files: parça başına tek kesik görüntü, tür ↔ bağ kolonu, anahtar biçimleri', async () => {
    await tx(async (q) => {
      const u = await user(q, 'media_u');
      const i = await item(q, u, 'READY');
      await media(q, u, 'ITEM_PHOTO', { item: i });
      await media(q, u, 'ITEM_CUTOUT', { cutout: i });
      await rejects(
        `INSERT INTO media_files (owner_id, kind, cutout_item_id, storage_key) VALUES ($1, 'ITEM_CUTOUT', $2, 'cutouts/' || ${hex32})`,
        [u, i],
        '23505',
        'media_files_cutout_item_id_key',
      );
      const j = await item(q, u, 'READY');
      await rejects(
        `INSERT INTO media_files (owner_id, kind, wardrobe_item_id, storage_key) VALUES ($1, 'ITEM_CUTOUT', $2, 'cutouts/' || ${hex32})`,
        [u, j],
        '23514',
        'media_files_owner_link_chk',
      );
      await rejects(
        `INSERT INTO media_files (owner_id, kind, wardrobe_item_id, cutout_item_id, storage_key)
         VALUES ($1, 'ITEM_CUTOUT', $2, $2, 'cutouts/' || ${hex32})`,
        [u, j],
        '23514',
        'media_files_owner_link_chk',
      );
      await rejects(
        `INSERT INTO media_files (owner_id, kind, cutout_item_id, storage_key) VALUES ($1, 'ITEM_CUTOUT', $2, '../etc/passwd')`,
        [u, j],
        '23514',
        'media_files_storage_key_chk',
      );
      await rejects(
        `INSERT INTO media_files (owner_id, kind, cutout_item_id, storage_key, upload_key)
         VALUES ($1, 'ITEM_CUTOUT', $2, 'cutouts/' || ${hex32}, 'tmp/x')`,
        [u, j],
        '23514',
        'media_files_upload_key_chk',
      );
      await rejects(
        `INSERT INTO media_files (owner_id, kind, cutout_item_id, storage_key, upload_key, processed_at)
         VALUES ($1, 'ITEM_CUTOUT', $2, 'cutouts/' || ${hex32}, 'uploads/' || ${hex32}, now())`,
        [u, j],
        '23514',
        'media_files_processed_chk',
      );
    });
  });

  it('trigger: kota sayacı türe göre, silmede kuyruk; parça silinince fotoğraf ve kesik görüntü cascade', async () => {
    await tx(async (q) => {
      const before = await usage(q);
      const u = await user(q, 'trigger_u');
      const i = await item(q, u, 'READY');
      await media(q, u, 'ITEM_PHOTO', { item: i }, 1000, 100);
      await media(q, u, 'ITEM_CUTOUT', { cutout: i }, 500, 50);
      const s = await share(q, u, null, 'READY');
      await media(q, u, 'SHARE_PHOTO', { share: s }, 2000, 200);

      let now = await usage(q);
      expect(BigInt(now.total) - BigInt(before.total)).toBe(3850n);
      expect(BigInt(now.share) - BigInt(before.share)).toBe(2200n); // kesik görüntü paylaşım payına girmez

      // İşleme sonucu UPDATE OF large_bytes, small_bytes da sayılır.
      await q(`UPDATE media_files SET large_bytes = 600 WHERE cutout_item_id = $1`, [i]);
      now = await usage(q);
      expect(BigInt(now.total) - BigInt(before.total)).toBe(3950n);

      const queueBefore = await q<{ n: string }>(
        `SELECT count(*)::text AS n FROM media_deletion_queue`,
      );
      await q(`DELETE FROM wardrobe_items WHERE id = $1`, [i]);
      const left = await q(`SELECT kind FROM media_files WHERE owner_id = $1 ORDER BY kind`, [u]);
      expect(left).toEqual([{ kind: 'SHARE_PHOTO' }]);
      const queueAfter = await q<{ n: string }>(
        `SELECT count(*)::text AS n FROM media_deletion_queue`,
      );
      expect(Number(queueAfter[0]!.n) - Number(queueBefore[0]!.n)).toBe(2);
      now = await usage(q);
      expect(BigInt(now.total) - BigInt(before.total)).toBe(2200n);
      expect(BigInt(now.share) - BigInt(before.share)).toBe(2200n);
    });
  });

  // ---------- 3.4 / 3.5 Paylaşım ----------

  it('shares: bir giyim kaydı en çok bir FAILED olmayan paylaşım; kayıt silinince bağ SET NULL', async () => {
    await tx(async (q) => {
      const u = await user(q, 'share_u');
      const w = await wearLog(q, u);
      const s1 = await share(q, u, w);
      await rejects(
        `INSERT INTO shares (author_id, client_request_id, wear_log_id, activity, manual_season, updated_at)
         VALUES ($1, gen_random_uuid(), $2, 'CASUAL', 'SUMMER', now())`,
        [u, w],
        '23505',
        'shares_wear_log_active_key',
      );
      await q(`UPDATE shares SET status = 'FAILED' WHERE id = $1`, [s1]);
      const s2 = await share(q, u, w);
      await q(`DELETE FROM wear_logs WHERE id = $1`, [w]);
      const rows = await q<{ id: string; wear_log_id: string | null }>(
        `SELECT id, wear_log_id FROM shares WHERE id IN ($1, $2) ORDER BY id`,
        [s1, s2],
      );
      expect(rows.every((r) => r.wear_log_id === null)).toBe(true);
      expect(rows).toHaveLength(2);
      await rejects(
        `UPDATE shares SET visibility = 'AUTO_HIDDEN' WHERE id = $1`,
        [s2],
        '23514',
        'shares_auto_hidden_chk',
      );
      await rejects(
        `UPDATE shares SET temp_max_c = 20 WHERE id = $1`,
        [s2],
        '23514',
        'shares_weather_chk',
      );
    });
  });

  it("notifications: biçim CHECK'i ve paylaşım başına tek beğeni satırı", async () => {
    await tx(async (q) => {
      const a = await user(q, 'notif_a');
      const s = await share(q, a, null, 'READY');
      await q(
        `INSERT INTO notifications (recipient_id, type, share_id) VALUES ($1, 'SHARE_LIKE', $2)`,
        [a, s],
      );
      await rejects(
        `INSERT INTO notifications (recipient_id, type, share_id) VALUES ($1, 'SHARE_LIKE', $2)`,
        [a, s],
        '23505',
        'notifications_share_like_key',
      );
      // Kısmi unique dizin ON CONFLICT hakemi olarak kullanılabilir (schema.md 3.7 Kurallar).
      await q(
        `INSERT INTO notifications (recipient_id, type, share_id) VALUES ($1, 'SHARE_LIKE', $2)
         ON CONFLICT (share_id) WHERE type = 'SHARE_LIKE' DO UPDATE SET sort_at = now(), read_at = NULL`,
        [a, s],
      );
      await rejects(
        `INSERT INTO notifications (recipient_id, type, share_id, actor_id) VALUES ($1, 'SHARE_REMOVED', NULL, $1)`,
        [a],
        '23514',
        'notifications_shape_chk',
      );
    });
  });

  // ---------- 3.6 Arkadaşlık ----------

  it('friendships sıralı çift, friend_requests bekleyen çift tekil, user_blocks kendine olamaz', async () => {
    await tx(async (q) => {
      const a = await user(q, 'friend_a');
      const b = await user(q, 'friend_b');
      const [low, high] = [a, b].sort();
      await rejects(
        `INSERT INTO friendships (user_low_id, user_high_id) VALUES ($1, $2)`,
        [high, low],
        '23514',
        'friendships_order_chk',
      );
      await q(`INSERT INTO friendships (user_low_id, user_high_id) VALUES ($1, $2)`, [low, high]);
      await q(`INSERT INTO friend_requests (sender_id, recipient_id) VALUES ($1, $2)`, [a, b]);
      await rejects(
        `INSERT INTO friend_requests (sender_id, recipient_id) VALUES ($1, $2)`,
        [a, b],
        '23505',
        'friend_requests_pending_pair_key',
      );
      await q(
        `UPDATE friend_requests SET status = 'WITHDRAWN', resolved_at = now() WHERE sender_id = $1`,
        [a],
      );
      await q(`INSERT INTO friend_requests (sender_id, recipient_id) VALUES ($1, $2)`, [a, b]);
      await rejects(
        `INSERT INTO friend_requests (sender_id, recipient_id) VALUES ($1, $1)`,
        [a],
        '23514',
        'friend_requests_not_self_chk',
      );
      await rejects(
        `INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $1)`,
        [a],
        '23514',
        'user_blocks_not_self_chk',
      );
    });
  });

  // ---------- 3.8 Moderasyon ----------

  it('moderasyon: tek açık kayıt (ON CONFLICT), neden ↔ tür, bileşik FK tür tutarlılığı', async () => {
    await tx(async (q) => {
      const author = await user(q, 'mod_author');
      const reporter = await user(q, 'mod_reporter');
      const s = await share(q, author, null, 'READY');
      const openCase = `INSERT INTO moderation_cases (target_type, share_id, target_user_id, target_username)
                        VALUES ('SHARE', $1, $2, 'mod_author')
                        ON CONFLICT (share_id) WHERE status = 'OPEN' DO NOTHING RETURNING id`;
      const first = await q<{ id: string }>(openCase, [s, author]);
      const second = await q<{ id: string }>(openCase, [s, author]);
      expect(first).toHaveLength(1);
      expect(second).toHaveLength(0);
      const caseId = first[0]!.id;

      await rejects(
        `INSERT INTO reports (case_id, target_type, reporter_id, reason) VALUES ($1, 'SHARE', $2, 'INAPPROPRIATE_NAME')`,
        [caseId, reporter],
        '23514',
        'reports_reason_chk',
      );
      await rejects(
        `INSERT INTO reports (case_id, target_type, reporter_id, reason, friend_requests_30d)
         VALUES ($1, 'USER', $2, 'OTHER', 0)`,
        [caseId, reporter],
        '23503',
        'reports_case_id_target_type_fkey',
      );
      await q(
        `INSERT INTO reports (case_id, target_type, reporter_id, reason) VALUES ($1, 'SHARE', $2, 'SPAM')`,
        [caseId, reporter],
      );
      await rejects(
        `UPDATE moderation_cases SET status = 'RESOLVED' WHERE id = $1`,
        [caseId],
        '23514',
        'moderation_cases_state_chk',
      );
      await rejects(
        `INSERT INTO moderation_actions (case_id, action, actor_type, actor_username, target_username, retention_starts_at)
         VALUES ($1, 'AUTO_HIDE', 'MODERATOR', 'mod', 'x', now())`,
        [caseId],
        '23514',
        'moderation_actions_actor_chk',
      );
      await q(
        `INSERT INTO moderation_actions (case_id, action, actor_type, target_user_id, target_username, report_count, retention_starts_at)
         VALUES ($1, 'AUTO_HIDE', 'SYSTEM', $2, 'mod_author', 3, now())`,
        [caseId, author],
      );
    });
  });

  // ---------- Silme zincirleri (schema.md bölüm 5) ----------

  it('hesap silme: kullanıcı verisi cascade, moderasyon kayıtları SET NULL ile kalır, ad kilitlenir', async () => {
    await tx(async (q) => {
      const victim = await user(q, 'delete_me');
      const other = await user(q, 'delete_other');
      const i = await item(q, victim, 'READY');
      await media(q, victim, 'ITEM_PHOTO', { item: i }, 10, 1);
      const s = await share(q, victim, null, 'READY');
      await q(`INSERT INTO share_likes (share_id, user_id) VALUES ($1, $2)`, [s, other]);
      const otherShare = await share(q, other, null, 'READY');
      const c = await q<{ id: string }>(
        `INSERT INTO moderation_cases (target_type, share_id, target_user_id, target_username)
         VALUES ('SHARE', $1, $2, 'delete_other') RETURNING id`,
        [otherShare, other],
      );
      await q(
        `INSERT INTO reports (case_id, target_type, reporter_id, reason) VALUES ($1, 'SHARE', $2, 'SPAM')`,
        [c[0]!.id, victim],
      );
      await q(
        `INSERT INTO moderation_actions (case_id, action, actor_type, actor_id, actor_username, target_user_id, target_username, retention_starts_at)
         VALUES ($1, 'VIEW_CASE', 'MODERATOR', $2, 'delete_me', $3, 'delete_other', now())`,
        [c[0]!.id, victim, other],
      );

      // bölüm 5: ad satırı kilitlenir (silmeden 2 yıl, karar 57), sonra hesap silinir
      await q(
        `UPDATE usernames SET account_deleted_at = now(), reserved_until = NULL, reserved_by_key_hash = NULL
          WHERE username_key = 'delete_me'`,
      );
      await q(`DELETE FROM users WHERE id = $1`, [victim]);

      const count = async (sql: string, p: unknown[]) =>
        Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM ${sql}`, p))[0]!.n);
      expect(await count(`wardrobe_items WHERE owner_id = $1`, [victim])).toBe(0);
      expect(await count(`media_files WHERE owner_id = $1`, [victim])).toBe(0);
      expect(await count(`shares WHERE author_id = $1`, [victim])).toBe(0);
      expect(await count(`share_likes WHERE share_id = $1`, [s])).toBe(0);
      expect(await count(`reports WHERE case_id = $1 AND reporter_id IS NULL`, [c[0]!.id])).toBe(1);
      expect(
        await count(
          `moderation_actions WHERE case_id = $1 AND actor_id IS NULL AND actor_username = 'delete_me'`,
          [c[0]!.id],
        ),
      ).toBe(1);
      expect(
        await count(
          `usernames WHERE username_key = 'delete_me' AND account_deleted_at IS NOT NULL`,
          [],
        ),
      ).toBe(1);
      expect(await count(`users WHERE id = $1`, [other])).toBe(1);
    });
  });
});

// E-posta adaptörleri ve metinleri (veritabanısız). Brevo'ya canlı çağrı yapılmaz; `fetch` sahtedir.
import { describe, expect, it } from 'vitest';
import {
  BREVO_ENDPOINT,
  BrevoEmailSender,
  ConsoleEmailSender,
  DisabledEmailSender,
  EmailSendError,
  createEmailSender,
} from '../src/email/sender.ts';
import {
  accountNoticeEmail,
  codeEmail,
  loginFailuresAlertEmail,
  moderationAlertEmail,
  OPS_ALERT_TEXTS,
  opsAlertEmail,
} from '../src/email/templates.ts';
import { ageAtLeast, isKnownTimeZone, todayIn } from '../src/auth/dates.ts';
import { networkBlockKey } from '../src/auth/keys.ts';
import { BOSS_MAINTENANCE_SEC, BOSS_SUPERVISE_SEC } from '../src/jobs/constants.ts';
import { EMAIL_QUEUE_OPTIONS } from '../src/jobs/email.ts';
import { ORPHAN_BRAKE_ALERT, ORPHAN_MAX_RATIO } from '../src/jobs/media-reconcile.ts';
import { JOBS } from '../src/jobs/queues.ts';
import { ensureQueue, QueuePolicyMismatch } from '../src/jobs/registry.ts';

const MAIL = { to: 'ayse@ornek.test', subject: 'Konu', text: 'Metin' };

function fakeFetch(status: number, calls: { url: string; init: RequestInit }[] = []): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(status === 201 ? '{"messageId":"x"}' : '{}', { status });
  }) as unknown as typeof fetch;
}

describe('Brevo adaptörü', () => {
  it('işlem e-postası ucuna anahtar başlığı ve gönderen adıyla gönderir', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const sender = new BrevoEmailSender({
      apiKey: 'anahtar',
      from: 'bildirim@giydirio.test',
      fetch: fakeFetch(201, calls),
    });
    await sender.send(MAIL);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(BREVO_ENDPOINT);
    expect((calls[0]!.init.headers as Record<string, string>)['api-key']).toBe('anahtar');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      sender: { name: 'Giydirio', email: 'bildirim@giydirio.test' },
      to: [{ email: 'ayse@ornek.test' }],
      subject: 'Konu',
      textContent: 'Metin',
    });
  });

  it.each([
    [402, 'daily_limit'],
    [429, 'transient'],
    [503, 'transient'],
    [400, 'rejected'],
    [401, 'rejected'],
  ] as const)('HTTP %i → %s', async (status, kind) => {
    const sender = new BrevoEmailSender({
      apiKey: 'k',
      from: 'a@b.test',
      fetch: fakeFetch(status),
    });
    const err = await sender.send(MAIL).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EmailSendError);
    expect((err as EmailSendError).kind).toBe(kind);
    // Hata mesajı adres taşımaz.
    expect(String((err as Error).message)).not.toContain('ayse');
  });

  it('ağ hatası geçicidir', async () => {
    const sender = new BrevoEmailSender({
      apiKey: 'k',
      from: 'a@b.test',
      fetch: (async () => {
        throw new TypeError('fetch failed');
      }) as unknown as typeof fetch,
    });
    const err = await sender.send(MAIL).catch((e: unknown) => e);
    expect((err as EmailSendError).kind).toBe('transient');
  });

  it('seçim: brevo / console / disabled', async () => {
    expect(
      createEmailSender({ emailTransport: 'brevo', brevoApiKey: 'k', emailFrom: 'a@b.test' }).name,
    ).toBe('brevo');
    expect(() =>
      createEmailSender({ emailTransport: 'brevo', brevoApiKey: null, emailFrom: 'a@b.test' }),
    ).toThrow();
    expect(
      createEmailSender({ emailTransport: 'console', brevoApiKey: null, emailFrom: 'a@b.test' })
        .name,
    ).toBe('console');
    await expect(new DisabledEmailSender().send()).rejects.toMatchObject({ kind: 'rejected' });
    const lines: string[] = [];
    await new ConsoleEmailSender((l) => lines.push(l)).send(MAIL);
    expect(lines.join('')).toContain('Kime: ayse@ornek.test');
  });
});

describe('e-posta metinleri', () => {
  it('konu ürün adıyla; kod ve süre doğru', () => {
    const verify = codeEmail({
      to: 'a@b.test',
      code: '048213',
      purpose: 'EMAIL_VERIFY',
      registration: true,
    });
    expect(verify.subject).toMatch(/^Giydirio /);
    expect(verify.text).toContain('048213');
    expect(verify.text).toContain('15 dakika');
    // Ö-3 (rev. 1.9.2): başkasının açtığı hesabı doğrulamaya karşı uyarı.
    expect(verify.text).toContain("Bu hesabı sen açmadıysan kodu girme; 'Şifremi unuttum'");
    const reset = codeEmail({
      to: 'a@b.test',
      code: '111222',
      purpose: 'PASSWORD_RESET',
      registration: false,
    });
    expect(reset.text).toContain('1 saat');
    // Küçük 4: kod konu satırında yok (bildirim önizlemesi), yalnız gövdede.
    expect(verify.subject).toBe('Giydirio doğrulama kodun');
    expect(reset.subject).toBe('Giydirio şifre sıfırlama kodun');
    expect(reset.text).toContain('111222');
    expect(`${verify.subject}${reset.subject}`).not.toMatch(/\d/);
    for (const kind of ['ALREADY_REGISTERED', 'REGISTRATION_BLOCKED', 'CODE_LOCKOUT'] as const) {
      const mail = accountNoticeEmail('a@b.test', kind, 'destek@x.test');
      expect(mail.subject).toMatch(/^Giydirio: /);
    }
    expect(accountNoticeEmail('a@b.test', 'ALREADY_REGISTERED', 'd@x.test').text).toContain(
      'Bu adresle zaten bir hesabın var. Giriş yap veya şifreni sıfırla.',
    );
    expect(accountNoticeEmail('a@b.test', 'REGISTRATION_BLOCKED', 'd@x.test').text).toContain(
      'd@x.test',
    );
    expect(loginFailuresAlertEmail('a@b.test').subject).toMatch(/^Giydirio: /);
  });

  it('Y1j onaylı metinler: moderatör konusu, "100+" kuralı, quota_80 düz kesme işareti', () => {
    // KOMBIN-MODERASYON-03: iki noktadan sonra büyük harf; gövdede yalnız sayı.
    const mail = moderationAlertEmail('m@b.test', 3, false);
    expect(mail.subject).toBe('Giydirio: Bekleyen şikayet var');
    expect(mail.text).toContain('İncelemeni bekleyen 3 şikayet kaydı var.');
    expect(mail.text).not.toContain('4 saat');
    expect(moderationAlertEmail('m@b.test', 100, false).text).toContain('bekleyen 100 şikayet');
    expect(moderationAlertEmail('m@b.test', 101, true).text).toContain('bekleyen 100+ şikayet');
    expect(OPS_ALERT_TEXTS['quota_80']).toBe("Giydirio medya kotasının %80'i doldu.");
    // Bütün e-posta metinlerinde kesme işareti düz `'` (tipografik ’ yok).
    expect(Object.values(OPS_ALERT_TEXTS).join('')).not.toContain('’');
  });

  it('A34 K-2 orphan_brake: onaylı metnin tamamı; yüzdesi ORPHAN_MAX_RATIO ile aynı', () => {
    // requirements "Onaylı arayüz metinleri (Y1j)", rev. 16.46.4.
    const approved =
      "Haftalık medya denetimi, medya dosyalarının %5'inden fazlasının veritabanında kaydı olmadığını buldu ve güvenlik için hiçbir dosyayı silmedi. Sunucu işçisi (worker) doğru veritabanına ve medya klasörüne bağlı mı, son geri yükleme tamamlandı mı, denetle. Ölçülen değer, kaydı olmayan dosyaların yüzdesidir.";
    expect(opsAlertEmail('a@b.test', ORPHAN_BRAKE_ALERT, 33.33)).toEqual({
      to: 'a@b.test',
      subject: 'Giydirio: sunucu uyarısı',
      text: `${approved}\n\nÖlçülen değer: 33.33\n\nAyrıntı panelde (GET /api/v1/ops/status).\n`,
    });
    const percents = [...OPS_ALERT_TEXTS[ORPHAN_BRAKE_ALERT]!.matchAll(/%(\d+(?:[.,]\d+)?)/g)];
    expect(percents).toHaveLength(1);
    expect(Number(percents[0]![1]!.replace(',', '.'))).toBeCloseTo(ORPHAN_MAX_RATIO * 100, 10);
  });
});

describe('kuyruk ayarları (küçük 5)', () => {
  it('ensureQueue: yoksa oluşturur; varsa ayarı günceller (policy/partition hariç)', async () => {
    const calls: unknown[][] = [];
    let exists = false;
    const boss = {
      getQueue: async () => (exists ? ({ name: 'q' } as never) : null),
      createQueue: async (...args: unknown[]) => {
        calls.push(['create', ...args]);
      },
      updateQueue: async (...args: unknown[]) => {
        calls.push(['update', ...args]);
      },
    };
    const options = { ...EMAIL_QUEUE_OPTIONS[JOBS.emailCode], policy: 'standard' as const };
    expect(await ensureQueue(boss, JOBS.emailCode, options)).toBe('created');
    exists = true;
    expect(await ensureQueue(boss, JOBS.emailCode, options)).toBe('updated');
    expect(calls[0]).toEqual(['create', JOBS.emailCode, options]);
    expect(calls[1]).toEqual([
      'update',
      JOBS.emailCode,
      { ...EMAIL_QUEUE_OPTIONS[JOBS.emailCode] },
    ]);
  });

  it.each([JOBS.emailCode, JOBS.emailAccount] as const)(
    'A29 Ö-1 %s: bekleyen ve biten iş, bakım gecikmesi dahil 1 saati aşmaz',
    (name) => {
      const { retentionSeconds, deleteAfterSeconds } = EMAIL_QUEUE_OPTIONS[name];
      const maintenanceDelay = BOSS_MAINTENANCE_SEC + BOSS_SUPERVISE_SEC;
      // 0, pg-boss'ta silmeyi kapatır.
      expect(deleteAfterSeconds).toBeGreaterThan(0);
      expect(deleteAfterSeconds + maintenanceDelay).toBeLessThan(3600);
      expect(retentionSeconds + maintenanceDelay).toBeLessThan(3600);
    },
  );

  it('K5 K-4 ensureQueue: var olan kuyruğun policy/partition farkı açılışta hata, güncelleme yapılmaz', async () => {
    let existing: { name: string; policy?: string; partition?: boolean } = { name: 'q' };
    const updates: unknown[] = [];
    const boss = {
      getQueue: async () => existing as never,
      createQueue: async () => {},
      updateQueue: async (...args: unknown[]) => {
        updates.push(args);
      },
    };
    const exclusive = { policy: 'exclusive' as const, retryLimit: 2 };
    await expect(ensureQueue(boss, JOBS.itemCutout, exclusive)).rejects.toMatchObject({
      name: 'QueuePolicyMismatch',
      field: 'policy',
      expected: 'exclusive',
      actual: 'standard',
    });
    existing = { name: 'q', policy: 'exclusive', partition: true };
    await expect(ensureQueue(boss, JOBS.itemCutout, exclusive)).rejects.toBeInstanceOf(
      QueuePolicyMismatch,
    );
    expect(updates).toEqual([]);
    existing = { name: 'q', policy: 'exclusive', partition: false };
    expect(await ensureQueue(boss, JOBS.itemCutout, exclusive)).toBe('updated');
    expect(updates).toEqual([[JOBS.itemCutout, { retryLimit: 2 }]]);
  });
});

describe('yardımcılar', () => {
  it('saat dilimi, yerel gün ve yaş', () => {
    expect(isKnownTimeZone('Europe/Istanbul')).toBe(true);
    expect(isKnownTimeZone('UTC')).toBe(true);
    expect(isKnownTimeZone('+03:00')).toBe(false);
    expect(isKnownTimeZone('Mars/Base')).toBe(false);
    const now = new Date('2026-12-14T22:30:00.000Z');
    expect(todayIn('Europe/Istanbul', now)).toBe('2026-12-15');
    expect(todayIn('UTC', now)).toBe('2026-12-14');
    expect(ageAtLeast('2010-12-15', '2026-12-15', 16)).toBe(true);
    expect(ageAtLeast('2010-12-16', '2026-12-15', 16)).toBe(false);
    expect(ageAtLeast('2008-02-29', '2024-02-28', 16)).toBe(false);
    expect(ageAtLeast('2008-02-29', '2024-02-29', 16)).toBe(true);
    expect(ageAtLeast('2007-02-28', '2023-03-01', 16)).toBe(true);
  });
  it('ağ bloğu: IPv4 /24, IPv4 eşlemeli IPv6, IPv6 /64', () => {
    expect(networkBlockKey('203.0.113.77')).toBe('203.0.113.0/24');
    expect(networkBlockKey('::ffff:203.0.113.9')).toBe('203.0.113.0/24');
    expect(networkBlockKey('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64');
  });
});

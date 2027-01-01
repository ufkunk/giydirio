// E-posta metinleri (Türkçe, "sen" hitabı; konu satırları ürün adıyla, karar 30). Metinler
// requirements "Onaylı arayüz metinleri (Y1j)" tablosuna göredir. Düz metin gönderilir (HTML yok).
import type { AccountNoticeKind, EmailCodeJob } from '../jobs/enqueue.ts';
import type { OutgoingEmail } from './sender.ts';

/** Başkasının açtığı hesabı doğrulamaya karşı uyarı (rev. 1.9.2, Ö-3). */
export const VERIFY_NOT_YOU_TEXT =
  "Bu hesabı sen açmadıysan kodu girme; 'Şifremi unuttum' ile şifreni sıfırla.";

export function codeEmail(job: Omit<EmailCodeJob, 'codeExpiresAt'>): OutgoingEmail {
  if (job.purpose === 'EMAIL_VERIFY') {
    return {
      to: job.to,
      // Kod konu satırında yer almaz (K4 inceleme küçük 4: bildirim önizlemesi, posta kutusu listesi).
      subject: 'Giydirio doğrulama kodun',
      text:
        `Giydirio hesabını doğrulamak için kodun: ${job.code}\n\n` +
        'Kod 15 dakika geçerlidir. Bu kodu sen istemediysen bu e-postayı yok sayabilirsin.\n\n' +
        // Ö-3 (rev. 1.9.2): kayıt ve yeniden gönderme aynı şablonu kullanır.
        `${VERIFY_NOT_YOU_TEXT}\n`,
    };
  }
  return {
    to: job.to,
    subject: 'Giydirio şifre sıfırlama kodun',
    text:
      `Giydirio şifreni sıfırlamak için kodun: ${job.code}\n\n` +
      'Kod 1 saat geçerlidir. Şifre sıfırlamayı sen istemediysen bu e-postayı yok sayabilirsin; şifren değişmez.\n',
  };
}

export function accountNoticeEmail(
  to: string,
  kind: AccountNoticeKind,
  supportEmail: string,
): OutgoingEmail {
  switch (kind) {
    case 'ALREADY_REGISTERED':
      return {
        to,
        subject: 'Giydirio: Bu adresle zaten bir hesabın var',
        text:
          'Bu adresle zaten bir hesabın var. Giriş yap veya şifreni sıfırla.\n\n' +
          'Kayıt olmayı sen denemediysen bu e-postayı yok sayabilirsin.\n',
      };
    case 'REGISTRATION_BLOCKED':
      return {
        to,
        subject: 'Giydirio: Bu adresle hesap açılamıyor',
        text:
          'Bu adresle hesap açılamıyor.\n\n' +
          `Bir yanlışlık olduğunu düşünüyorsan ${supportEmail} adresine yaz.\n`,
      };
    case 'CODE_LOCKOUT':
      return {
        to,
        subject: 'Giydirio: Kodun çok kez yanlış girildi',
        text:
          'Hesabına gönderilen kod aynı ağdan art arda çok kez yanlış girildi. Güvenliğin için bu ağdan 24 saat kod denemesi yapılamaz.\n\n' +
          'Bunu sen yapmadıysan endişelenme: kodu bilmeyen kimse hesabına giremez. Sorun sürerse ' +
          `${supportEmail} adresine yaz.\n`,
      };
  }
}

/**
 * İşletim eşiği uyarısı (mimari 3.5; sahibe yedek yol). Disk %90 metni mimari 3.5'teki gibidir. Kişisel veri yok, yalnız sayı.
 */
export const OPS_ALERT_TEXTS: Readonly<Record<string, string>> = {
  disk_70: 'Sunucu diski %70 doldu.',
  disk_80: 'Sunucu diski %80 doldu.',
  disk_90:
    'Disk %90 doldu. Giydirio yeni fotoğraf yüklemeyi ve yeni kaydı durdurdu; mevcut kullanıcılar gardırop ve akışı kullanabiliyor. Tomodachi çalışıyor.',
  quota_80: "Giydirio medya kotasının %80'i doldu.",
  quota_100:
    'Giydirio medya kotası doldu. Yeni fotoğraf yükleme ve yeni kayıt durdu; mevcut kullanıcılar gardırop ve akışı kullanabiliyor. Tomodachi çalışıyor.',
  email_50: 'Günlük e-posta sınırının yarısı kullanıldı.',
  register_strict: 'Kayıt sıkı modu başladı (son saatte çok sayıda kayıt).',
  code_cap_streak: 'Bir e-posta adresi 3 gün üst üste günlük kod sınırına ulaştı.',
  orphan_brake:
    "Haftalık medya denetimi, medya dosyalarının %5'inden fazlasının veritabanında kaydı olmadığını buldu ve güvenlik için hiçbir dosyayı silmedi. Sunucu işçisi (worker) doğru veritabanına ve medya klasörüne bağlı mı, son geri yükleme tamamlandı mı, denetle. Ölçülen değer, kaydı olmayan dosyaların yüzdesidir.",
};

export function opsAlertEmail(to: string, alertKey: string, value: number | null): OutgoingEmail {
  const text = OPS_ALERT_TEXTS[alertKey] ?? `İşletim uyarısı: ${alertKey}.`;
  return {
    to,
    subject: 'Giydirio: sunucu uyarısı',
    text:
      `${text}\n\n` +
      (value === null ? '' : `Ölçülen değer: ${value}\n\n`) +
      'Ayrıntı panelde (GET /api/v1/ops/status).\n',
  };
}

/** E-postada yazılan en büyük kayıt sayısı; üstü "100+" (tam 100 kayıt "100" yazar). */
export const MODERATION_ALERT_COUNT_CAP = 100;

/**
 * Moderatör uyarısı (`moderation.alerts`, KOMBIN-MODERASYON-03). İçerik yok: yalnız alıcının
 * görebildiği bekleyen kayıt sayısı.
 */
export function moderationAlertEmail(
  to: string,
  openCases: number,
  nearDeadline: boolean,
): OutgoingEmail {
  const count =
    openCases > MODERATION_ALERT_COUNT_CAP ? `${MODERATION_ALERT_COUNT_CAP}+` : String(openCases);
  return {
    to,
    subject: 'Giydirio: Bekleyen şikayet var',
    text:
      `İncelemeni bekleyen ${count} şikayet kaydı var.\n\n` +
      (nearDeadline ? 'En az birinin 24 saatlik süresi 4 saat içinde doluyor.\n\n' : '') +
      'Uygulamadaki moderasyon ekranından inceleyebilirsin.\n',
  };
}

export function loginFailuresAlertEmail(to: string): OutgoingEmail {
  return {
    to,
    subject: 'Giydirio: Hesabına çok sayıda hatalı giriş denemesi',
    text:
      'Son bir saatte hesabına çok sayıda hatalı giriş denemesi yapıldı. Hesabın kilitlenmedi.\n\n' +
      'Bu denemeleri sen yapmadıysan uygulamadan şifreni değiştirmeni öneririz.\n',
  };
}

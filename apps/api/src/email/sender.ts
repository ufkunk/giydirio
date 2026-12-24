// E-posta gönderici adaptörleri (mimari 4.5, rev. 2.12): sağlayıcı arayüzün arkasındadır; Brevo
// değişirse yalnız yeni adaptör ve `.env` değişir. Adres, kod ve içerik hiçbir log satırına yazılmaz.
import type { Config } from '../config.ts';

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
}

export type EmailFailureKind =
  /** Sağlayıcının günlük sınırı doldu: o günün sayacı sınıra çekilir, yeniden denenmez. */
  | 'daily_limit'
  /** Kalıcı ret (geçersiz adres, yetki): yeniden denenmez. */
  | 'rejected'
  /** Geçici (ağ, 5xx, zaman aşımı): iş yeniden denenir. */
  | 'transient';

export class EmailSendError extends Error {
  constructor(
    readonly kind: EmailFailureKind,
    /** Sağlayıcının HTTP durum kodu (varsa); gövde ve adres taşımaz. */
    readonly status: number | null = null,
  ) {
    super(`E-posta gönderilemedi (${kind}${status === null ? '' : `, ${status}`})`);
    this.name = 'EmailSendError';
  }
}

export interface EmailSender {
  readonly name: string;
  send(mail: OutgoingEmail): Promise<void>;
}

export const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';
export const BREVO_TIMEOUT_MS = 10_000;
/** E-postalarda gönderen adı (requirements karar 30). */
export const SENDER_NAME = 'Giydirio';

/** Brevo işlem e-postası HTTP API'si. Canlı çağrı testlerde yapılmaz (`fetch` verilebilir). */
export class BrevoEmailSender implements EmailSender {
  readonly name = 'brevo';
  constructor(
    private readonly options: {
      apiKey: string;
      from: string;
      fetch?: typeof fetch;
      timeoutMs?: number;
    },
  ) {}

  async send(mail: OutgoingEmail): Promise<void> {
    const doFetch = this.options.fetch ?? fetch;
    let response: Response;
    try {
      response = await doFetch(BREVO_ENDPOINT, {
        method: 'POST',
        headers: {
          'api-key': this.options.apiKey,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          sender: { name: SENDER_NAME, email: this.options.from },
          to: [{ email: mail.to }],
          subject: mail.subject,
          textContent: mail.text,
        }),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? BREVO_TIMEOUT_MS),
      });
    } catch {
      throw new EmailSendError('transient');
    }
    if (response.ok) return;
    // 402: kredi/günlük sınır; 429: hız sınırı (geçici).
    if (response.status === 402) throw new EmailSendError('daily_limit', response.status);
    if (response.status === 429 || response.status >= 500) {
      throw new EmailSendError('transient', response.status);
    }
    throw new EmailSendError('rejected', response.status);
  }
}

/** Testler: gönderilenler bellekte. */
export class MemoryEmailSender implements EmailSender {
  readonly name = 'memory';
  readonly sent: OutgoingEmail[] = [];
  async send(mail: OutgoingEmail): Promise<void> {
    this.sent.push(mail);
  }
}

/** Yalnız geliştirme: e-postayı (kod dahil) standart çıktıya yazar. Üretimde yapılandırma reddeder. */
export class ConsoleEmailSender implements EmailSender {
  readonly name = 'console';
  constructor(private readonly write: (line: string) => void = (l) => process.stdout.write(l)) {}
  async send(mail: OutgoingEmail): Promise<void> {
    this.write(
      `\n--- e-posta (geliştirme) ---\nKime: ${mail.to}\nKonu: ${mail.subject}\n\n${mail.text}\n---\n`,
    );
  }
}

/** Gönderim kapalı: iş kalıcı ret sayılır (kota harcanmaz, yeniden denenmez). */
export class DisabledEmailSender implements EmailSender {
  readonly name = 'disabled';
  async send(): Promise<void> {
    throw new EmailSendError('rejected');
  }
}

export function createEmailSender(
  config: Pick<Config, 'emailTransport' | 'brevoApiKey' | 'emailFrom'>,
): EmailSender {
  switch (config.emailTransport) {
    case 'brevo':
      if (!config.brevoApiKey) throw new Error('KOMBIN_BREVO_API_KEY eksik');
      return new BrevoEmailSender({ apiKey: config.brevoApiKey, from: config.emailFrom });
    case 'console':
      return new ConsoleEmailSender();
    case 'disabled':
      return new DisabledEmailSender();
  }
}

// Saat dilimi ve yaş hesapları (sözleşme 1.5 `timeZone`, `birthDate`; 5.1 adım 2).

const IANA_NAME = /^(?:UTC|[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+)$/;

/** IANA adı ve çalışma ortamının saat dilimi verisinde var (`+03:00` gibi uzaklıklar kabul edilmez). */
export function isKnownTimeZone(value: string): boolean {
  if (!IANA_NAME.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/**
 * Saat dilimi başına tek biçimlendirici (K6 inceleme K-6: öneri motoru bir istekte yüzlerce kez
 * çağırır). Ad büyük/küçük harf varyantlarıyla çoğalabildiği için önbellek sınırlıdır; dolunca boşalır.
 */
const DAY_FORMATTERS = new Map<string, Intl.DateTimeFormat>();
const DAY_FORMATTERS_MAX = 1000;

function dayFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = DAY_FORMATTERS.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    if (DAY_FORMATTERS.size >= DAY_FORMATTERS_MAX) DAY_FORMATTERS.clear();
    DAY_FORMATTERS.set(timeZone, formatter);
  }
  return formatter;
}

/** Verilen saat dilimindeki bugün, `YYYY-MM-DD`. */
export function todayIn(timeZone: string, now: Date): string {
  const parts = dayFormatter(timeZone).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/**
 * `today` gününde `years` yaşını doldurmuş mu? Doğum gününün `years` yıl sonraki karşılığıyla
 * metin karşılaştırması; 29 Şubat doğumlu artık olmayan yılda 1 Mart'ta doldurur.
 */
export function ageAtLeast(birthDate: string, today: string, years: number): boolean {
  const year = Number(birthDate.slice(0, 4)) + years;
  return `${String(year).padStart(4, '0')}${birthDate.slice(4)}` <= today;
}

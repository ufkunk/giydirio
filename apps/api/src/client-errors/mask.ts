// İstemci hata kaydının sunucu maskelemesi (sözleşme 17.1, mimari 8.4). Yazmadan önce uygulanır;
// istemci de aynısını yapar. Sıra önemlidir: önce `Bearer`, e-posta ve UUID (köşeli parantezli yer
// tutucu sonraki desenlerin eşleşmesini böler), sonra uzun gizli diziler, en son rakamlar.
import { FIELD_LIMITS } from '@kombin/contract';

const BEARER = /\bBearer\s+\S+/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
/**
 * 24+ karakterlik base64/base64url/hex dizisi (jetonlar). Yanlış eşleşmeyi azaltmak için dizi en az
 * bir harf ve bir rakam içermelidir ve `/` ile `.` dizi karakteri sayılmaz: yığın izindeki dosya
 * yolları (`node_modules/react-native/...`) korunur. Yalnız rakamdan oluşan dizileri rakam kuralı
 * maskeler.
 */
const SECRET_RUN = /[A-Za-z0-9+_=-]{24,}/g;
const HAS_DIGIT = /\d/;
const HAS_LETTER = /[A-Za-z]/;
/** Mesajda 4+ rakam. */
const MESSAGE_DIGITS = /\d{4,}/g;
/** Yığında `:satır:sütun` konumu korunur, diğer 6+ rakam maskelenir. */
const STACK_POSITION_OR_DIGITS = /(:\d+:\d+)|\d{6,}/g;

export const MASKS = {
  email: '[e-posta]',
  id: '[kimlik]',
  number: '[sayı]',
  secret: '[gizli]',
  bearer: 'Bearer [gizli]',
} as const;

/** C0/C1 kontrol karakterleri (Unicode `Cc`); `\t \n \r` ayrıca ele alınır. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
const LINE_CONTROL = /[\t\n\r]/g;
/** Eşi olmayan UTF-16 vekil yarımı (JSON `\ud800` ile gelebilir; UTF-8'e çevrilemez). */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
export const REPLACEMENT_CHAR = '�';

/**
 * Ö2: kontrol karakterleri (özellikle `\u0000`: Postgres `text` saklayamaz, 22021) ve eşsiz vekil
 * yarımları `U+FFFD` ile değiştirilir. Kayıt reddedilmez (hata raporu kaybolmasın); code point
 * uzunluğu değişmez, bu yüzden alan sınırları korunur. `\t \n \r` mesaj ve yığında kalır.
 */
export function sanitizeText(text: string, keepLineBreaks: boolean): string {
  const cleaned = text.replace(CONTROL, REPLACEMENT_CHAR).replace(LONE_SURROGATE, REPLACEMENT_CHAR);
  return keepLineBreaks ? cleaned : cleaned.replace(LINE_CONTROL, REPLACEMENT_CHAR);
}

function maskCommon(text: string, keepLineBreaks = true): string {
  return sanitizeText(text, keepLineBreaks)
    .replace(BEARER, MASKS.bearer)
    .replace(EMAIL, MASKS.email)
    .replace(UUID, MASKS.id)
    .replace(SECRET_RUN, (run) =>
      HAS_DIGIT.test(run) && HAS_LETTER.test(run) ? MASKS.secret : run,
    );
}

/** Code point olarak kırpar (Postgres `varchar(n)` karakter sayar; maskeleme metni uzatabilir). */
function truncate(text: string, max: number): string {
  const points = Array.from(text);
  return points.length <= max ? text : points.slice(0, max).join('');
}

const L = FIELD_LIMITS.clientError;

export function maskMessage(message: string): string {
  return truncate(maskCommon(message).replace(MESSAGE_DIGITS, MASKS.number), L.message.max);
}

export function maskStack(stack: string): string {
  return truncate(
    maskCommon(stack).replace(STACK_POSITION_OR_DIGITS, (match, position: string | undefined) =>
      position ? match : MASKS.number,
    ),
    L.stack.max,
  );
}

/** Sürüm alanları: e-posta, kimlik, jeton maskelenir; sürüm numaraları korunur. */
export function maskVersion(value: string, max: number): string {
  return truncate(maskCommon(value, false), max);
}

/**
 * Ekran adı `^[a-z0-9/_-]+$` kuralına bağlıdır (şema CHECK); yer tutucular bu harflerle yazılır:
 * UUID → `kimlik`, jeton → `gizli`, 4+ rakam → `sayi`.
 */
export function maskScreen(screen: string): string {
  return truncate(
    screen
      .replace(UUID, 'kimlik')
      .replace(SECRET_RUN, (run) => (HAS_DIGIT.test(run) && HAS_LETTER.test(run) ? 'gizli' : run))
      .replace(MESSAGE_DIGITS, 'sayi'),
    L.screen.max,
  );
}

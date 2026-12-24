// Web sayfaları (sözleşme 18; mimari 4.4): JavaScript'siz HTML, çerez ve oturum yok. Hız sınırları
// uygulama uçlarıyla ortaktır (oturumsuz genel IP sayacı kancada; 5.6/5.7 sayaçları servislerde).
// K4: W-01, W-02, W-03, W-05. K8: W-04 (`/hesap/sil`, 5.8 servisi).
import { readFileSync } from 'node:fs';
import {
  BODY_LIMITS,
  userEmailSchema,
  FIELD_LIMITS,
  identifierSchema,
  META_LEGAL_DOCUMENTS,
  codePointLength,
  uuidSchema,
  verificationCodeSchema,
} from '@kombin/contract';
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { deleteAccountWithCredentials } from '../account/deletion.ts';
import { confirmPasswordReset, requestPasswordReset } from '../auth/password-reset.ts';
import type { AppContext } from '../context.ts';
import { dbErrorSummary } from '../db.ts';
import { ApiError, stackFrames } from '../errors.ts';
import { LEGAL_DOCUMENT_PATHS } from '../legal/documents.ts';
import { renderPage } from './html.ts';
import {
  DELETE_PATH,
  deleteAccountBody,
  deleteDoneBody,
  errorBody,
  homeBody,
  type DeleteFormValues,
  notFoundBody,
  originRejectedBody,
  RESET_CODE_PATH,
  RESET_PATH,
  rateLimitedBody,
  resetDoneBody,
  resetStep1Body,
  resetStep2Body,
  type ResetCodeError,
} from './pages.ts';

export const STYLESHEET_PATH = '/static/kombin.css';
const STYLESHEET = readFileSync(new URL('./static/kombin.css', import.meta.url));

/** 18 "Ortak kurallar" başlıkları. */
export const WEB_CSP =
  "default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
export const LEGAL_CACHE = 'public, max-age=3600';
export const STYLESHEET_CACHE = 'public, max-age=86400';

/**
 * Alan hata metinleri (akis.md W-03, K8 W-04; requirements "Onaylı arayüz metinleri (Y1j)").
 * `required` ve `identifierInvalid` tarayıcı `required` doğrulaması yüzünden çoğunlukla görünmez.
 */
export const WEB_TEXTS = {
  passwordTooShort: 'En az 8 karakter.',
  passwordTooLong: 'En çok 128 karakter.',
  passwordMismatch: 'Şifreler aynı değil.',
  emailInvalid: 'Geçerli bir e-posta adresi yaz.',
  required: 'Bu alanı doldur.',
  identifierInvalid: 'Geçerli bir e-posta adresi veya kullanıcı adı yaz.',
} as const;

function setWebHeaders(reply: FastifyReply, cache: string = 'no-store'): void {
  void reply
    .header('content-type', 'text/html; charset=utf-8')
    .header('cache-control', cache)
    .header('content-security-policy', WEB_CSP)
    // `same-origin` (K4 inceleme K-4): `no-referrer` ile tarayıcı kendi formumuzun POST'unda da
    // `Origin: null` gönderir ve form 403 alırdı. `same-origin`de kendi adresimize gerçek `Origin`
    // gider; başka siteden gelen form POST'u `Origin: null` veya yabancı adres taşır, reddedilir.
    // Başka sitelere yönlendiren (referrer) bilgi yine gönderilmez.
    .header('referrer-policy', 'same-origin')
    .header('x-frame-options', 'DENY');
}

function sendPage(
  reply: FastifyReply,
  supportEmail: string,
  status: number,
  page: { title: string; body: string; wide?: boolean },
  cache?: string,
): FastifyReply {
  setWebHeaders(reply, cache);
  return reply.code(status).send(renderPage({ ...page, supportEmail }));
}

/** Kök düzeyde eşleşmeyen `/api` dışı yollar için `404` sayfası (app.ts bağlar). */
export function webNotFound(ctx: AppContext) {
  return (_request: FastifyRequest, reply: FastifyReply): void => {
    void sendPage(reply, ctx.config.supportEmail ?? '', 404, {
      title: 'Sayfa bulunamadı',
      body: notFoundBody(),
    });
  };
}

type Form = Record<string, string>;

function formValue(form: Form, name: string): string {
  const value = form[name];
  return typeof value === 'string' ? value : '';
}

export async function webRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const support = () => ctx.config.supportEmail ?? '';

  // Formlar yalnız bu bağlamda ve yalnız urlencoded (JSON dahil başka tür 415; API uçları urlencoded'ı
  // 415 ile reddetmeye devam eder).
  app.removeAllContentTypeParsers();
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string', bodyLimit: BODY_LIMITS.webFormBytes },
    (_request, body, done) => {
      const form: Form = {};
      for (const [key, value] of new URLSearchParams(body as string)) {
        if (!(key in form)) form[key] = value;
      }
      done(null, form);
    },
  );

  // Hatalar HTML sayfası olarak döner (429 ayrı sayfa, Retry-After başlıkta).
  app.setErrorHandler((error: FastifyError | Error, request, reply) => {
    if (error instanceof ApiError) {
      for (const [name, value] of Object.entries(error.headers)) void reply.header(name, value);
      if (error.code === 'RATE_LIMITED' || error.code === 'LOGIN_LOCKED') {
        return sendPage(reply, support(), 429, {
          title: 'Biraz bekle',
          body: rateLimitedBody(error.code),
        });
      }
      if (error.statusCode >= 500) request.log.error({ code: error.code }, 'Uygulama hatası');
      return sendPage(reply, support(), error.statusCode, {
        title: 'İstek işlenemedi',
        body: errorBody(error.statusCode),
      });
    }
    const status = (error as Partial<FastifyError>).statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      request.log.info(
        { fastifyCode: (error as FastifyError).code, statusCode: status },
        'İstemci hatası',
      );
      return sendPage(reply, support(), status === 413 || status === 415 ? status : 400, {
        title: 'İstek işlenemedi',
        body: errorBody(400),
      });
    }
    const db = dbErrorSummary(error);
    request.log.error(
      db ? { db } : { err: { name: error.name, frames: stackFrames(error.stack) } },
      'Beklenmeyen hata',
    );
    return sendPage(reply, support(), 500, {
      title: 'Bir şeyler ters gitti',
      body: errorBody(500),
    });
  });

  /**
   * `Origin` varsa kendi adresimiz olmalı (18 "Ortak kurallar"). `Origin: null` yalnız tarayıcının
   * koyduğu (sayfanın değiştiremediği) `Sec-Fetch-Site: same-origin` ile kabul edilir: tarayıcı veya
   * eklenti referrer politikasını `no-referrer`e zorlarsa kendi formumuz da `null` gönderir (K-4).
   */
  const originOk = (request: FastifyRequest): boolean => {
    const origin = request.headers.origin;
    if (origin === undefined || origin === ctx.config.publicBaseUrl) return true;
    return origin === 'null' && request.headers['sec-fetch-site'] === 'same-origin';
  };
  const rejectOrigin = (reply: FastifyReply) =>
    sendPage(reply, support(), 403, { title: 'İşlem yapılmadı', body: originRejectedBody() });

  const routeConfig = { config: { auth: 'none' as const } };

  app.get('/', routeConfig, async (_request, reply) =>
    sendPage(reply, support(), 200, { title: 'Ana sayfa', body: homeBody() }),
  );

  app.get(STYLESHEET_PATH, routeConfig, async (_request, reply) =>
    reply
      .header('content-type', 'text/css; charset=utf-8')
      .header('cache-control', STYLESHEET_CACHE)
      .send(STYLESHEET),
  );

  for (const document of META_LEGAL_DOCUMENTS) {
    app.get(LEGAL_DOCUMENT_PATHS[document], routeConfig, async (_request, reply) => {
      const page = ctx.legal.get(document);
      return sendPage(
        reply,
        support(),
        200,
        { title: page.title, body: page.html, wide: true },
        LEGAL_CACHE,
      );
    });
  }

  app.get(RESET_PATH, routeConfig, async (_request, reply) =>
    sendPage(reply, support(), 200, { title: 'Şifreni sıfırla', body: resetStep1Body() }),
  );

  // 18.2 adım 1: 5.6 ile aynı servis ve aynı nötr davranış.
  app.post(RESET_PATH, routeConfig, async (request, reply) => {
    if (!originOk(request)) return rejectOrigin(reply);
    const form = (request.body ?? {}) as Form;
    const parsed = userEmailSchema.safeParse(formValue(form, 'email'));
    if (!parsed.success) {
      return sendPage(reply, support(), 400, {
        title: 'Şifreni sıfırla',
        body: resetStep1Body({
          email: formValue(form, 'email'),
          emailError: WEB_TEXTS.emailInvalid,
        }),
      });
    }
    const result = await requestPasswordReset(ctx, { email: parsed.data, ip: request.ip });
    return sendPage(reply, support(), 200, {
      title: 'Yeni şifreni belirle',
      body: resetStep2Body({ challengeId: result.challengeId, email: parsed.data }),
    });
  });

  // 18.2 adım 2: önce biçim (kod denetimine geçilmez), sonra 5.7 servisi.
  app.post(RESET_CODE_PATH, routeConfig, async (request, reply) => {
    if (!originOk(request)) return rejectOrigin(reply);
    const form = (request.body ?? {}) as Form;
    const challengeId = formValue(form, 'challengeId');
    const email = formValue(form, 'email');
    const code = formValue(form, 'code').trim();
    const password = formValue(form, 'password');
    const repeat = formValue(form, 'passwordRepeat');

    const length = codePointLength(password);
    const passwordError =
      length < FIELD_LIMITS.password.min
        ? WEB_TEXTS.passwordTooShort
        : length > FIELD_LIMITS.password.max
          ? WEB_TEXTS.passwordTooLong
          : undefined;
    const repeatError = password !== repeat ? WEB_TEXTS.passwordMismatch : undefined;
    const formatCodeError: ResetCodeError | undefined =
      !uuidSchema.safeParse(challengeId).success || !verificationCodeSchema.safeParse(code).success
        ? 'INVALID_CODE'
        : undefined;
    const step2 = (extra: {
      codeError?: ResetCodeError;
      passwordError?: string;
      repeatError?: string;
    }) => ({
      title: 'Yeni şifreni belirle',
      body: resetStep2Body({ challengeId, email, code, ...extra }),
    });

    if (passwordError || repeatError || formatCodeError) {
      return sendPage(
        reply,
        support(),
        400,
        step2({
          ...(passwordError ? { passwordError } : {}),
          ...(repeatError ? { repeatError } : {}),
          ...(formatCodeError && !passwordError && !repeatError
            ? { codeError: formatCodeError }
            : {}),
        }),
      );
    }

    try {
      await confirmPasswordReset(ctx, { challengeId, code, newPassword: password, ip: request.ip });
    } catch (err) {
      if (
        err instanceof ApiError &&
        (err.code === 'INVALID_CODE' || err.code === 'CODE_EXPIRED' || err.code === 'CODE_LOCKED')
      ) {
        return sendPage(reply, support(), 400, step2({ codeError: err.code }));
      }
      throw err;
    }
    return sendPage(reply, support(), 200, { title: 'Şifreni sıfırla', body: resetDoneBody() });
  });

  // ---------- W-04 hesap silme (18.3) ----------
  app.get(DELETE_PATH, routeConfig, async (_request, reply) =>
    sendPage(reply, support(), 200, { title: 'Hesabımı sil', body: deleteAccountBody() }),
  );

  // 18.3: önce biçim (boş alan, onay kutusu); biçim hatasında şifre denetlenmez, hesap aranmaz ve
  // kilit sayacına deneme yazılmaz. Biçim geçerse 5.8 servisi (ortak sayaçlar). `401` formun üstünde
  // kutu; `429` ayrı W-05 sayfası (hata işleyicisi).
  app.post(DELETE_PATH, routeConfig, async (request, reply) => {
    if (!originOk(request)) return rejectOrigin(reply);
    const form = (request.body ?? {}) as Form;
    const identifierRaw = formValue(form, 'identifier');
    const password = formValue(form, 'password');
    const confirmed = formValue(form, 'confirm') !== '';

    const identifier = identifierSchema.safeParse(identifierRaw);
    const identifierError =
      identifierRaw.trim() === ''
        ? WEB_TEXTS.required
        : identifier.success
          ? undefined
          : WEB_TEXTS.identifierInvalid;
    const passwordLength = codePointLength(password);
    const passwordError =
      password === ''
        ? WEB_TEXTS.required
        : passwordLength < FIELD_LIMITS.password.min
          ? WEB_TEXTS.passwordTooShort
          : passwordLength > FIELD_LIMITS.password.max
            ? WEB_TEXTS.passwordTooLong
            : undefined;
    const page = (extra: Omit<DeleteFormValues, 'identifier'>) => ({
      title: 'Hesabımı sil',
      body: deleteAccountBody({ identifier: identifierRaw, ...extra }),
    });

    if (identifierError || passwordError || !confirmed || !identifier.success) {
      return sendPage(
        reply,
        support(),
        400,
        page({
          ...(identifierError ? { identifierError } : {}),
          ...(passwordError ? { passwordError } : {}),
          ...(confirmed ? {} : { confirmError: true }),
        }),
      );
    }

    try {
      await deleteAccountWithCredentials(ctx, {
        identifier: identifier.data,
        password,
        ip: request.ip,
      });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'INVALID_CREDENTIALS') {
        return sendPage(reply, support(), 401, page({ credentialsError: true }));
      }
      throw err;
    }
    return sendPage(reply, support(), 200, { title: 'Hesabın silindi', body: deleteDoneBody() });
  });
}

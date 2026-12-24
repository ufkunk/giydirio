// Tek hata işleyici (sözleşme 1.7, bölüm 3). Bütün hata yanıtları `{ error: { code, message, details? } }`
// biçimindedir; `message` sözleşmedeki Türkçe metindir (@kombin/contract ERROR_CODES). 5xx'te ayrıntı
// ve yığın izi yanıta girmez; log satırına istek gövdesi ve değerler yazılmaz (1.12).
import {
  ERROR_CODES,
  makeErrorBody,
  type ErrorCode,
  type ValidationField,
  type ValidationIssue,
} from '@kombin/contract';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError, type z } from 'zod';
import { dbErrorSummary, prismaErrorKind } from './db.ts';

/** JSON gövdeli hata kodları (`ORIGIN_REJECTED` yalnız HTML sayfadır). */
export type JsonErrorCode = Exclude<ErrorCode, 'ORIGIN_REJECTED'>;

/** Uçların bilinçli olarak attığı hata. Durum kodu ve metin sözleşmedeki tablodan gelir. */
export class ApiError extends Error {
  constructor(
    readonly code: JsonErrorCode,
    readonly details?: Record<string, unknown>,
    /** Yanıta eklenecek başlıklar (ör. `429`'da `Retry-After`). */
    readonly headers: Readonly<Record<string, string>> = {},
  ) {
    super(code);
    this.name = 'ApiError';
  }

  get statusCode(): number {
    return ERROR_CODES[this.code].status;
  }
}

/** `429` (1.9): `Retry-After` başlığı ve `details.retryAfterSeconds` aynı değeri taşır. */
export function rateLimitedError(
  retryAfterSeconds: number,
  code: Extract<
    JsonErrorCode,
    `${string}LIMIT${string}` | 'RATE_LIMITED' | 'LOGIN_LOCKED' | 'REGISTRATION_NETWORK_BLOCKED'
  > = 'RATE_LIMITED',
  extra: Record<string, unknown> = {},
): ApiError {
  const seconds = Math.max(1, Math.ceil(retryAfterSeconds));
  return new ApiError(
    code,
    { ...extra, retryAfterSeconds: seconds },
    { 'retry-after': String(seconds) },
  );
}

function valueAt(input: unknown, path: readonly PropertyKey[]): unknown {
  let current = input;
  for (const key of path) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<PropertyKey, unknown>)[key];
  }
  return current;
}

/**
 * zod hatasını `details.fields` biçimine çevirir (1.7): yalnız alan yolu ve sorun türü, **değer yok**
 * (1.12). `input` verilirse eksik alan `required`, yoksa `invalid` sayılır.
 */
export function validationFields(error: ZodError, input?: unknown): ValidationField[] {
  const fields: ValidationField[] = [];
  const seen = new Set<string>();
  const push = (path: readonly PropertyKey[], issue: ValidationIssue) => {
    const joined = path.map(String).join('.');
    const id = `${joined}\u0000${issue}`;
    if (seen.has(id)) return;
    seen.add(id);
    fields.push({ path: joined, issue });
  };
  for (const issue of error.issues) {
    switch (issue.code) {
      case 'unrecognized_keys':
        for (const key of issue.keys) push([...issue.path, key], 'not_allowed');
        break;
      case 'invalid_type':
        push(
          issue.path,
          input !== undefined && valueAt(input, issue.path) === undefined ? 'required' : 'invalid',
        );
        break;
      case 'too_small':
        push(
          issue.path,
          issue.origin === 'string' || issue.origin === 'array' ? 'too_short' : 'invalid',
        );
        break;
      case 'too_big':
        push(
          issue.path,
          issue.origin === 'string' || issue.origin === 'array' ? 'too_long' : 'invalid',
        );
        break;
      default:
        push(issue.path, 'invalid');
    }
  }
  return fields;
}

export function validationError(fields: ValidationField[]): ApiError {
  return new ApiError('VALIDATION_ERROR', { fields });
}

/**
 * "Gövde yok" uçları (1.5): boş olmayan gövde `400 VALIDATION_ERROR`. JSON dışındaki türler zaten
 * `415`'tir; boş JSON gövdesi ayrıştırıcıda `400`'dür. Rol denetiminden (`403`) sonra çağrılır (1.7).
 */
export function assertNoBody(body: unknown): void {
  if (body !== undefined) throw validationError([]);
}

/** Gövde/sorgu doğrulaması: başarısızsa `400 VALIDATION_ERROR` atar (değer içermez). */
export function parseOrThrow<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) throw validationError(validationFields(result.error, input ?? {}));
  return result.data;
}

function sendError(
  reply: FastifyReply,
  code: JsonErrorCode,
  details?: Record<string, unknown>,
): void {
  void reply.code(ERROR_CODES[code].status).send(makeErrorBody(code, details));
}

export function notFoundHandler(_request: FastifyRequest, reply: FastifyReply): void {
  sendError(reply, 'NOT_FOUND');
}

/** Fastify'ın kendi ürettiği istemci hataları (gövde ayrıştırma vb.) → sözleşme kodları. */
function mapFastifyClientError(error: Partial<FastifyError>): JsonErrorCode | null {
  const status = error.statusCode;
  if (typeof status !== 'number' || status < 400 || status >= 500) return null;
  if (status === 413) return 'PAYLOAD_TOO_LARGE';
  if (status === 415) return 'UNSUPPORTED_MEDIA_TYPE';
  if (status === 404) return 'NOT_FOUND';
  // Bozuk JSON, boş JSON gövdesi, geçersiz Content-Length ve diğer biçim hataları.
  return 'VALIDATION_ERROR';
}

export function errorHandler(
  error: FastifyError | Error,
  request: FastifyRequest,
  reply: FastifyReply,
): void {
  if (error instanceof ApiError) {
    if (error.statusCode >= 500) request.log.error({ code: error.code }, 'Uygulama hatası');
    for (const [name, value] of Object.entries(error.headers)) void reply.header(name, value);
    sendError(reply, error.code, error.details);
    return;
  }

  if (error instanceof ZodError) {
    sendError(reply, 'VALIDATION_ERROR', { fields: validationFields(error) });
    return;
  }

  const fastifyError = error as Partial<FastifyError>;
  if (fastifyError.validation) {
    sendError(reply, 'VALIDATION_ERROR', { fields: [] });
    return;
  }

  const mapped = mapFastifyClientError(fastifyError);
  if (mapped) {
    // Yalnız kod ve durum: Fastify'ın mesajı istemcinin gönderdiği veriyi içerebilir.
    request.log.info(
      { fastifyCode: fastifyError.code, statusCode: fastifyError.statusCode },
      'İstemci hatası',
    );
    sendError(reply, mapped, mapped === 'VALIDATION_ERROR' ? { fields: [] } : undefined);
    return;
  }

  const db = dbErrorSummary(error);
  const prismaKind = db ? null : prismaErrorKind(error);
  if (db) {
    request.log.error({ db }, 'Beklenmeyen veritabanı hatası');
  } else if (prismaKind) {
    request.log.error({ db: { prismaKind } }, 'Beklenmeyen veritabanı hatası');
  } else {
    request.log.error(
      { err: { name: error.name, frames: stackFrames(error.stack) } },
      'Beklenmeyen hata',
    );
  }
  sendError(reply, 'INTERNAL_ERROR');
}

/**
 * Süreç düzeyi hata logu (açılış, kapanış): yalnız hata türü ve yığın çerçeveleri. Mesaj ve hata
 * nesnesinin diğer alanları (bağlantı adresi, SQL parametresi) yazılmaz (1.12).
 */
export function errorLogFields(err: unknown): { name: string; frames: string[] } {
  const e = err instanceof Error ? err : null;
  return { name: e?.name ?? typeof err, frames: stackFrames(e?.stack) };
}

/**
 * Yığının yalnız `at ...` çerçeve satırları (en çok 20). İlk satır(lar) hata mesajıdır ve değer
 * içerebilir (sözleşme 1.12: logda değer yok); atılır.
 */
export function stackFrames(stack: string | undefined): string[] {
  if (!stack) return [];
  return stack
    .split('\n')
    .filter((line) => /^\s+at\s/.test(line))
    .slice(0, 20)
    .map((line) => line.trim());
}

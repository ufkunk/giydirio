// Hesap akışı testlerinin ortak yardımcıları (K4). Gerçek Postgres sayaçları (`PgRateLimitStore`) ve
// bellek iş kuyruğu (kodlar `jobs.lastCode` ile okunur) kullanılır.
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { expect } from 'vitest';
import type { PrismaClient } from '../src/db.ts';
import { MemoryJobQueue } from '../src/jobs/enqueue.ts';
import { PgRateLimitStore } from '../src/rate-limit/store.ts';
import { buildTestApp, FakeClock, type TestAppOptions } from './helpers.ts';

export interface AuthHarness {
  app: FastifyInstance;
  jobs: MemoryJobQueue;
  clock: FakeClock;
}

export async function buildAuthApp(
  prisma: PrismaClient,
  options: TestAppOptions = {},
): Promise<AuthHarness> {
  const jobs = options.jobs ?? new MemoryJobQueue();
  const clock = (options.clock as FakeClock | undefined) ?? new FakeClock();
  const app = await buildTestApp({
    prisma,
    rateLimitStore: new PgRateLimitStore(prisma),
    ...options,
    jobs,
    clock,
  });
  return { app, jobs, clock };
}

let ipCounter = 0;
/** Her çağrıda farklı istemci IP'si (sınırlar testler arasında karışmasın). */
export function nextIp(): string {
  ipCounter++;
  return `198.51.${Math.floor(ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
}

let nameCounter = 0;
export function uniqueName(prefix = 'kul'): string {
  nameCounter++;
  return `${prefix}_${process.pid % 1000}_${nameCounter}`.slice(0, 20);
}

export const PASSWORD = 'uzun-bir-sifre';

export function registerBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const username = uniqueName();
  return {
    email: `${username.toLowerCase()}@ornek.test`,
    username,
    displayName: 'Ayşe K.',
    password: PASSWORD,
    birthDate: '2001-04-17',
    timeZone: 'Europe/Istanbul',
    acceptedLegal: { TERMS_OF_USE: 1, COMMUNITY_GUIDELINES: 1 },
    ...overrides,
  };
}

export function post(
  app: FastifyInstance,
  url: string,
  payload: unknown,
  options: { ip?: string; headers?: Record<string, string>; token?: string } = {},
): Promise<LightMyRequestResponse> {
  return app.inject({
    method: 'POST',
    url,
    payload: payload as object,
    headers: {
      'x-forwarded-for': options.ip ?? nextIp(),
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...options.headers,
    },
  });
}

export function authed(
  app: FastifyInstance,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  url: string,
  token: string,
  payload?: unknown,
): Promise<LightMyRequestResponse> {
  return app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: { authorization: `Bearer ${token}`, 'x-forwarded-for': nextIp() },
  });
}

/** Kayıt + kodla doğrulama; jeton ve kullanıcı bilgisi döner. */
export async function registerAndVerify(
  h: AuthHarness,
  overrides: Record<string, unknown> = {},
): Promise<{ token: string; email: string; username: string; userId: string }> {
  const body = registerBody(overrides);
  const ip = nextIp();
  const reg = await post(h.app, '/api/v1/auth/register', body, { ip });
  expect(reg.statusCode, reg.body).toBe(202);
  const email = String(body.email);
  const code = h.jobs.lastCode(email, 'EMAIL_VERIFY');
  expect(code).not.toBeNull();
  const verify = await post(
    h.app,
    '/api/v1/auth/verify-email',
    { challengeId: reg.json().challengeId, code, password: String(body.password) },
    { ip },
  );
  expect(verify.statusCode, verify.body).toBe(200);
  const json = verify.json();
  return { token: json.token, email, username: String(body.username), userId: json.me.id };
}

/** `code`'dan farklı, 6 haneli bir kod. */
export function wrongCode(code: string | null): string {
  return code === '000000' ? '111111' : '000000';
}

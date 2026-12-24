// Oturumsuz hesap uçları (sözleşme 5.1-5.4, 5.6, 5.7). Hepsi `auth: false` (jeton gönderilmez) ve
// `X-Install-Id` taşır (1.3). İstek gövdeleri contract şemalarıyla aynı alan adlarındadır.
//
// Yanıtlar katı doğrulanmaz (sözleşme 1.1 "istemci bilinmeyen alanları yok sayar"; contract'taki
// `strictObject` yanıt şemaları sunucu testleri içindir). Oturum yanıtında yalnız oturum açmak için
// gereken alanlar (`token`, `me.id`) denetlenir.
import type {
  ChallengeResponse,
  LoginRequest,
  Me,
  PasswordResetConfirmRequest,
  RegisterRequest,
  ResendVerificationRequest,
  SessionResponse,
  VerifyEmailRequest,
} from '@kombin/contract';
import { apiRequest } from '../api/client.ts';
import { fallbackError } from '../api/errors.ts';
import { getInstallId } from '../session/installId.ts';

async function authPost<T>(
  path: string,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<T> {
  const installId = await getInstallId().catch(() => null);
  return apiRequest<T>(path, {
    method: 'POST',
    auth: false,
    body,
    headers: installId ? { 'X-Install-Id': installId, ...extraHeaders } : extraHeaders,
  });
}

function asSession(value: unknown): { token: string; me: Me } {
  const record = value as Partial<SessionResponse> | null | undefined;
  if (
    typeof record?.token !== 'string' ||
    record.token === '' ||
    typeof record.me !== 'object' ||
    record.me === null ||
    typeof record.me.id !== 'string'
  ) {
    throw fallbackError(500);
  }
  return { token: record.token, me: record.me };
}

/** 5.1 `202`. `idempotencyKey`: aynı form yeniden gönderilirken aynı anahtar (5.1 "Yeniden deneme"). */
export function register(
  body: RegisterRequest,
  idempotencyKey: string,
): Promise<ChallengeResponse> {
  return authPost<ChallengeResponse>('/auth/register', body, {
    'Idempotency-Key': idempotencyKey,
  });
}

/** 5.2 `200`: oturum açılır. */
export async function verifyEmail(body: VerifyEmailRequest): Promise<{ token: string; me: Me }> {
  return asSession(await authPost<unknown>('/auth/verify-email', body));
}

/** 5.3 `202`. */
export function resendVerification(body: ResendVerificationRequest): Promise<ChallengeResponse> {
  return authPost<ChallengeResponse>('/auth/verify-email/resend', body);
}

/** 5.4 `200`. */
export async function login(body: LoginRequest): Promise<{ token: string; me: Me }> {
  return asSession(await authPost<unknown>('/auth/login', body));
}

/** 5.6 `202`. */
export function requestPasswordReset(email: string): Promise<ChallengeResponse> {
  return authPost<ChallengeResponse>('/auth/password-reset/request', { email });
}

/** 5.7 `204`. */
export function confirmPasswordReset(body: PasswordResetConfirmRequest): Promise<void> {
  return authPost<void>('/auth/password-reset/confirm', body);
}

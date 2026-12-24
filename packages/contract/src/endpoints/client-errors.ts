// 17.1 `POST /api/v1/client-errors` (oturumsuz; gövde en çok 8 KB).
// İstemci kuralı: `message`, `stack` ve `screen`'e avatar kimliği veya adı yazılmaz (rev. 1.7).
// Uzunluklar code point olarak sayılır (1.5); zod'un `.min/.max`'ı UTF-16 birimi saydığı için
// kullanılmaz.
import { z } from 'zod';
import { FIELD_LIMITS } from '../limits.ts';
import { codePointLengthBetween } from '../primitives.ts';

const L = FIELD_LIMITS.clientError;

export const SCREEN_NAME_PATTERN = /^[a-z0-9/_-]+$/;

const text = (limits: { min: number; max: number }, base = z.string()) =>
  base.superRefine(codePointLengthBetween(limits.min, limits.max));

export const clientErrorRequestSchema = z.strictObject({
  message: text(L.message),
  stack: text(L.stack).optional(),
  appVersion: text(L.appVersion),
  osVersion: text(L.osVersion),
  screen: text(L.screen, z.string().regex(SCREEN_NAME_PATTERN)),
});
export type ClientErrorRequest = z.input<typeof clientErrorRequestSchema>;

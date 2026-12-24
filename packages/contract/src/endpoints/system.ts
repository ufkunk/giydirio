// Sistem uçları (sözleşme bölüm 4).
import { z } from 'zod';
import { META_LEGAL_DOCUMENTS } from '../enums.ts';
import { appVersionSchema } from '../http.ts';

/** 4.1 `GET /api/health`: `200 {"status":"ok"}` veya `503 {"status":"unavailable"}`. */
export const healthResponseSchema = z.strictObject({
  status: z.enum(['ok', 'unavailable']),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

const legalDocumentInfoSchema = z.strictObject({
  version: z.number().int().positive(),
  url: z.string().min(1),
});

/** 4.2 `limits` nesnesinin biçimi; değerler `META_LIMITS`'tedir. */
export const metaLimitsSchema = z.strictObject({
  wardrobeItems: z.number().int().positive(),
  batchSelect: z.number().int().positive(),
  originalBytes: z.number().int().positive(),
  uploadBytes: z.number().int().positive(),
  uploadMaxSide: z.number().int().positive(),
  captionChars: z.number().int().positive(),
  reportDescriptionChars: z.number().int().positive(),
  minAge: z.number().int().positive(),
  shareItemCopies: z.number().int().positive(),
  cutoutBytes: z.number().int().positive(),
  cutoutMaxSide: z.number().int().positive(),
  cutoutCoverage: z.strictObject({
    min: z.number().min(0).max(1),
    max: z.number().min(0).max(1),
  }),
});

/** 4.2 `GET /api/v1/meta` `200`. */
export const metaResponseSchema = z.strictObject({
  minAppVersion: appVersionSchema,
  legal: z.strictObject(
    Object.fromEntries(META_LEGAL_DOCUMENTS.map((doc) => [doc, legalDocumentInfoSchema])) as Record<
      (typeof META_LEGAL_DOCUMENTS)[number],
      typeof legalDocumentInfoSchema
    >,
  ),
  locationConsentTextVersion: z.number().int().positive(),
  supportEmail: z.string().min(1),
  accountDeletionUrl: z.string().min(1),
  passwordResetUrl: z.string().min(1),
  weatherAttribution: z.string().min(1),
  limits: metaLimitsSchema,
  registrationOpen: z.boolean(),
  uploadsOpen: z.boolean(),
});
export type MetaResponse = z.infer<typeof metaResponseSchema>;

// 4.2 `GET /api/v1/meta` (oturumsuz; jeton yok sayılır; sürüm kontrolünden muaf). Uygulama açılışta
// ve öne geldiğinde çağırır; `minAppVersion` ile "Güncelle" ekranına karar verir (mimari 8.7).
import { META_LEGAL_DOCUMENTS, META_LIMITS, type MetaResponse } from '@kombin/contract';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context.ts';
import {
  LEGAL_DOCUMENT_PATHS,
  LEGAL_DOCUMENT_VERSIONS,
  LOCATION_CONSENT_TEXT_VERSION,
  WEATHER_ATTRIBUTION,
  WEB_PATHS,
} from '../legal/documents.ts';

export async function metaRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const base = ctx.config.publicBaseUrl;
  const legal = Object.fromEntries(
    META_LEGAL_DOCUMENTS.map((doc) => [
      doc,
      { version: LEGAL_DOCUMENT_VERSIONS[doc], url: `${base}${LEGAL_DOCUMENT_PATHS[doc]}` },
    ]),
  ) as MetaResponse['legal'];

  app.get('/meta', { config: { auth: 'none' } }, async (): Promise<MetaResponse> => {
    const capacity = await ctx.capacity.current();
    return {
      minAppVersion: ctx.config.minAppVersion,
      legal,
      locationConsentTextVersion: LOCATION_CONSENT_TEXT_VERSION,
      // Ayar eksikse boş dize döner; o durumda sağlık ucu 503'tür ve yayın başlamaz (4.1).
      supportEmail: ctx.config.supportEmail ?? '',
      accountDeletionUrl: `${base}${WEB_PATHS.accountDeletion}`,
      passwordResetUrl: `${base}${WEB_PATHS.passwordReset}`,
      weatherAttribution: WEATHER_ATTRIBUTION,
      limits: {
        ...META_LIMITS,
        cutoutCoverage: { ...META_LIMITS.cutoutCoverage },
      },
      registrationOpen: capacity.registrationOpen,
      uploadsOpen: capacity.uploadsOpen,
    };
  });
}

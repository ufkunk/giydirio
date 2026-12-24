// Kombin (G4) testleri için sahte sunucu: `me` (tercihler, konum rızası), 6.5, 6.6, 10.1, 11.1-11.3
// ve gardırop uçları (wardrobeFixtures). Her uç testte `handlers` ile değiştirilebilir.
import type { WardrobeItem } from '@kombin/contract';
import { META, sessionBody } from './appHarness';
import { jsonResponse, type RecordedRequest } from './helpers';
import { itemId, makeItem, media, startServer } from './wardrobeFixtures';

export const ISTANBUL = 745044;
export const ANKARA = 323786;

export function weatherBody(overrides: Record<string, unknown> = {}) {
  return {
    weather: {
      localDate: '2026-12-12',
      timeZone: 'Europe/Istanbul',
      source: 'LOCATION',
      cityId: null,
      tempNowC: 11,
      tempMinC: 6,
      tempMaxC: 14,
      precipitation: true,
      symbol: 'lightrain',
      conditionText: 'Hafif yağmurlu',
      season: 'SPRING_AUTUMN',
      fetchedAt: '2026-12-12T07:40:00.000Z',
      attribution: 'Hava verisi: MET Norway',
      ...overrides,
    },
  };
}

export function outfitKey(n: number): string {
  return `${String(n).repeat(64).slice(0, 64)}`;
}

export function outfit(n: number, items: number[], overrides: Record<string, unknown> = {}) {
  const slots = ['TOP', 'BOTTOM', 'SHOES', 'OUTERWEAR', 'ACCESSORY'] as const;
  return {
    outfitKey: outfitKey(n),
    items: items.map((id, index) => ({
      itemId: itemId(id),
      slot: slots[index] ?? 'ACCESSORY',
      photo: media(id),
      cleanupStatus: 'FAILED',
      activeView: 'ORIGINAL',
      cutout: null,
    })),
    notes: [],
    feedback: null,
    wornToday: false,
    ...overrides,
  };
}

export function suggestionsBody(overrides: Record<string, unknown> = {}) {
  return {
    status: 'OK',
    localDate: '2026-12-12',
    season: 'SPRING_AUTUMN',
    outfits: [outfit(1, [1, 2, 3]), outfit(2, [4, 2]), outfit(3, [1, 5])],
    message: null,
    actions: [],
    canRelax: false,
    ...overrides,
  };
}

export type Me = Omit<ReturnType<typeof sessionBody>['me'], 'preferences' | 'locationConsent'> & {
  preferences: { cityId: number | null; lastActivity: string | null; avatarId: number | null };
  locationConsent: { status: string; textVersion: number | null; updatedAt: string | null };
};

export interface OutfitServer {
  me: Me;
  requests: RecordedRequest[];
  items: WardrobeItem[];
  /** Yol → yanıt; `null` dönerse varsayılan. */
  handle: (request: RecordedRequest, path: string) => Response | null;
}

/** Varsayılan: 5 etiketli hazır parça, avatar seçili (14), rıza yok, kayıtlı şehir yok. */
export function startOutfitServer(
  meChanges: Partial<Me> = {},
  stats: Partial<{
    total: number;
    untagged: number;
    dirty: number;
    processing: number;
    failed: number;
  }> = {},
): OutfitServer {
  const items = [1, 2, 3, 4, 5].map((n) =>
    makeItem(n, { category: (['TOP', 'BOTTOM', 'SHOES', 'TOP', 'ACCESSORY'] as const)[n - 1] }),
  );
  const base = sessionBody().me;
  const me: Me = {
    ...base,
    ...meChanges,
    preferences: { ...base.preferences, avatarId: 14, ...meChanges.preferences },
    locationConsent: { ...base.locationConsent, ...meChanges.locationConsent },
  } as Me;
  const fake = startServer(items, stats);
  const server: OutfitServer = { me, requests: fake.requests, items, handle: () => null };
  fake.override = (request, path) => {
    const custom = server.handle(request, path);
    if (custom) return custom;
    if (path === '/meta') return jsonResponse(200, META);
    if (path === '/me' && request.method === 'GET') return jsonResponse(200, { me: server.me });
    if (path === '/me/preferences' && request.method === 'PATCH') {
      const changes = JSON.parse(request.body ?? '{}') as Partial<Me['preferences']>;
      server.me = {
        ...server.me,
        preferences: { ...server.me.preferences, ...changes },
      } as Me;
      return jsonResponse(200, { preferences: server.me.preferences });
    }
    if (path === '/me/location-consent' && request.method === 'PUT') {
      const body = JSON.parse(request.body ?? '{}') as { action: string; textVersion: number };
      server.me = {
        ...server.me,
        locationConsent: {
          status: body.action,
          textVersion: body.textVersion,
          updatedAt: '2026-12-12T08:00:00.000Z',
        },
      } as unknown as Me;
      return jsonResponse(200, { locationConsent: server.me.locationConsent });
    }
    if (path === '/weather') {
      const cityId = bodyOf(request).cityId;
      return jsonResponse(
        200,
        typeof cityId === 'number' ? weatherBody({ source: 'CITY', cityId }) : weatherBody(),
      );
    }
    if (path === '/suggestions') return jsonResponse(200, suggestionsBody());
    if (path === '/outfit-feedback' || path.startsWith('/outfit-feedback/')) {
      return new Response(null, { status: 204 });
    }
    return null;
  };
  return server;
}

export function bodyOf(request: RecordedRequest | undefined): Record<string, unknown> {
  return JSON.parse(request?.body ?? '{}') as Record<string, unknown>;
}

export function apiError(status: number, code: string, message: string) {
  return jsonResponse(status, { error: { code, message } });
}

export { makeItem };

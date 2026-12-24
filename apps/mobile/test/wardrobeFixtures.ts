// Gardırop testleri için parça ve sahte sunucu (sözleşme 8.x).
import type { WardrobeItem } from '@kombin/contract';
import { META, sessionBody } from './appHarness';
import { jsonResponse, mockFetch, type RecordedRequest } from './helpers';

export function itemId(n: number): string {
  return `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

export function uploadId(n: number): string {
  return `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

export function media(n: number): NonNullable<WardrobeItem['photo']> {
  return {
    mediaId: `cccccccc-0000-4000-8000-${String(n).padStart(12, '0')}`,
    width: null,
    height: null,
    sizes: ['small', 'large'],
  };
}

export function makeItem(n: number, overrides: Partial<WardrobeItem> = {}): WardrobeItem {
  return {
    id: itemId(n),
    clientUploadId: uploadId(n),
    status: 'READY',
    photo: media(n),
    cleanupStatus: 'FAILED',
    preferredView: 'CUTOUT',
    activeView: 'ORIGINAL',
    cutout: null,
    category: 'TOP',
    colors: ['RED'],
    seasons: ['WINTER'],
    activities: [],
    suggestedColor: 'RED',
    isTagged: true,
    isDirty: false,
    createdAt: `2026-12-1${n % 10}T08:00:00.000Z`,
    updatedAt: '2026-12-16T08:00:00.000Z',
    ...overrides,
  };
}

export interface FakeServer {
  items: WardrobeItem[];
  stats: {
    total: number;
    limit: number;
    untagged: number;
    dirty: number;
    processing: number;
    failed: number;
  };
  requests: RecordedRequest[];
  /** Belirli bir istek için yanıtı değiştirir (`null` = varsayılan). */
  override: (request: RecordedRequest, path: string) => Response | null;
}

function apiPath(url: string): string {
  return url.split('/api/v1')[1] ?? url;
}

/** Oturumlu kullanıcı + gardırop uçları. */
export function startServer(
  items: WardrobeItem[],
  statsOverrides: Partial<FakeServer['stats']> = {},
) {
  const server: FakeServer = {
    items: [...items],
    stats: {
      total: items.filter((i) => i.status !== 'FAILED').length,
      limit: 300,
      untagged: items.filter((i) => !i.isTagged && i.status !== 'FAILED').length,
      dirty: items.filter((i) => i.isDirty).length,
      processing: 0,
      failed: items.filter((i) => i.status === 'FAILED').length,
      ...statsOverrides,
    },
    requests: [],
    override: () => null,
  };
  const { requests } = mockFetch((request) => {
    const path = apiPath(request.url);
    const custom = server.override(request, path);
    if (custom) return custom;
    if (path === '/meta') return jsonResponse(200, META);
    if (path === '/me') return jsonResponse(200, sessionBody().me);
    if (path === '/wardrobe/stats') return jsonResponse(200, server.stats);
    if (path.startsWith('/wardrobe/items?')) {
      const query = path.split('?')[1] ?? '';
      let list = server.items;
      if (query.includes('tagged=false'))
        list = list.filter((i) => !i.isTagged && i.status !== 'FAILED');
      if (query.includes('dirty=true')) list = list.filter((i) => i.isDirty);
      return jsonResponse(200, { items: list, nextCursor: null });
    }
    const match = /^\/wardrobe\/items\/([0-9a-f-]+)$/.exec(path);
    if (match) {
      const found = server.items.find((i) => i.id === match[1]);
      if (request.method === 'DELETE') {
        server.items = server.items.filter((i) => i.id !== match[1]);
        return found ? new Response(null, { status: 204 }) : jsonResponse(404, notFound());
      }
      if (!found) return jsonResponse(404, notFound());
      if (request.method === 'PATCH') {
        const changes = JSON.parse(request.body ?? '{}') as Partial<WardrobeItem>;
        const updated: WardrobeItem = { ...found, ...changes };
        updated.isTagged =
          updated.category !== null && updated.colors.length > 0 && updated.seasons.length > 0;
        if (changes.preferredView) {
          updated.activeView =
            changes.preferredView === 'CUTOUT' && updated.cutout ? 'CUTOUT' : 'ORIGINAL';
        }
        server.items = server.items.map((i) => (i.id === found.id ? updated : i));
        return jsonResponse(200, { item: updated });
      }
      return jsonResponse(200, { item: found });
    }
    return jsonResponse(404, notFound());
  });
  server.requests = requests;
  return server;
}

export function notFound() {
  return { error: { code: 'NOT_FOUND', message: 'Bulunamadı.' } };
}

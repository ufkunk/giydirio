// M1 kalanı: çıkışta (ve 401'de) uçuştaki oturumlu mutasyonlar iptal edilir; çıkış isteği (5.5)
// iptal edilmez; mutasyon önbelleği boşalır ve hiçbir mutasyon kalıcı depoya yazılmaz.
import { QueryClient } from '@tanstack/react-query';
import { signOut } from '../src/api/auth';
import { apiRequest, inFlightAuthedCountForTests } from '../src/api/client';
import { PERSIST_DEHYDRATE_OPTIONS } from '../src/query/queryClient';
import { loadSession } from '../src/session/session';
import { resetApp, seedSession } from './appHarness';
import { jsonResponse, mockFetch } from './helpers';

/** İptal edilene kadar bekleyen sahte ağ. `/auth/logout` hemen 204 döner. */
function hangingNetwork() {
  return mockFetch(
    (request) =>
      new Promise<Response>((resolve, reject) => {
        if (request.url.endsWith('/auth/logout')) {
          resolve(new Response(null, { status: 204 }));
          return;
        }
        request.signal?.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        );
        if (request.url.endsWith('/never')) return;
        resolve(jsonResponse(200, {}));
      }),
  );
}

beforeEach(async () => {
  await resetApp();
  seedSession();
  await loadSession();
});

it('çıkışta uçuştaki oturumlu mutasyon iptal edilir; çıkış isteği sürer; mutasyon önbelleği boşalır', async () => {
  const { requests } = hangingNetwork();
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const mutation = queryClient.getMutationCache().build(queryClient, {
    mutationKey: ['kiyafet-ekle'],
    mutationFn: () => apiRequest('/never', { method: 'POST', body: { name: 'Mont' } }),
  });
  const running = mutation.execute(undefined).then(
    () => 'resolved',
    (error: unknown) => (error instanceof Error ? error.name : String(error)),
  );
  await Promise.resolve();
  expect(inFlightAuthedCountForTests()).toBe(1);

  const { serverLogout } = await signOut(queryClient);
  await serverLogout;

  expect(await running).toBe('AbortError');
  const posted = requests.find((r) => r.url.endsWith('/never'))!;
  const logout = requests.find((r) => r.url.endsWith('/auth/logout'))!;
  expect(posted.signal?.aborted).toBe(true);
  expect(logout.signal?.aborted ?? false).toBe(false);
  expect(logout.headers.Authorization).toMatch(/^Bearer /);
  expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
  expect(inFlightAuthedCountForTests()).toBe(0);
  queryClient.clear();
});

it('mutasyonlar hiçbir zaman kalıcı önbelleğe yazılmaz (şifre içeren gövdeler dahil)', () => {
  expect(PERSIST_DEHYDRATE_OPTIONS.shouldDehydrateMutation()).toBe(false);
});

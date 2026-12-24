// 4.2 `GET /api/v1/meta` (oturumsuz, sürüm kontrolünden muaf). Açılışta ve uygulama öne
// geldiğinde en çok saatte bir çağrılır (staleTime 1 sa + odak yenilemesi).
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { MetaResponse } from '@kombin/contract';
import { apiRequest } from './client.ts';
import { applyMinAppVersion } from './updateGate.ts';

export const META_QUERY_KEY = ['meta'] as const;
export const META_STALE_TIME_MS = 60 * 60 * 1000;

/** Açılış en çok bu kadar bekler (S-01); dolunca bağlantı yok sayılır. */
export const META_TIMEOUT_MS = 10_000;

export function fetchMeta(signal?: AbortSignal): Promise<MetaResponse> {
  return apiRequest<MetaResponse>('/meta', { auth: false, signal, timeoutMs: META_TIMEOUT_MS });
}

export function useMeta() {
  const query = useQuery({
    queryKey: META_QUERY_KEY,
    queryFn: ({ signal }) => fetchMeta(signal),
    staleTime: META_STALE_TIME_MS,
  });
  const minAppVersion = query.data?.minAppVersion;
  useEffect(() => {
    if (typeof minAppVersion === 'string') applyMinAppVersion(minAppVersion);
  }, [minAppVersion]);
  return query;
}

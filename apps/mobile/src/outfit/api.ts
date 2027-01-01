// Hava, konum rızası, tercihler, öneri ve öneri geri bildirimi uçları (sözleşme 6.5, 6.6, 10.1,
// 11.1-11.3). Yanıtlar katı doğrulanmaz (sözleşme 1.1); ekranın dayandığı alanlar denetlenir.
// Konum yalnız 10.1'in gövdesinde gider; hiçbir hata metnine ve sorgu anahtarına yazılmaz.
import type {
  Activity,
  Conditions,
  LocationConsent,
  Me,
  OutfitVerdict,
  Preferences,
  SuggestionsResponse,
  UpdatePreferencesRequest,
  Weather,
} from '@kombin/contract';
import type { QueryClient } from '@tanstack/react-query';
import { apiRequest } from '../api/client.ts';
import { patchQueryData } from '../query/patchCache.ts';
import { ME_QUERY_KEY } from '../session/userData.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unexpected(): Error {
  return new Error('Beklenmeyen yanıt.');
}

/** Bir öneri isteğinin girdisi (11.1). `localDate` yalnız önbellek anahtarıdır, gönderilmez. */
export interface SuggestionInput {
  readonly activity: Activity;
  readonly conditions: Conditions;
  readonly timeZone: string;
  readonly localDate: string;
  readonly ignoreDislikes: boolean;
  readonly relaxRules: boolean;
}

function conditionsKey(conditions: Conditions): string {
  return conditions.type === 'WEATHER'
    ? `W:${conditions.tempMaxC}:${conditions.precipitation ? 1 : 0}`
    : `M:${conditions.season}`;
}

/** Sorgu anahtarları. Konum (koordinat) hiçbir anahtara girmez; anahtar kalıcı önbelleğe yazılır. */
export const OUTFIT_KEYS = {
  all: ['outfit'] as const,
  weather: (localDate: string, source: string) => ['outfit', 'weather', localDate, source] as const,
  suggestions: (input: SuggestionInput) =>
    [
      'outfit',
      'suggestions',
      input.localDate,
      input.activity,
      conditionsKey(input.conditions),
      input.ignoreDislikes,
      input.relaxRules,
    ] as const,
};

// ---------- 6.5 / 6.6 ----------

/** 6.5 `PATCH /me/preferences`; başarıda `me` önbelleği güncellenir. */
export async function updatePreferences(
  client: QueryClient,
  changes: UpdatePreferencesRequest,
): Promise<Preferences> {
  const value = await apiRequest<unknown>('/me/preferences', { method: 'PATCH', body: changes });
  const preferences = isRecord(value) ? value.preferences : undefined;
  if (!isRecord(preferences)) throw unexpected();
  const next = preferences as unknown as Preferences;
  patchQueryData<Me>(client, ME_QUERY_KEY, (old) => (old ? { ...old, preferences: next } : old));
  return next;
}

/** 6.6 `PUT /me/location-consent`; başarıda `me.locationConsent` güncellenir. */
export async function putLocationConsent(
  client: QueryClient,
  action: 'GRANTED' | 'WITHDRAWN',
  textVersion: number,
): Promise<LocationConsent> {
  const value = await apiRequest<unknown>('/me/location-consent', {
    method: 'PUT',
    body: { action, textVersion },
  });
  const consent = isRecord(value) ? value.locationConsent : undefined;
  if (!isRecord(consent) || typeof consent.status !== 'string') throw unexpected();
  const next = consent as unknown as LocationConsent;
  patchQueryData<Me>(client, ME_QUERY_KEY, (old) =>
    old ? { ...old, locationConsent: next } : old,
  );
  return next;
}

// ---------- 10.1 ----------

export type WeatherRequestBody =
  | { location: { lat: number; lon: number }; timeZone: string }
  | { cityId: number; timeZone: string };

export async function fetchWeather(
  body: WeatherRequestBody,
  signal?: AbortSignal,
): Promise<Weather> {
  const value = await apiRequest<unknown>('/weather', { method: 'POST', body, signal });
  const weather = isRecord(value) ? value.weather : undefined;
  if (
    !isRecord(weather) ||
    typeof weather.tempMaxC !== 'number' ||
    typeof weather.precipitation !== 'boolean'
  ) {
    throw unexpected();
  }
  return weather as unknown as Weather;
}

// ---------- 11.1 ----------

export async function fetchSuggestions(
  input: SuggestionInput,
  mode: 'INITIAL' | 'MORE' = 'INITIAL',
  signal?: AbortSignal,
): Promise<SuggestionsResponse> {
  const value = await apiRequest<unknown>('/suggestions', {
    method: 'POST',
    signal,
    body: {
      activity: input.activity,
      timeZone: input.timeZone,
      conditions: input.conditions,
      mode,
      ignoreDislikes: input.ignoreDislikes,
      relaxRules: input.relaxRules,
    },
  });
  if (!isRecord(value) || typeof value.status !== 'string' || !Array.isArray(value.outfits)) {
    throw unexpected();
  }
  return {
    ...(value as unknown as SuggestionsResponse),
    outfits: value.outfits.filter(
      (outfit): outfit is SuggestionsResponse['outfits'][number] =>
        isRecord(outfit) && typeof outfit.outfitKey === 'string' && Array.isArray(outfit.items),
    ),
    actions: Array.isArray(value.actions) ? (value.actions as SuggestionsResponse['actions']) : [],
    message: typeof value.message === 'string' ? value.message : null,
    canRelax: value.canRelax === true,
  };
}

/** "Kombin öner": her dokunuşta sunucuya gider (aynı gün aynı girdi aynı kümeyi verir, 11.1). */
export function requestSuggestions(
  client: QueryClient,
  input: SuggestionInput,
): Promise<SuggestionsResponse> {
  return client.fetchQuery({
    queryKey: OUTFIT_KEYS.suggestions(input),
    queryFn: ({ signal }) => fetchSuggestions(input, 'INITIAL', signal),
    staleTime: 0,
    retry: false,
  });
}

// ---------- 11.2 / 11.3 ----------

export async function putFeedback(
  itemIds: readonly string[],
  verdict: OutfitVerdict,
): Promise<void> {
  await apiRequest<unknown>('/outfit-feedback', {
    method: 'PUT',
    body: { itemIds, verdict },
  });
}

export async function deleteFeedback(outfitKey: string): Promise<void> {
  await apiRequest<void>(`/outfit-feedback/${encodeURIComponent(outfitKey)}`, {
    method: 'DELETE',
  });
}

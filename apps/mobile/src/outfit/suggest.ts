// "Kombin öner" isteği (11.1 INITIAL) ve K-04'teki eylem düğmelerinin hedefleri. K-03 ve G-10 (ilk
// seçim "Devam") aynı akışı kullanır. Sonuç `flow`'a yazılır; K-04 isteği önbellekten okur.
import { seasonFromTempMax, type Me, type SuggestionsResponse } from '@kombin/contract';
import type { QueryClient } from '@tanstack/react-query';
import type { useRouter } from 'expo-router';
import { patchQueryData } from '../query/patchCache.ts';
import { ME_QUERY_KEY } from '../session/userData.ts';
import { intake } from '../upload/intake.ts';
import { WARDROBE_KEYS } from '../wardrobe/api.ts';
import { setPendingWardrobeFilter } from '../wardrobe/pendingFilter.ts';
import { requestSuggestions, type SuggestionInput } from './api.ts';
import { updateOutfitFlow } from './flow.ts';
import { OUTFIT_TEXTS } from './texts.ts';

export type SuggestOutcome = 'ok' | 'empty' | 'failed';

type Router = ReturnType<typeof useRouter>;

/** 11.1 INITIAL. `EMPTY_WARDROBE` K-04'ü açmaz (K-03 boş gardırop hâli). */
export async function runSuggestions(
  client: QueryClient,
  input: SuggestionInput,
): Promise<SuggestOutcome> {
  let response: SuggestionsResponse;
  try {
    response = await requestSuggestions(client, input);
  } catch {
    updateOutfitFlow({ notice: 'network' });
    return 'failed';
  }
  // Sunucu `lastActivity`'yi öneri isteğinde kendisi günceller (6.5); önbellek de aynı olsun.
  patchQueryData<Me>(client, ME_QUERY_KEY, (old) =>
    old ? { ...old, preferences: { ...old.preferences, lastActivity: input.activity } } : old,
  );
  if (response.status === 'EMPTY_WARDROBE') {
    void client.invalidateQueries({ queryKey: WARDROBE_KEYS.stats });
    updateOutfitFlow({ notice: 'emptyWardrobe' });
    return 'empty';
  }
  updateOutfitFlow({ request: input, localResult: null, notice: null });
  return 'ok';
}

/** Hazır parçaların hepsi etiket bekliyor (telefonda hesaplandı): istek gitmeden K-04 bu hâli. */
export function localUntaggedResult(
  input: SuggestionInput,
  count: number,
  dirty: boolean,
): SuggestionsResponse {
  return {
    status: 'INSUFFICIENT',
    localDate: input.localDate,
    season:
      input.conditions.type === 'MANUAL'
        ? input.conditions.season
        : seasonFromTempMax(input.conditions.tempMaxC),
    outfits: [],
    actions: dirty ? ['TAG_ITEMS', 'ADD_ITEMS', 'SHOW_DIRTY'] : ['TAG_ITEMS', 'ADD_ITEMS'],
    canRelax: false,
    message: OUTFIT_TEXTS.untagged(count),
  };
}

export function openTagging(router: Router): void {
  router.push('/etiketleme');
}

export function openUpload(router: Router): void {
  void intake.start(() => router.push('/yukleme'));
}

export function openDirty(router: Router): void {
  setPendingWardrobeFilter('dirty');
  router.navigate('/gardirop');
}

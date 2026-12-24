// K-04 Öneriler (g4-oneri-5..9; KOMBIN-ONERI-01..03, AVATAR-01, GERIBILDIRIM-01; sözleşme 11.1-11.3).
// - İstek K-03'te (veya G-10 "Devam"da) yapılır; bu ekran aynı sorguyu önbellekten okur.
// - OK: yana kayan kartlar ("Öneri 1 / 3" + noktalar) ve "Başka öner" (MORE; NO_MORE'da bilgi
//   kutusu). SINGLE: tek tam genişlik kart + API mesajı + ikincil eylemler. INSUFFICIENT /
//   ALL_DISLIKED: mesaj bloğu + `actions` düğmeleri ("Kuralları gevşet" canRelax iken).
// - Beğendim / Beğenmedim iyimser; başarısızsa geri döner. Bağlantı yoksa kart içinde "Bağlantı yok."
//   + "Tekrar dene"; 422 ITEM_NOT_READY / 404'te API metni, yeniden deneme yok, öneriler yenilenir.
// - "Bunu giydim" (12.1; g4-oneri-7): onay penceresi yok, düğme "Kaydediliyor". `201` → P-10 alt
//   sayfası; `200` (aynı gün aynı kombin) → P-10 açılmaz, kartta "Bu kombini bugün zaten giydin." +
//   paylaşım hâli (12.1 `share`). Bağlantı yoksa kart içinde "Bağlantı yok." + "Tekrar dene" (kayıt
//   oluşmaz). 404 / ITEM_NOT_READY / INVALID_OUTFIT: API metni, öneriler yenilenir. 5xx: metin +
//   "Tekrar dene". `timeZone` telefondan, `conditions` K-03'teki hava / elle mevsimden.
import {
  ACTIVITY_LABELS_TR,
  ERROR_CODES,
  ITEM_CATEGORY_LABELS_TR,
  ITEM_COLOR_LABELS_TR,
  SEASON_LABELS_TR,
  type OutfitItem,
  type OutfitVerdict,
  type SuggestionsResponse,
  type WardrobeItem,
  type WearLog,
} from '@kombin/contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  FlatList,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiError, NetworkError } from '../api/errors.ts';
import { retryAfterOf } from '../auth/submitErrors.ts';
import { useMe } from '../api/me.ts';
import { avatarArt } from '../avatar/avatars.ts';
import { Button } from '../components/Button.tsx';
import { Icon } from '../components/Icon.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { TopBar } from '../components/TopBar.tsx';
import {
  OUTFIT_KEYS,
  deleteFeedback,
  fetchSuggestions,
  putFeedback,
  type SuggestionInput,
} from '../outfit/api.ts';
import { updateOutfitFlow, useOutfitFlow } from '../outfit/flow.ts';
import { OutfitCard, type Outfit } from '../outfit/OutfitCard.tsx';
import { StateBlock } from '../outfit/StateBlock.tsx';
import { openDirty, openTagging, openUpload } from '../outfit/suggest.ts';
import { OUTFIT_TEXTS as T, WEATHER_TEXTS, formatTemp } from '../outfit/texts.ts';
import { deviceTimeZone } from '../outfit/time.ts';
import { useIsOnline } from '../network/online.ts';
import { getShareBridge, shareStateOf, useShareBridge } from '../share/bridge.ts';
import { useShareQueue } from '../share/queue.ts';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import { useToast } from '../components/Toast.tsx';
import { WARDROBE_KEYS, bulkUpdate, fetchItemsByIds } from '../wardrobe/api.ts';
import { refreshWardrobe } from '../wardrobe/hooks.ts';
import { WARDROBE_TEXTS } from '../wardrobe/texts.ts';
import { WEAR_KEYS, createdBySameTap, postWearLog } from '../wear/api.ts';
import { ShareStateBox } from '../wear/components.tsx';
import { WEAR_TEXTS } from '../wear/texts.ts';
import { WornSheet, type DirtyState } from '../wear/WornSheet.tsx';

const CAROUSEL_GAP = 10;
const SUGGESTIONS_STALE_MS = 60_000;

type FeedbackError = { kind: 'network'; retry: () => void } | { kind: 'api'; text: string };

/** "Bunu giydim" sonrası kart içi kutu (P-10 açılmayan hâller). */
type WearInfo =
  | { kind: 'again'; wearLog: WearLog }
  | { kind: 'network' }
  | {
      kind: 'api';
      text: string;
      retryable: boolean;
      /** 429: "Tekrar dene" `Retry-After` dolana kadar pasif (M3a/M4a deseni). */
      waiting?: boolean;
    };

/** P-10 kuyruğu: art arda iki karta "Bunu giydim" (`201`) denirse ikinci sayfa ilki kapanınca açılır. */
interface WornEntry {
  readonly itemIds: readonly string[];
  readonly wearLog: WearLog;
}

/** Kartın parçaları değişmiş olabilir: öneriler yenilenmeli (404, hazır değil, kombin değil). */
function staleOutfitError(error: ApiError): boolean {
  return error.status === 404 || error.code === 'ITEM_NOT_READY' || error.code === 'INVALID_OUTFIT';
}

/** 8.6 `404` `details.itemIds`: bulunamayan parçalar (yoksa `null`). */
function missingItemIds(error: ApiError): ReadonlySet<string> | null {
  const ids = error.details?.itemIds;
  if (!Array.isArray(ids)) return null;
  return new Set(ids.filter((id): id is string => typeof id === 'string'));
}

function updateSet(set: ReadonlySet<string>, key: string, on: boolean): ReadonlySet<string> {
  const next = new Set(set);
  if (on) next.add(key);
  else next.delete(key);
  return next;
}

function summaryText(input: SuggestionInput): string {
  const parts: string[] = [];
  if (input.conditions.type === 'WEATHER') {
    parts.push(T.summaryMax(formatTemp(input.conditions.tempMaxC)));
    parts.push(T.summaryRain(input.conditions.precipitation));
  } else {
    parts.push(WEATHER_TEXTS.season(SEASON_LABELS_TR[input.conditions.season]));
  }
  parts.push(ACTIVITY_LABELS_TR[input.activity]);
  return parts.join(' · ');
}

export default function SuggestionsScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const flow = useOutfitFlow();
  const me = useMe(true);
  const input = flow.request;
  const local = flow.localResult;

  const query = useQuery({
    queryKey: input ? OUTFIT_KEYS.suggestions(input) : ['outfit', 'suggestions', 'none'],
    queryFn: ({ signal }) => {
      if (!input) throw new Error('Öneri isteği yok.');
      return fetchSuggestions(input, 'INITIAL', signal);
    },
    enabled: input !== null && local === null,
    staleTime: SUGGESTIONS_STALE_MS,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const [more, setMore] = useState<SuggestionsResponse | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const [noMore, setNoMore] = useState(false);
  const [overrides, setOverrides] = useState<ReadonlyMap<string, OutfitVerdict | null>>(
    () => new Map(),
  );
  const [busyKeys, setBusyKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [errors, setErrors] = useState<ReadonlyMap<string, FeedbackError>>(() => new Map());
  const [page, setPage] = useState(0);
  const client = useQueryClient();
  const online = useIsOnline();
  const bridge = useShareBridge();
  // Kuyruk hâli değişince (gönderiliyor → işleniyor) kart kutusu yeniden çizilir.
  useShareQueue();
  const [wearBusy, setWearBusy] = useState<ReadonlySet<string>>(() => new Set());
  const wearBusyRef = useRef(new Set<string>());
  /** 12.1 isteği yanıtsız kalan kartlar (M4b K1). */
  // K1: yanıtsız kalan ilk denemenin başlangıcı (kart başına); "Bugün giydin" kartlarda konmaz.
  // Değer `performance.now()` (tekdüze saat), 12.1 K1 çevirmesi için.
  const unansweredRef = useRef(new Map<string, number>());
  const wornKeysRef = useRef(new Set<string>());
  const [wearInfo, setWearInfo] = useState<ReadonlyMap<string, WearInfo>>(() => new Map());
  const [wornKeys, setWornKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [wornQueue, setWornQueue] = useState<readonly WornEntry[]>([]);
  const worn = wornQueue[0] ?? null;
  const [dirty, setDirty] = useState<DirtyState>({ kind: 'idle' });
  const waitTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = waitTimers.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);
  const { message: sheetToastMessage, show: showSheetToast, hide: hideSheetToast } = useToast();

  const result: SuggestionsResponse | undefined = more ?? local ?? query.data;
  const outfits = useMemo(() => result?.outfits ?? [], [result]);
  const art = avatarArt(me.data?.preferences.avatarId);

  // Kart değişince (yeni istek, "Başka öner") eski kutular ve sayfa sıfırlanır.
  useEffect(() => {
    setErrors(new Map());
    setWearInfo(new Map());
    setPage(0);
  }, [result]);

  // Kesik / renk bilgisi için parçaların gardırop kayıtları (8.3 `ids`; ekran okuyucu adı).
  const itemIds = useMemo(
    () => [...new Set(outfits.flatMap((outfit) => outfit.items.map((item) => item.itemId)))].sort(),
    [outfits],
  );
  const details = useQuery({
    queryKey: [...WARDROBE_KEYS.all, 'byIds', ...itemIds],
    queryFn: ({ signal }) => fetchItemsByIds(itemIds, signal),
    enabled: itemIds.length > 0,
    staleTime: SUGGESTIONS_STALE_MS,
  });
  const byId = useMemo(() => {
    const map = new Map<string, WardrobeItem>();
    for (const item of details.data ?? []) map.set(item.id, item);
    return map;
  }, [details.data]);

  const labelOf = useCallback(
    (item: OutfitItem) => {
      const colorsOf = byId.get(item.itemId)?.colors ?? [];
      const name = ITEM_CATEGORY_LABELS_TR[item.slot];
      const colorText = colorsOf.map((color) => ITEM_COLOR_LABELS_TR[color]).join(' ve ');
      return colorText ? `${name}, ${colorText}. ${T.openPhoto}` : `${name}. ${T.openPhoto}`;
    },
    [byId],
  );

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/kombin');
  }, [router]);

  const openItem = useCallback(
    (item: OutfitItem) => router.push(`/kombin-parca/${item.itemId}`),
    [router],
  );

  const feedbackOf = useCallback(
    (outfit: Outfit): OutfitVerdict | null =>
      overrides.has(outfit.outfitKey) ? (overrides.get(outfit.outfitKey) ?? null) : outfit.feedback,
    [overrides],
  );

  /** Parça başka cihazda değişti: öneriler arka planda yenilenir (INITIAL). */
  const refetchSuggestions = query.refetch;
  const refreshSuggestions = useCallback(() => {
    setMore(null);
    setNoMore(false);
    if (local === null) void refetchSuggestions();
  }, [local, refetchSuggestions]);

  const sendFeedback = useCallback(
    async (outfit: Outfit, verdict: OutfitVerdict) => {
      const key = outfit.outfitKey;
      const setBusy = (on: boolean) =>
        setBusyKeys((current) => {
          const next = new Set(current);
          if (on) next.add(key);
          else next.delete(key);
          return next;
        });
      const setError = (error: FeedbackError | null) =>
        setErrors((current) => {
          const next = new Map(current);
          if (error) next.set(key, error);
          else next.delete(key);
          return next;
        });
      const setOverride = (value: OutfitVerdict | null) =>
        setOverrides((current) => new Map(current).set(key, value));
      const before = feedbackOf(outfit);
      const next = before === verdict ? null : verdict;
      setOverride(next);
      setError(null);
      setBusy(true);
      try {
        if (next === null) await deleteFeedback(key);
        else
          await putFeedback(
            outfit.items.map((item) => item.itemId),
            next,
          );
        // "Beğendiğim kombinler" (G-09) bir sonraki açılışta güncel olsun.
        void client.invalidateQueries({ queryKey: WEAR_KEYS.liked });
      } catch (error) {
        setOverride(before);
        if (error instanceof ApiError) {
          setError({ kind: 'api', text: error.message });
          if (error.status === 404 || error.code === 'ITEM_NOT_READY') refreshSuggestions();
        } else {
          setError({ kind: 'network', retry: () => void sendFeedback(outfit, verdict) });
        }
      } finally {
        setBusy(false);
      }
    },
    [feedbackOf, refreshSuggestions, client],
  );

  const setWearInfoFor = useCallback((key: string, info: WearInfo | null) => {
    setWearInfo((current) => {
      const next = new Map(current);
      if (info) next.set(key, info);
      else next.delete(key);
      return next;
    });
  }, []);

  /** "Bunu giydim" (12.1). İstek sürerken aynı karta ikinci dokunuş yok sayılır. */
  const wear = useCallback(
    async (outfit: Outfit) => {
      const key = outfit.outfitKey;
      if (!input || wearBusyRef.current.has(key)) return;
      wearBusyRef.current.add(key);
      setWearBusy((current) => updateSet(current, key, true));
      setWearInfoFor(key, null);
      // 12.1 K1: geçen süre tekdüze saatle ölçülür (telefon saati değişse de kaymaz).
      const startedAt = performance.now();
      const alreadyWorn = outfit.wornToday || wornKeysRef.current.has(key);
      const itemIds = outfit.items.map((item) => item.itemId);
      try {
        const response = await postWearLog({
          itemIds,
          activity: input.activity,
          timeZone: deviceTimeZone(),
          conditions: input.conditions,
        });
        wornKeysRef.current.add(key);
        setWornKeys((current) => updateSet(current, key, true));
        void client.invalidateQueries({ queryKey: WEAR_KEYS.wearLogs });
        // M4b K1 (yönetici kararı): önceki deneme yanıtsız kaldıysa (ağ hatası / zaman aşımı) kayıt
        // o denemede oluşmuş olabilir; `200` + `share: null` (ve bu kayda ait gönderim yok) `201`
        // sayılır ve P-10 açılır. Yalnız bir kez: işaret yanıt gelince silinir.
        const firstAttempt = unansweredRef.current.get(key);
        unansweredRef.current.delete(key);
        // Sözleşme 12.1 (rev. 1.12.7, K9 K-1): kayıt bu dokunuşun ilk gönderiminden (yanıtın `Date`
        // başlığıyla sunucu saatine çevrilmiş) önce oluşmuşsa bu dokunuş oluşturmamıştır; `Date`
        // yoksa/okunamıyorsa P-10 açılmaz.
        const unanswered = firstAttempt !== undefined && createdBySameTap(response, firstAttempt);
        const firstWear =
          response.created ||
          (unanswered &&
            response.wearLog.share === null &&
            !(getShareBridge()?.hasLocalPhoto(response.wearLog.id) ?? false));
        if (firstWear) {
          // P-10 açıksa yeni kayıt kuyruğa girer; açık sayfa ve durumu bozulmaz.
          const entry: WornEntry = { itemIds, wearLog: response.wearLog };
          setWornQueue((queue) => [...queue, entry]);
        } else {
          setWearInfoFor(key, { kind: 'again', wearLog: response.wearLog });
        }
      } catch (error) {
        if (error instanceof NetworkError) {
          if (!alreadyWorn && !unansweredRef.current.has(key)) {
            unansweredRef.current.set(key, startedAt);
          }
          setWearInfoFor(key, { kind: 'network' });
        } else if (error instanceof ApiError && error.status === 429) {
          // Retry-After dolana kadar "Tekrar dene" pasif; sonra etkin olur.
          setWearInfoFor(key, { kind: 'api', text: error.message, retryable: true, waiting: true });
          const timers = waitTimers.current;
          const previous = timers.get(key);
          if (previous) clearTimeout(previous);
          timers.set(
            key,
            setTimeout(
              () => {
                timers.delete(key);
                setWearInfo((current) => {
                  const info = current.get(key);
                  if (info?.kind !== 'api' || !info.waiting) return current;
                  return new Map(current).set(key, { ...info, waiting: false });
                });
              },
              retryAfterOf(error) * 1000,
            ),
          );
        } else if (error instanceof ApiError) {
          setWearInfoFor(key, {
            kind: 'api',
            text: error.message,
            retryable: error.status >= 500,
          });
          if (staleOutfitError(error)) refreshSuggestions();
        } else {
          setWearInfoFor(key, {
            kind: 'api',
            text: ERROR_CODES.INTERNAL_ERROR.message,
            retryable: true,
          });
        }
      } finally {
        wearBusyRef.current.delete(key);
        setWearBusy((current) => updateSet(current, key, false));
      }
    },
    [input, client, refreshSuggestions, setWearInfoFor],
  );

  /**
   * P-10 "Parçaları kirli yap" [Z] (8.6, kombindeki bütün parçalar; aksesuar dahil). 8.6 atomiktir:
   * `404`'te `details.itemIds` (bulunamayanlar) çıkarılıp kalanlarla bir kez yeniden denenir; kalan
   * yoksa düğme kalkar.
   */
  const makeDirty = useCallback(async () => {
    if (!worn || dirty.kind === 'busy') return;
    const wearLogId = worn.wearLog.id;
    let ids = worn.itemIds;
    setDirty({ kind: 'busy' });
    for (;;) {
      try {
        const { updated } = await bulkUpdate({ itemIds: [...ids], changes: { isDirty: true } });
        setDirty({ kind: 'done' });
        showSheetToast(WEAR_TEXTS.dirtied(updated));
        void refreshWardrobe(client);
        return;
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
          void refreshWardrobe(client);
          const missing = missingItemIds(error);
          const remaining = missing ? ids.filter((id) => !missing.has(id)) : ids;
          if (remaining.length < ids.length) {
            ids = remaining;
            setWornQueue((queue) =>
              queue[0]?.wearLog.id === wearLogId
                ? [{ ...queue[0], itemIds: remaining }, ...queue.slice(1)]
                : queue,
            );
            if (remaining.length > 0) continue;
            setDirty({ kind: 'gone', text: error.message });
            return;
          }
          setDirty({ kind: 'error', text: error.message });
        } else if (error instanceof ApiError) {
          setDirty({ kind: 'error', text: error.message });
        } else if (error instanceof NetworkError) {
          setDirty({ kind: 'offline' });
        } else {
          setDirty({ kind: 'error', text: ERROR_CODES.INTERNAL_ERROR.message });
        }
        return;
      }
    }
  }, [worn, dirty.kind, showSheetToast, client]);

  /** P-10'u kapatır; kuyrukta bekleyen kayıt varsa onun sayfası temiz durumla açılır. */
  const nextWorn = useCallback(() => {
    setWornQueue((queue) => queue.slice(1));
    setDirty({ kind: 'idle' });
    hideSheetToast();
  }, [hideSheetToast]);

  const startShare = useMemo(() => {
    if (!bridge || !worn) return null;
    const log = worn.wearLog;
    return () => {
      nextWorn();
      bridge.start(log);
    };
  }, [bridge, worn, nextWorn]);

  const askMore = useCallback(async () => {
    if (!input || moreBusy) return;
    setMoreBusy(true);
    setMoreFailed(false);
    try {
      const response = await fetchSuggestions(input, 'MORE');
      if (response.outfits.length === 0) setNoMore(true);
      else setMore(response);
    } catch {
      setMoreFailed(true);
    } finally {
      setMoreBusy(false);
    }
  }, [input, moreBusy]);

  const rerun = useCallback(
    (changes: Partial<Pick<SuggestionInput, 'ignoreDislikes' | 'relaxRules'>>) => {
      if (!input) return;
      setMore(null);
      setNoMore(false);
      setOverrides(new Map());
      updateOutfitFlow({ request: { ...input, ...changes }, localResult: null });
    },
    [input],
  );

  // Kart var ama avatar yok (ör. başka cihazda hesap sıfırlandı): önce G-10.
  const needsAvatar = outfits.length > 0 && art === null && me.data !== undefined;
  useEffect(() => {
    if (needsAvatar) router.replace({ pathname: '/avatar-sec', params: { mod: 'ilk' } });
  }, [needsAvatar, router]);

  const cardWidth = Math.min(width - 72, 420);
  const singleWidth = width - spacing.lg * 2;

  const errorBox = (key: string): ReactNode => {
    const error = errors.get(key);
    if (!error) return null;
    if (error.kind === 'api') {
      return <MessageBox kind="err" icon="uyari" text={error.text} testID="feedback-error" />;
    }
    return (
      <MessageBox kind="err" icon="baglantiyok" text={T.offline} testID="feedback-offline">
        <Button
          label={T.retry}
          variant="secondary"
          small
          icon="yenile"
          onPress={error.retry}
          testID="feedback-retry"
        />
      </MessageBox>
    );
  };

  const wearBox = (outfit: Outfit): ReactNode => {
    const info = wearInfo.get(outfit.outfitKey);
    if (!info) return null;
    if (info.kind === 'network') {
      return (
        <MessageBox kind="err" icon="baglantiyok" text={T.offline} testID="wear-offline">
          <Button
            label={T.retry}
            variant="secondary"
            small
            icon="yenile"
            onPress={() => void wear(outfit)}
            testID="wear-retry"
          />
        </MessageBox>
      );
    }
    if (info.kind === 'api') {
      return (
        <MessageBox
          kind="err"
          icon={info.waiting !== undefined ? 'saat' : 'uyari'}
          text={info.text}
          testID="wear-error"
        >
          {info.retryable ? (
            <Button
              label={T.retry}
              variant="secondary"
              small
              icon="yenile"
              disabled={info.waiting === true}
              onPress={() => void wear(outfit)}
              testID="wear-retry"
            />
          ) : null}
        </MessageBox>
      );
    }
    const log = info.wearLog;
    return (
      <>
        <MessageBox kind="info" icon="bilgi" text={WEAR_TEXTS.alreadyWorn} testID="wear-again" />
        <ShareStateBox
          state={shareStateOf(log, bridge)}
          showProcessing={false}
          onRetry={bridge ? () => bridge.retry(log.id) : null}
          offline={!online}
          testID="wear-share"
        />
      </>
    );
  };

  const renderCard = (outfit: Outfit, index: number, total: number, cardW: number) =>
    art ? (
      <OutfitCard
        outfit={outfit}
        art={art}
        width={cardW}
        header={total > 1 ? T.cardTitle(index + 1, total) : null}
        feedback={feedbackOf(outfit)}
        feedbackBusy={busyKeys.has(outfit.outfitKey)}
        feedbackError={errorBox(outfit.outfitKey)}
        labelOf={labelOf}
        onFeedback={(verdict) => void sendFeedback(outfit, verdict)}
        onOpenItem={openItem}
        worn={outfit.wornToday || wornKeys.has(outfit.outfitKey)}
        wearBusy={wearBusy.has(outfit.outfitKey)}
        onWear={() => void wear(outfit)}
        wearInfo={wearBox(outfit)}
      />
    ) : null;

  const onCarouselScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const next = Math.round(event.nativeEvent.contentOffset.x / (cardWidth + CAROUSEL_GAP));
    setPage(Math.max(0, Math.min(outfits.length - 1, next)));
  };

  let body: ReactNode;
  if (!input) {
    body = <StateBlock icon="kombin" title={T.notFound} testID="suggestions-missing" />;
  } else if (!result) {
    body = query.isError ? (
      <View style={styles.padded}>
        <MessageBox kind="err" icon="baglantiyok" text={T.failed} testID="suggestions-failed">
          <Button
            label={T.retry}
            variant="secondary"
            small
            icon="yenile"
            onPress={() => void query.refetch()}
          />
        </MessageBox>
      </View>
    ) : (
      <View style={styles.loading} testID="suggestions-loading">
        <ActivityIndicator color={colors.textMuted} />
        <Text style={[styles.loadingText, { color: colors.textMuted }]}>{T.preparing}</Text>
      </View>
    );
  } else if (outfits.length > 0 && result.status === 'SINGLE' && !more) {
    const outfit = outfits[0];
    body = (
      <View style={styles.padded}>
        {outfit ? renderCard(outfit, 0, 1, singleWidth) : null}
        {result.message ? (
          <View style={styles.gapTop}>
            <MessageBox kind="info" icon="bilgi" text={result.message} testID="single-message" />
          </View>
        ) : null}
        <View style={[styles.row, styles.gapTop]}>
          {result.actions.includes('ADD_ITEMS') ? (
            <Button
              label={T.addItems}
              variant="secondary"
              small
              icon="arti"
              onPress={() => openUpload(router)}
              style={styles.grow}
              testID="action-add"
            />
          ) : null}
          {result.actions.includes('SHOW_DIRTY') ? (
            <Button
              label={T.showDirty}
              variant="secondary"
              small
              icon="kirli"
              onPress={() => openDirty(router)}
              style={styles.grow}
              testID="action-dirty"
            />
          ) : null}
        </View>
      </View>
    );
  } else if (outfits.length > 0) {
    body = (
      <View>
        <FlatList
          horizontal
          data={outfits}
          keyExtractor={(outfit) => outfit.outfitKey}
          showsHorizontalScrollIndicator={false}
          snapToInterval={cardWidth + CAROUSEL_GAP}
          decelerationRate="fast"
          disableIntervalMomentum
          contentContainerStyle={styles.carousel}
          ItemSeparatorComponent={CarouselGap}
          onScroll={onCarouselScroll}
          scrollEventThrottle={32}
          renderItem={({ item, index }) => renderCard(item, index, outfits.length, cardWidth)}
          testID="suggestions-carousel"
        />
        {outfits.length > 1 ? (
          <View
            style={styles.dots}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            {outfits.map((outfit, index) => (
              <View
                key={outfit.outfitKey}
                style={[
                  styles.dot,
                  index === page
                    ? { width: 20, backgroundColor: colors.primary, borderColor: colors.primary }
                    : { borderColor: colors.borderStrong },
                ]}
              />
            ))}
          </View>
        ) : null}
        <View style={styles.padded}>
          {noMore ? (
            <MessageBox kind="info" icon="bilgi" text={T.noMore} testID="no-more" />
          ) : (
            <>
              <Button
                label={T.more}
                variant="secondary"
                icon="yenile"
                onPress={() => void askMore()}
                busy={moreBusy}
                busyLabel={T.preparing}
                testID="more"
              />
              {moreFailed ? (
                <View style={styles.gapTop}>
                  <MessageBox kind="err" icon="baglantiyok" text={T.failed} testID="more-failed">
                    <Button
                      label={T.retry}
                      variant="secondary"
                      small
                      icon="yenile"
                      onPress={() => void askMore()}
                    />
                  </MessageBox>
                </View>
              ) : null}
            </>
          )}
        </View>
      </View>
    );
  } else {
    body = (
      <MessageBlock
        result={result}
        onTag={() => openTagging(router)}
        onAdd={() => openUpload(router)}
        onDirty={() => openDirty(router)}
        onRelax={() => rerun({ relaxRules: true })}
        onShowDisliked={() => rerun({ ignoreDislikes: true })}
      />
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <TopBar title={T.suggestionsTitle} onBack={leave} />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + spacing.lg }}>
        {input ? (
          <View style={styles.summary}>
            <Icon name="gunes" color={colors.textMuted} size={sizes.iconInline} />
            <Text style={[styles.summaryText, { color: colors.textMuted }]} testID="summary">
              {summaryText(input)}
            </Text>
          </View>
        ) : null}
        {body}
      </ScrollView>
      <WornSheet
        visible={worn !== null}
        onShare={startShare}
        dirty={dirty}
        onMakeDirty={() => void makeDirty()}
        onClose={nextWorn}
        toast={sheetToastMessage}
        onToastHide={hideSheetToast}
      />
    </View>
  );
}

function CarouselGap() {
  return <View style={{ width: CAROUSEL_GAP }} />;
}

/** INSUFFICIENT / ALL_DISLIKED / EMPTY_WARDROBE (g4-oneri-8 `mesajBlok`). */
function MessageBlock({
  result,
  onTag,
  onAdd,
  onDirty,
  onRelax,
  onShowDisliked,
}: {
  result: SuggestionsResponse;
  onTag: () => void;
  onAdd: () => void;
  onDirty: () => void;
  onRelax: () => void;
  onShowDisliked: () => void;
}) {
  if (result.status === 'EMPTY_WARDROBE') {
    // Sözleşme 11.1: API `message`'ı yerine G-01 boş gardırop metni ve "Gardırobunu yükle".
    return (
      <StateBlock
        icon="gardirop"
        title={WARDROBE_TEXTS.emptyTitle}
        body={WARDROBE_TEXTS.emptyBody}
        testID="suggestions-EMPTY_WARDROBE"
      >
        <Button
          label={WARDROBE_TEXTS.emptyAction}
          icon="galeri"
          onPress={onAdd}
          testID="action-upload"
        />
      </StateBlock>
    );
  }
  const disliked = result.status === 'ALL_DISLIKED';
  const tag = result.actions.includes('TAG_ITEMS');
  const add =
    result.actions.includes('ADD_ITEMS') || result.actions.includes('UPLOAD_WARDROBE') || disliked;
  return (
    <StateBlock
      icon={disliked ? 'begenme' : 'gardirop'}
      tone={disliked ? 'primary' : 'warning'}
      title={result.message ?? T.noMore}
      titleStyle="h3"
      testID={`suggestions-${result.status}`}
    >
      {tag ? <Button label={T.tagItems} icon="etiket" onPress={onTag} testID="action-tag" /> : null}
      {add ? (
        <Button
          label={T.addItems}
          icon="arti"
          variant={tag ? 'secondary' : 'primary'}
          onPress={onAdd}
          testID="action-add"
        />
      ) : null}
      {result.actions.includes('SHOW_DIRTY') ? (
        <Button
          label={T.showDirty}
          icon="kirli"
          variant="secondary"
          onPress={onDirty}
          testID="action-dirty"
        />
      ) : null}
      {disliked || result.actions.includes('SHOW_DISLIKED') ? (
        <Button
          label={T.showDisliked}
          variant="secondary"
          onPress={onShowDisliked}
          testID="action-disliked"
        />
      ) : null}
      {result.canRelax ? (
        <Button label={T.relax} variant="text" onPress={onRelax} testID="action-relax" />
      ) : null}
    </StateBlock>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  summary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
  },
  summaryText: { ...typography.small, flex: 1 },
  carousel: { paddingHorizontal: spacing.lg },
  dots: { flexDirection: 'row', justifyContent: 'center', gap: spacing.sm, marginTop: spacing.md },
  dot: { width: 8, height: 8, borderRadius: radius.full, borderWidth: 1.5 },
  padded: { paddingHorizontal: spacing.lg, paddingTop: spacing.lg },
  loading: { paddingVertical: spacing.giant, alignItems: 'center', gap: spacing.sm },
  loadingText: { ...typography.small },
  gapTop: { marginTop: spacing.md },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  grow: { flexGrow: 1, flexBasis: 140 },
});

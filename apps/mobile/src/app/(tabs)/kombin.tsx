// K-03 Kombin sekmesi (g4-oneri-1/3/4; KOMBIN-HAVA-01/-02, AKTIVITE-01, ONERI-01/-02, YASAL-02).
// - Hava nereden alınır: plan.ts `planWeather` (rıza, metin sürümü, telefon izni, kayıtlı/bugünlük
//   şehir, konum hatası). Rıza gerekiyorsa K-01 (ConsentView) bu sekmede çizilir.
// - Hava 10.1 POST /weather; en çok 15 dakikada bir (staleTime). Konum ~2 km'ye kabalaştırılır
//   (`coarsenLocation`, karar 56), yalnız
//   istek gövdesinde gider; sorgu anahtarına ve kalıcı önbelleğe girmez.
// - Hata sırası: adım 1 yalnız "Şehir seç"; seçilen şehirle de alınamazsa adım 2 "Mevsimi seç".
// - "Kombin öner": telefonda gardırop denetimi (boş / hazırlanıyor / hepsi etiket bekliyor) → avatar
//   yoksa G-10 → 11.1 INITIAL → K-04. Hava gelmeden dokunulursa önce hava, sonra öneri.
import {
  ACTIVITIES,
  ACTIVITY_LABELS_TR,
  ERROR_CODES,
  SEASON_LABELS_TR,
  type Activity,
  type Conditions,
  type Weather,
} from '@kombin/contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { ApiError, NetworkError, isApiError } from '../../api/errors.ts';
import { useMe } from '../../api/me.ts';
import { useMeta } from '../../api/meta.ts';
import { avatarArt } from '../../avatar/avatars.ts';
import { Button } from '../../components/Button.tsx';
import { Chip } from '../../components/Chip.tsx';
import { MessageBox } from '../../components/MessageBox.tsx';
import { ConsentView, type ConsentNotice } from '../../outfit/ConsentView.tsx';
import { OUTFIT_KEYS, fetchWeather } from '../../outfit/api.ts';
import { grantLocationConsent } from '../../outfit/consent.ts';
import { cityName } from '../../outfit/citySearch.ts';
import { updateOutfitFlow, useOutfitFlow } from '../../outfit/flow.ts';
import {
  LocationUnavailableError,
  currentRoundedPosition,
  requestLocationPermission,
  useLocationPermission,
} from '../../outfit/location.ts';
import { planWeather, precheckWardrobe } from '../../outfit/plan.ts';
import { SeasonSheet } from '../../outfit/SeasonSheet.tsx';
import { StateBlock } from '../../outfit/StateBlock.tsx';
import { localUntaggedResult, openUpload, runSuggestions } from '../../outfit/suggest.ts';
import { OUTFIT_TEXTS as T, WEATHER_TEXTS } from '../../outfit/texts.ts';
import { deviceTimeZone, useLocalDate } from '../../outfit/time.ts';
import {
  WeatherCard,
  WeatherErrorCard,
  WeatherNeedCityCard,
  WeatherSkeleton,
} from '../../outfit/WeatherCard.tsx';
import type { SuggestionInput } from '../../outfit/api.ts';
import { ME_QUERY_KEY } from '../../session/userData.ts';
import { useTheme } from '../../theme/theme.ts';
import { spacing, typography } from '../../theme/tokens.ts';
import { useWardrobeStats } from '../../wardrobe/hooks.ts';
import { WARDROBE_TEXTS } from '../../wardrobe/texts.ts';

/** Hava en çok 15 dakikada bir istenir (sözleşme 10.1). */
const WEATHER_STALE_MS = 15 * 60 * 1000;

function weatherRetry(failureCount: number, error: unknown): boolean {
  // 503'ü sunucu zaten 4 sn bekleyip verir; yalnız bağlantı hatası yeniden denenir.
  return error instanceof NetworkError && failureCount < 2;
}

export default function OutfitScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const client = useQueryClient();
  const me = useMe(true);
  const meta = useMeta();
  const flow = useOutfitFlow();
  const stats = useWardrobeStats();
  const { permission, setPermission } = useLocationPermission();
  const localDate = useLocalDate();
  const timeZone = deviceTimeZone();

  const [activity, setActivity] = useState<Activity | null>(null);
  const [activityTouched, setActivityTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pendingSuggest, setPendingSuggest] = useState(false);
  const [showPreparing, setShowPreparing] = useState(false);
  const [seasonOpen, setSeasonOpen] = useState(false);
  const [consentBusy, setConsentBusy] = useState(false);
  const [consentNotice, setConsentNotice] = useState<ConsentNotice>(null);

  const preferences = me.data?.preferences;
  const savedCityId = preferences?.cityId ?? null;
  const shownActivity = activityTouched ? activity : (preferences?.lastActivity ?? null);

  const todayCityId = flow.todayCity?.localDate === localDate ? flow.todayCity.cityId : null;
  const cityPickedToday = flow.cityPickedOn === localDate;
  const locationFailed = flow.locationFailedOn === localDate || cityPickedToday;
  const plan = me.data
    ? planWeather({
        consent: me.data.locationConsent,
        savedCityId,
        metaConsentVersion: meta.data?.locationConsentTextVersion ?? null,
        todayCityId,
        permission,
        forceConsent: flow.forceConsent,
        locationFailed,
        consentUnavailable: flow.consentUnavailable,
        consentDeclined: flow.consentDeclined,
      })
    : ({ kind: 'wait' } as const);

  const source =
    plan.kind === 'location' ? 'LOCATION' : plan.kind === 'city' ? `CITY:${plan.cityId}` : null;
  const weather = useQuery({
    queryKey: OUTFIT_KEYS.weather(localDate, source ?? 'NONE'),
    enabled: source !== null,
    staleTime: WEATHER_STALE_MS,
    retry: weatherRetry,
    queryFn: async ({ signal }) => {
      if (plan.kind === 'city') return fetchWeather({ cityId: plan.cityId, timeZone }, signal);
      const location = await currentRoundedPosition();
      return fetchWeather({ location, timeZone }, signal);
    },
  });
  // 429 (sözleşme 10.1): bugün alınmış son hava özeti kullanılır (başka kaynaktan da olabilir);
  // hiç yoksa mevsim seçimi sunulur, şehir kaydetmeye zorlanmaz.
  const rateLimited = source !== null && isApiError(weather.error, 'RATE_LIMITED');
  const lastWeatherToday =
    rateLimited && !weather.data
      ? client
          .getQueriesData<Weather>({ queryKey: ['outfit', 'weather', localDate] })
          .map(([, data]) => data)
          .filter((data): data is Weather => data !== undefined)
          .sort((a, b) => b.fetchedAt.localeCompare(a.fetchedAt))[0]
      : undefined;
  const weatherData = source !== null ? (weather.data ?? lastWeatherToday) : undefined;
  const weatherError = source !== null && !weatherData ? weather.error : null;
  const weatherLoading = source !== null && !weatherData && !weatherError;

  // Konumla alınamadı: 403 → rıza yeniden; konum yok → şehir; 503 → kayıtlı şehir varsa onunla.
  const handledError = useRef<unknown>(null);
  useEffect(() => {
    if (!weatherError || handledError.current === weatherError || source !== 'LOCATION') return;
    handledError.current = weatherError;
    if (isApiError(weatherError, 'LOCATION_CONSENT_REQUIRED')) {
      updateOutfitFlow({ forceConsent: true });
      void client.invalidateQueries({ queryKey: ME_QUERY_KEY });
    } else if (weatherError instanceof LocationUnavailableError) {
      updateOutfitFlow({ locationFailedOn: localDate });
    } else if (
      weatherError instanceof ApiError &&
      weatherError.code !== 'RATE_LIMITED' &&
      savedCityId !== null
    ) {
      updateOutfitFlow({ locationFailedOn: localDate });
    }
  }, [weatherError, source, client, localDate, savedCityId]);

  // Rıza var, telefonun izni henüz sorulmadı: sistem penceresi bir kez açılır.
  const asked = useRef(false);
  useEffect(() => {
    if (plan.kind !== 'askPermission' || asked.current) return;
    asked.current = true;
    void requestLocationPermission().then(setPermission);
  }, [plan.kind, setPermission]);

  // Şehir gerekiyor (rıza geri çekilmiş / izin yok / konum alınamadı, kayıtlı şehir yok): K-02 bir kez.
  useFocusEffect(
    useCallback(() => {
      if (plan.kind !== 'pickCity' || flow.cityPrompted) return;
      updateOutfitFlow({ cityPrompted: true });
      router.push('/sehir-sec');
    }, [plan.kind, flow.cityPrompted, router]),
  );

  const isCitySource = plan.kind === 'city';
  const errorStep: 1 | 2 =
    rateLimited || (isCitySource && (locationFailed || plan.temporary || cityPickedToday)) ? 2 : 1;
  const manualSeason = flow.manualSeason?.localDate === localDate ? flow.manualSeason.season : null;
  const weatherFailed =
    weatherError !== null && !(weatherError instanceof NetworkError) && source !== null;
  const usableManualSeason = weatherFailed && errorStep === 2 ? manualSeason : null;

  const tempMaxC = weatherData?.tempMaxC;
  const precipitation = weatherData?.precipitation;
  const conditions = useMemo<Conditions | null>(() => {
    if (tempMaxC !== undefined && precipitation !== undefined) {
      return { type: 'WEATHER', tempMaxC, precipitation };
    }
    return usableManualSeason ? { type: 'MANUAL', season: usableManualSeason } : null;
  }, [tempMaxC, precipitation, usableManualSeason]);

  const precheck = useMemo(() => precheckWardrobe(stats.data), [stats.data]);
  // Sunucu EMPTY_WARDROBE dediyse (telefondaki sayaç eskiydi) o söz geçer; sekmeden çıkınca unutulur.
  const emptyWardrobe = precheck.kind === 'empty' || flow.notice === 'emptyWardrobe';
  useFocusEffect(
    useCallback(
      () => () => {
        updateOutfitFlow({ notice: null });
      },
      [],
    ),
  );
  const preparing = showPreparing && precheck.kind === 'preparing';

  // Çift dokunuş: `busy` durumu bir sonraki çizime kadar güncellenmez; ref hemen korur.
  const suggesting = useRef(false);
  const suggest = useCallback(async () => {
    const chosen = shownActivity;
    if (!chosen || busy || suggesting.current || !me.data) return;
    updateOutfitFlow({ notice: null });
    if (precheck.kind === 'empty') {
      updateOutfitFlow({ notice: 'emptyWardrobe' });
      return;
    }
    if (precheck.kind === 'preparing') {
      setShowPreparing(true);
      return;
    }
    if (!conditions) {
      if (weatherLoading) setPendingSuggest(true);
      return;
    }
    const input: SuggestionInput = {
      activity: chosen,
      conditions,
      timeZone,
      localDate,
      ignoreDislikes: false,
      relaxRules: false,
    };
    if (precheck.kind === 'allUntagged') {
      updateOutfitFlow({
        request: input,
        localResult: localUntaggedResult(input, precheck.count, precheck.dirty),
      });
      router.push('/oneriler');
      return;
    }
    if (!avatarArt(me.data.preferences.avatarId)) {
      updateOutfitFlow({ request: input, localResult: null });
      router.push({ pathname: '/avatar-sec', params: { mod: 'ilk' } });
      return;
    }
    suggesting.current = true;
    setBusy(true);
    const outcome = await runSuggestions(client, input);
    suggesting.current = false;
    setBusy(false);
    if (outcome === 'ok') router.push('/oneriler');
  }, [
    shownActivity,
    busy,
    me.data,
    precheck,
    conditions,
    weatherLoading,
    timeZone,
    localDate,
    router,
    client,
  ]);

  // Hava beklenirken dokunulduysa hava gelince öneri istenir; hava alınamazsa bekleme biter.
  useEffect(() => {
    if (!pendingSuggest) return;
    if (conditions) {
      setPendingSuggest(false);
      void suggest();
    } else if (!weatherLoading) {
      setPendingSuggest(false);
    }
  }, [pendingSuggest, conditions, weatherLoading, suggest]);

  const grantLocation = useCallback(async () => {
    setConsentBusy(true);
    setConsentNotice(null);
    // İzin isteği rıza yazıldıktan sonra grantLocationConsent içinde; plan yeniden sormasın.
    const askedBefore = asked.current;
    asked.current = true;
    const outcome = await grantLocationConsent(client);
    setConsentBusy(false);
    if (outcome.kind === 'granted') {
      handledError.current = null;
      setPermission(outcome.permission);
      return;
    }
    asked.current = askedBefore;
    if (outcome.kind === 'notice') setConsentNotice(outcome.notice);
  }, [client, setPermission]);

  const pickCity = useCallback(
    (todayOnly: boolean) => {
      router.push(todayOnly ? { pathname: '/sehir-sec', params: { gun: '1' } } : '/sehir-sec');
    },
    [router],
  );

  if (plan.kind === 'consent') {
    const notice: ConsentNotice =
      consentNotice ??
      (plan.reason === 'required'
        ? { kind: 'required', message: ERROR_CODES.LOCATION_CONSENT_REQUIRED.message }
        : plan.reason === 'updated'
          ? { kind: 'updated' }
          : null);
    return (
      <View style={[styles.screen, { backgroundColor: colors.bg }]}>
        <ConsentView
          busy={consentBusy}
          notice={notice}
          onUseLocation={() => void grantLocation()}
          onPickCity={() => {
            setConsentNotice(null);
            updateOutfitFlow({ consentDeclined: true });
            pickCity(false);
          }}
        />
      </View>
    );
  }

  let weatherBlock: ReactNode;
  if (plan.kind === 'pickCity') {
    weatherBlock = <WeatherNeedCityCard onPickCity={() => pickCity(false)} />;
  } else if (weatherData) {
    // Rozet gösterilen havanın kendi kaynağından (429'da başka kaynaktan son hava olabilir).
    const label =
      weatherData.source === 'CITY'
        ? WEATHER_TEXTS.byCity(
            cityName(weatherData.cityId ?? (plan.kind === 'city' ? plan.cityId : null)) ?? '',
          )
        : WEATHER_TEXTS.byLocation;
    weatherBlock = (
      <WeatherCard
        weather={weatherData}
        sourceLabel={label}
        onPickCity={() => pickCity(plan.kind === 'location' || (isCitySource && plan.temporary))}
      />
    );
  } else if (weatherError instanceof NetworkError) {
    weatherBlock = (
      <MessageBox kind="err" icon="baglantiyok" text={T.offline} testID="weather-offline">
        <Button
          label={T.retry}
          variant="secondary"
          small
          icon="yenile"
          onPress={() => void weather.refetch()}
        />
      </MessageBox>
    );
  } else if (weatherError) {
    weatherBlock = (
      <WeatherErrorCard
        step={errorStep}
        detail={rateLimited ? WEATHER_TEXTS.failedRateLimited : null}
        cityName={isCitySource ? cityName(plan.cityId) : null}
        seasonLabel={errorStep === 2 && manualSeason ? SEASON_LABELS_TR[manualSeason] : null}
        onPickCity={() => pickCity(false)}
        onPickSeason={() => setSeasonOpen(true)}
      />
    );
  } else {
    weatherBlock = <WeatherSkeleton />;
  }

  const working = busy || pendingSuggest;
  let reason: string | null = null;
  if (!shownActivity) reason = T.reasonActivity;
  else if (!conditions && !weatherLoading && plan.kind !== 'wait') {
    reason = weatherFailed && errorStep === 2 ? T.reasonSeason : T.reasonCity;
  }

  let lower: ReactNode;
  if (emptyWardrobe) {
    lower = (
      <StateBlock
        icon="gardirop"
        title={WARDROBE_TEXTS.emptyTitle}
        body={WARDROBE_TEXTS.emptyBody}
        testID="outfit-empty-wardrobe"
      >
        <Button
          label={WARDROBE_TEXTS.emptyAction}
          icon="galeri"
          onPress={() => {
            updateOutfitFlow({ notice: null });
            openUpload(router);
          }}
          testID="outfit-upload"
        />
      </StateBlock>
    );
  } else if (preparing) {
    lower = (
      <StateBlock icon="saat" title={T.emptyPreparingTitle} testID="outfit-preparing">
        <Button
          label={T.openWardrobe}
          icon="gardirop"
          onPress={() => router.navigate('/gardirop')}
          testID="outfit-open-wardrobe"
        />
      </StateBlock>
    );
  } else {
    lower = (
      <View>
        <Text style={[styles.label, { color: colors.textMuted }]}>{T.activityLabel}</Text>
        <View accessibilityRole="radiogroup" style={styles.chips}>
          {ACTIVITIES.map((value) => (
            <Chip
              key={value}
              label={ACTIVITY_LABELS_TR[value]}
              selected={value === shownActivity}
              disabled={working}
              onPress={() => {
                setActivityTouched(true);
                setActivity(value);
              }}
              testID={`activity-${value}`}
            />
          ))}
        </View>
      </View>
    );
  }

  const showButton = !emptyWardrobe && !preparing;

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
          {T.title}
        </Text>
        {weatherBlock}
        {lower}
      </ScrollView>
      {showButton ? (
        <View style={styles.bottom}>
          {flow.notice === 'network' && !working ? (
            <MessageBox kind="err" icon="baglantiyok" text={T.failed} testID="suggest-failed">
              <Button
                label={T.retry}
                variant="secondary"
                small
                icon="yenile"
                onPress={() => void suggest()}
                testID="suggest-retry"
              />
            </MessageBox>
          ) : null}
          <Button
            label={T.suggest}
            icon="kombin"
            onPress={() => void suggest()}
            disabled={reason !== null && !working}
            busy={working}
            busyLabel={T.preparing}
            testID="suggest"
          />
          {reason !== null && !working ? (
            <Text style={[styles.help, { color: colors.textMuted }]} testID="suggest-reason">
              {reason}
            </Text>
          ) : null}
        </View>
      ) : null}
      <SeasonSheet
        visible={seasonOpen}
        value={manualSeason}
        onClose={() => setSeasonOpen(false)}
        onSelect={(season) => {
          updateOutfitFlow({ manualSeason: { season, localDate } });
          setSeasonOpen(false);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { paddingHorizontal: spacing.lg, paddingBottom: spacing.lg },
  title: { ...typography.display, paddingTop: spacing.xs, paddingBottom: spacing.md },
  label: { ...typography.label, marginTop: spacing.lg, marginBottom: spacing.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  bottom: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md, gap: spacing.sm },
  help: { ...typography.small, textAlign: 'center' },
});

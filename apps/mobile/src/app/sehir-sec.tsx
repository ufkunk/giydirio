// K-02 Şehir seç (g4-oneri-2). Liste telefonda (contract `CITIES`), arama bağlantısız ve Türkçe harf
// duyarsız. Satıra dokununca:
// - varsayılan: 6.5 PATCH `cityId` (kalıcı), sonra K-03'e dönülür (hava orada istenir);
//   bağlantı yoksa satır seçili kalır, listenin üstünde "Bağlantı yok." + "Tekrar dene".
// - `gun=1` (konum kullanılırken hava kartındaki "Şehir seç" [Z]): seçim yalnız bugün geçerlidir,
//   PATCH yok; yardım cümlesi "Bu şehir yalnız bugün için kullanılır.".
// - `ayar=1` (Y-04 "Değiştir" / "Şehir seç"): kalıcı kayıt (varsayılan gibi) ama kombin sekmesinin
//   bugünkü akışına dokunulmaz: konum açıksa bugün yine konum kullanılır, Y-04'e dönülür.
import type { City } from '@kombin/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { NetworkError } from '../api/errors.ts';
import { useMe } from '../api/me.ts';
import { Button } from '../components/Button.tsx';
import { Icon } from '../components/Icon.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { IconButton, TopBar } from '../components/TopBar.tsx';
import { updatePreferences } from '../outfit/api.ts';
import { cityLabel, searchCities } from '../outfit/citySearch.ts';
import { updateOutfitFlow, useOutfitFlow } from '../outfit/flow.ts';
import { StateBlock } from '../outfit/StateBlock.tsx';
import { CITY_TEXTS as T, OUTFIT_TEXTS } from '../outfit/texts.ts';
import { useLocalDate } from '../outfit/time.ts';
import { useFocusedRef } from '../outfit/useFocusedRef.ts';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import { errorText } from '../wardrobe/errorText.ts';

type SaveError = { kind: 'network' } | { kind: 'api'; text: string } | null;

export default function CityPickerScreen() {
  const params = useLocalSearchParams<{ gun?: string; ayar?: string }>();
  const todayOnly = params.gun === '1';
  const fromSettings = params.ayar === '1';
  const router = useRouter();
  const client = useQueryClient();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const me = useMe(true);
  const flow = useOutfitFlow();
  const localDate = useLocalDate();
  const focused = useFocusedRef();
  const [query, setQuery] = useState('');
  const [pending, setPending] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SaveError>(null);

  const markedId =
    pending ??
    (todayOnly && flow.todayCity?.localDate === localDate
      ? flow.todayCity.cityId
      : (me.data?.preferences.cityId ?? null));
  const results = useMemo(() => searchCities(query), [query]);

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/kombin');
  }, [router]);

  const choose = useCallback(
    async (cityId: number) => {
      if (busy) return;
      setPending(cityId);
      setError(null);
      if (todayOnly) {
        updateOutfitFlow({ todayCity: { cityId, localDate }, cityPickedOn: localDate });
        leave();
        return;
      }
      setBusy(true);
      try {
        await updatePreferences(client, { cityId });
      } catch (caught) {
        setBusy(false);
        setError(
          caught instanceof NetworkError
            ? { kind: 'network' }
            : { kind: 'api', text: errorText(caught) },
        );
        return;
      }
      setBusy(false);
      // Kişi kayıt sürerken geri döndüyse başka ekranı kapatma.
      if (!focused.current) return;
      if (!fromSettings) updateOutfitFlow({ todayCity: null, cityPickedOn: localDate });
      leave();
    },
    [busy, todayOnly, fromSettings, localDate, client, leave, focused],
  );

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <TopBar title={T.title} onBack={leave} />
      <View style={styles.searchWrap}>
        <View
          style={[
            styles.search,
            { backgroundColor: colors.surface, borderColor: colors.borderStrong },
          ]}
        >
          <Icon name="ara" color={colors.textMuted} size={sizes.iconSmall} />
          <TextInput
            testID="city-search"
            value={query}
            onChangeText={setQuery}
            placeholder={T.search}
            placeholderTextColor={colors.textFaint}
            accessibilityLabel={T.search}
            autoCorrect={false}
            autoCapitalize="words"
            style={[styles.input, { color: colors.text }]}
          />
          {query ? (
            <IconButton icon="kapat" label={T.clearSearch} onPress={() => setQuery('')} />
          ) : null}
        </View>
      </View>
      {error ? (
        <View style={styles.box}>
          {error.kind === 'network' ? (
            <MessageBox
              kind="err"
              icon="baglantiyok"
              text={OUTFIT_TEXTS.offline}
              testID="city-offline"
            >
              <Button
                label={OUTFIT_TEXTS.retry}
                variant="secondary"
                small
                icon="yenile"
                onPress={() => pending !== null && void choose(pending)}
                testID="city-retry"
              />
            </MessageBox>
          ) : (
            <MessageBox kind="err" icon="uyari" text={error.text} testID="city-error" />
          )}
        </View>
      ) : (
        <Text style={[styles.help, { color: colors.textMuted }]}>
          {todayOnly ? T.helpToday : T.helpSaved}
        </Text>
      )}
      {results.length === 0 ? (
        <StateBlock icon="ara" title={T.notFound} testID="city-empty" />
      ) : (
        <FlatList
          data={results}
          keyExtractor={(city) => String(city.id)}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: insets.bottom + spacing.lg }}
          renderItem={({ item, index }) => (
            <CityRow
              city={item}
              selected={item.id === markedId}
              first={index === 0}
              last={index === results.length - 1}
              disabled={busy}
              onPress={() => void choose(item.id)}
            />
          )}
        />
      )}
    </View>
  );
}

function CityRow({
  city,
  selected,
  first,
  last,
  disabled,
  onPress,
}: {
  city: City;
  selected: boolean;
  first: boolean;
  last: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID={`city-${city.id}`}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      accessibilityLabel={cityLabel(city)}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        {
          backgroundColor: pressed ? colors.surface2 : colors.surface,
          borderColor: colors.border,
        },
        first && styles.rowFirst,
        last && styles.rowLast,
        !first && { borderTopColor: colors.border, borderTopWidth: 1 },
      ]}
    >
      <Text style={[styles.rowText, { color: colors.text }, selected && styles.bold]}>
        {cityLabel(city)}
      </Text>
      {selected ? <Icon name="onay" color={colors.primary} size={sizes.icon} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  searchWrap: { paddingHorizontal: spacing.lg, paddingTop: spacing.xs, paddingBottom: spacing.sm },
  search: {
    height: 44,
    borderRadius: 22,
    borderWidth: sizes.borderStrongWidth,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: 14,
    paddingRight: spacing.xs,
  },
  input: { ...typography.body, flex: 1, paddingVertical: 0 },
  help: { ...typography.small, paddingHorizontal: spacing.lg, paddingBottom: spacing.sm },
  box: { paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
  row: {
    minHeight: sizes.listRow,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    marginHorizontal: spacing.lg,
    borderLeftWidth: 1,
    borderRightWidth: 1,
  },
  rowFirst: {
    borderTopWidth: 1,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
  },
  rowLast: {
    borderBottomWidth: 1,
    borderBottomLeftRadius: radius.lg,
    borderBottomRightRadius: radius.lg,
  },
  rowText: { ...typography.body, flex: 1 },
  bold: { fontWeight: '600' },
});

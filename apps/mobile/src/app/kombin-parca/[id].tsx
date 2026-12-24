// K-06 Parça büyük görünüm (g4-oneri-9): öneri kartında avatardaki veya listedeki parçaya dokununca.
// Kullanılan görünüm (kesik görüntü açık nötr zeminde ya da orijinal fotoğraf), `large` boyut, 4:5
// alan; altında renk dairesi + kategori + "Renk · mevsimler". Görünüm buradan değiştirilmez (G-08).
// Kapat (×) ve geri tuşu kapatır. İki parmakla yakınlaştırma bu sürümde yok (rapor).
import { ITEM_CATEGORY_LABELS_TR, ITEM_COLOR_LABELS_TR, SEASON_LABELS_TR } from '@kombin/contract';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ITEM_COLOR_SWATCHES } from '../../components/Chip.tsx';
import { MessageBox } from '../../components/MessageBox.tsx';
import { TopBar } from '../../components/TopBar.tsx';
import { CUTOUT_BACKGROUND, ItemImage } from '../../media/ItemImage.tsx';
import { StateBlock } from '../../outfit/StateBlock.tsx';
import { OUTFIT_TEXTS } from '../../outfit/texts.ts';
import { useTheme } from '../../theme/theme.ts';
import { spacing, typography } from '../../theme/tokens.ts';
import { errorText, isNotFound } from '../../wardrobe/errorText.ts';
import { useWardrobeItem } from '../../wardrobe/hooks.ts';
import { displayedMedia } from '../../wardrobe/itemState.ts';

const SWATCH = 28;

export default function OutfitItemScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const id = typeof params.id === 'string' ? params.id : '';
  const router = useRouter();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const query = useWardrobeItem(id);
  const item = query.data;

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/oneriler');
  }, [router]);

  const category = item?.category ? ITEM_CATEGORY_LABELS_TR[item.category] : 'Parça';
  const shown = item ? displayedMedia(item) : null;
  const colorNames = item?.colors.map((color) => ITEM_COLOR_LABELS_TR[color]).join(' ve ') ?? '';
  const seasonNames = item?.seasons.map((season) => SEASON_LABELS_TR[season]).join(', ') ?? '';
  const detail = [colorNames, seasonNames].filter(Boolean).join(' · ');
  const firstColor = item?.colors[0];

  let body;
  if (item) {
    body = (
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}>
        <View
          accessible
          accessibilityRole="image"
          accessibilityLabel={colorNames ? `${category}, ${colorNames}` : category}
          testID="outfit-item-photo"
          style={[
            styles.photo,
            { backgroundColor: shown?.cutout ? CUTOUT_BACKGROUND : colors.surface2 },
          ]}
        >
          {shown ? (
            <View style={styles.square}>
              <ItemImage media={shown.media} size="large" cutout={shown.cutout} />
            </View>
          ) : null}
        </View>
        <View style={styles.info}>
          {firstColor ? (
            <View
              style={[
                styles.swatch,
                { backgroundColor: ITEM_COLOR_SWATCHES[firstColor], borderColor: colors.border },
              ]}
            />
          ) : null}
          <View style={styles.grow}>
            <Text style={[styles.h3, { color: colors.text }]}>{category}</Text>
            {detail ? (
              <Text style={[styles.small, { color: colors.textMuted }]}>{detail}</Text>
            ) : null}
          </View>
        </View>
      </ScrollView>
    );
  } else if (query.isError) {
    body = isNotFound(query.error) ? (
      <StateBlock icon="gardirop" title={OUTFIT_TEXTS.notFound} testID="outfit-item-missing" />
    ) : (
      <View style={styles.padded}>
        <MessageBox kind="err" icon="baglantiyok" text={errorText(query.error)} />
      </View>
    );
  } else {
    body = (
      <View style={styles.loading}>
        <ActivityIndicator color={colors.textMuted} />
      </View>
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <TopBar title={category} onBack={leave} closeIcon />
      {body}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { flexGrow: 1, justifyContent: 'center' },
  photo: {
    width: '100%',
    aspectRatio: 4 / 5,
    overflow: 'hidden',
    justifyContent: 'center',
  },
  square: { width: '100%', aspectRatio: 1 },
  info: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
  },
  swatch: { width: SWATCH, height: SWATCH, borderRadius: SWATCH / 2, borderWidth: 1 },
  grow: { flex: 1 },
  h3: { ...typography.h3 },
  small: { ...typography.small },
  padded: { padding: spacing.lg },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});

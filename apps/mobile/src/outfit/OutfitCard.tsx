// K-04 öneri kartı (g4-oneri-5..9): başlık "Öneri 1 / 3", avatar sahnesi, notlar (ayakkabı / dış
// giyim yok), "Kombindeki parçalar" şeridi (56'lık küçük resim + ad), Beğendim / Beğenmedim.
// Seçili düğme: `primary-soft` dolgu + 2 px `primary` kenar + başparmak yerine onay (yalnız renge
// dayanmaz), basılı-durum `checked`. Altta birincil "Bunu giydim" (g4-oneri-7; gönderilirken
// "Kaydediliyor", ikinci dokunuş yok sayılır); bugün giyildiyse başlık satırında "Bugün giydin".
import type { OutfitItem, OutfitVerdict, SuggestionsResponse } from '@kombin/contract';
import { ITEM_CATEGORY_LABELS_TR } from '@kombin/contract';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { AvatarArt } from '../avatar/avatars.ts';
import { Button } from '../components/Button.tsx';
import { Icon } from '../components/Icon.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { ItemImage } from '../media/ItemImage.tsx';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import { WornTodayBadge } from '../wear/components.tsx';
import { AvatarScene, cutoutOf } from './AvatarScene.tsx';
import { OUTFIT_TEXTS as T } from './texts.ts';

export type Outfit = SuggestionsResponse['outfits'][number];

/** Kartın iç boşluğu (maket `.card` padding 12): sahne genişliği = kart − 24. */
export const CARD_PADDING = 12;

function FeedbackButton({
  verdict,
  selected,
  disabled,
  onPress,
  testID,
}: {
  verdict: OutfitVerdict;
  selected: boolean;
  disabled: boolean;
  onPress: () => void;
  testID: string;
}) {
  const { colors } = useTheme();
  const label = verdict === 'LIKE' ? T.like : T.dislike;
  const fg = selected ? colors.primaryStrong : colors.text;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="togglebutton"
      accessibilityLabel={label}
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.fb,
        selected
          ? { backgroundColor: colors.primarySoft, borderColor: colors.primary, borderWidth: 2 }
          : {
              backgroundColor: pressed ? colors.surface2 : colors.surface,
              borderColor: colors.borderStrong,
              borderWidth: sizes.borderStrongWidth,
            },
      ]}
    >
      <Icon
        name={selected ? 'onay' : verdict === 'LIKE' ? 'begen' : 'begenme'}
        color={fg}
        size={sizes.iconSmall}
      />
      <Text style={[styles.fbLabel, { color: fg }]}>{label}</Text>
    </Pressable>
  );
}

function PartThumb({
  item,
  label,
  onPress,
}: {
  item: OutfitItem;
  label: string;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const cut = cutoutOf(item) ? item.cutout : null;
  const media = cut ?? item.photo;
  return (
    <Pressable
      testID={`part-${item.itemId}`}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={styles.part}
    >
      <View style={[styles.thumb, { backgroundColor: colors.surface2 }]}>
        {media ? <ItemImage media={media} size="small" cutout={cut !== null} /> : null}
      </View>
      <Text style={[styles.partName, { color: colors.textMuted }]} numberOfLines={1}>
        {ITEM_CATEGORY_LABELS_TR[item.slot]}
      </Text>
    </Pressable>
  );
}

export interface OutfitCardProps {
  outfit: Outfit;
  art: AvatarArt;
  width: number;
  /** "Öneri 1 / 3" başlığı; tek öneride (SINGLE) yok. */
  header: string | null;
  feedback: OutfitVerdict | null;
  feedbackBusy: boolean;
  /** Kart içi kutu (bağlantı yok + Tekrar dene veya API mesajı). */
  feedbackError: ReactNode;
  labelOf: (item: OutfitItem) => string;
  onFeedback: (verdict: OutfitVerdict) => void;
  onOpenItem: (item: OutfitItem) => void;
  /** Bugün bu kombine "Bunu giydim" denmiş (`wornToday` ya da bu oturumdaki kayıt). */
  worn: boolean;
  wearBusy: boolean;
  onWear: () => void;
  /** "Bunu giydim" altındaki kutular (zaten giydin, paylaşım hâli, bağlantı yok, hata). */
  wearInfo: ReactNode;
}

export function OutfitCard({
  outfit,
  art,
  width,
  header,
  feedback,
  feedbackBusy,
  feedbackError,
  labelOf,
  onFeedback,
  onOpenItem,
  worn,
  wearBusy,
  onWear,
  wearInfo,
}: OutfitCardProps) {
  const { colors } = useTheme();
  return (
    <View
      testID={`outfit-${outfit.outfitKey}`}
      style={[styles.card, { width, backgroundColor: colors.surface, borderColor: colors.border }]}
    >
      {header || worn ? (
        <View style={styles.headerRow}>
          {header ? (
            <Text accessibilityRole="header" style={[styles.header, { color: colors.text }]}>
              {header}
            </Text>
          ) : (
            <View style={styles.grow} />
          )}
          {worn ? <WornTodayBadge testID={`worn-badge-${outfit.outfitKey}`} /> : null}
        </View>
      ) : null}
      <AvatarScene
        art={art}
        items={outfit.items}
        width={width - CARD_PADDING * 2}
        labelOf={labelOf}
        onOpenItem={onOpenItem}
      />
      {outfit.notes.map((note) => (
        <View key={note} style={styles.note}>
          <MessageBox
            kind="info"
            icon="bilgi"
            text={note === 'NO_SHOES' ? T.noShoes : T.noOuterwear}
          />
        </View>
      ))}
      <View style={styles.strip} accessibilityLabel={T.partsLabel} accessibilityRole="list">
        {outfit.items.map((item) => (
          <PartThumb
            key={item.itemId}
            item={item}
            label={labelOf(item)}
            onPress={() => onOpenItem(item)}
          />
        ))}
      </View>
      <View style={styles.fbRow}>
        <FeedbackButton
          verdict="LIKE"
          selected={feedback === 'LIKE'}
          disabled={feedbackBusy}
          onPress={() => onFeedback('LIKE')}
          testID={`like-${outfit.outfitKey}`}
        />
        <FeedbackButton
          verdict="DISLIKE"
          selected={feedback === 'DISLIKE'}
          disabled={feedbackBusy}
          onPress={() => onFeedback('DISLIKE')}
          testID={`dislike-${outfit.outfitKey}`}
        />
      </View>
      {feedbackError ? <View style={styles.note}>{feedbackError}</View> : null}
      <View style={styles.wear}>
        <Button
          label={T.wear}
          icon="tisort"
          busy={wearBusy}
          busyLabel={T.wearSaving}
          onPress={onWear}
          testID={`wear-${outfit.outfitKey}`}
        />
      </View>
      {wearInfo ? <View style={styles.wearInfo}>{wearInfo}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radius.lg,
    borderWidth: 1,
    padding: CARD_PADDING,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginBottom: spacing.sm,
    minHeight: 24,
  },
  header: { ...typography.h3, flex: 1 },
  grow: { flex: 1 },
  wear: { marginTop: 10 },
  wearInfo: { marginTop: spacing.md, gap: spacing.sm },
  note: { marginTop: 10 },
  strip: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: 10 },
  part: { alignItems: 'center', gap: spacing.xs, minWidth: 56, minHeight: sizes.minTouch },
  thumb: { width: 56, height: 56, borderRadius: radius.sm, overflow: 'hidden' },
  partName: { fontSize: 13, lineHeight: 16 },
  fbRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md },
  fb: {
    flexGrow: 1,
    flexBasis: 120,
    minHeight: sizes.buttonSecondary,
    borderRadius: radius.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 10,
  },
  fbLabel: { ...typography.buttonSmall },
});

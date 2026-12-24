// Öneri kartı sahnesi (README 6.9, karar 40/42; ortak.mjs `giydirSahne`). Kullanılan görünümü kesik
// olan parça seçilen avatarın üstüne kendi tutturma çizgisine göre oturur (alt → üst/tek → dış →
// ayakkabı, en üstte baş katmanı); kesiği olmayan parça (temizleniyor, temizlenemedi, orijinal
// seçildi) avatarın yanında kendi bölgesinin hizasında 46'lık kart olur. Aksesuar her zaman sol üstte.
// M3b'ye kadar sunucu kesik üretmediği için bugün bütün parçalar yanda kart olarak görünür.
import type { ItemCategory, OutfitItem } from '@kombin/contract';
import { ITEM_CATEGORY_LABELS_TR } from '@kombin/contract';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { AvatarLayer } from '../avatar/AvatarFigure.tsx';
import {
  AVATAR_CANVAS,
  REGION_LAYER,
  REGION_OF_SLOT,
  placeOnAvatar,
  type AvatarArt,
  type Placement,
} from '../avatar/avatars.ts';
import { ItemImage } from '../media/ItemImage.tsx';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, typography } from '../theme/tokens.ts';

/** Sahne ölçüleri (giydirSahne): avatar 136 genişlik, üstten 8, sahne 288 yükseklik. */
export const SCENE_HEIGHT = 288;
const AVATAR_WIDTH = 136;
const AVATAR_TOP = 8;
const CARD = 46;
const EDGE = 8;
const LABEL_WIDTH = 62;
const SCALE = AVATAR_WIDTH / AVATAR_CANVAS.width;

/** Parça avatara giydirilecek mi: kullanılan görünüm kesik ve kesik görüntü ölçüleri belli. */
export function cutoutOf(item: OutfitItem): { width: number; height: number } | null {
  if (item.activeView !== 'CUTOUT' || !item.cutout) return null;
  const { width, height } = item.cutout;
  if (!width || !height) return null;
  return { width, height };
}

type CardSlot = Exclude<ItemCategory, 'ACCESSORY'>;

export interface AvatarSceneProps {
  art: AvatarArt;
  items: readonly OutfitItem[];
  width: number;
  /** Parçanın ekran okuyucu adı ("Üst, Mavi. Büyük fotoğrafı aç"). */
  labelOf: (item: OutfitItem) => string;
  onOpenItem: (item: OutfitItem) => void;
}

export function AvatarScene({ art, items, width, labelOf, onOpenItem }: AvatarSceneProps) {
  const { colors } = useTheme();
  const left = (width - AVATAR_WIDTH) / 2;
  const Y = (y: number) => AVATAR_TOP + y * SCALE;
  const X = (x: number) => left + x * SCALE;
  const R = width - EDGE - CARD;
  const cardPlace: Record<CardSlot, [number, number]> = {
    TOP: [R, Y(art.anchors.shoulder)],
    ONE_PIECE: [R, Y(art.anchors.shoulder)],
    BOTTOM: [R, Y(art.anchors.waist)],
    SHOES: [R, Y(art.anchors.floor) - CARD],
    OUTERWEAR: [EDGE, 84],
  };

  const dressed: { item: OutfitItem; box: Placement; layer: number }[] = [];
  const cards: OutfitItem[] = [];
  const accessory = items.find((item) => item.slot === 'ACCESSORY') ?? null;
  for (const item of items) {
    if (item.slot === 'ACCESSORY') continue;
    const region = REGION_OF_SLOT[item.slot];
    const size = cutoutOf(item);
    const box = region && size ? placeOnAvatar(art, region, size) : null;
    if (region && box) dressed.push({ item, box, layer: REGION_LAYER[region] });
    else cards.push(item);
  }
  dressed.sort((a, b) => a.layer - b.layer);

  const cardStyle = [
    styles.card,
    { backgroundColor: colors.surface, borderColor: colors.surface },
  ] as const;

  return (
    <View
      testID="avatar-scene"
      style={[styles.scene, { width, height: SCENE_HEIGHT, backgroundColor: colors.surface2 }]}
    >
      <View style={[styles.abs, { left, top: AVATAR_TOP }]} pointerEvents="none">
        <AvatarLayer art={art} layer="base" width={AVATAR_WIDTH} />
      </View>
      {dressed.map(({ item, box }) =>
        item.cutout ? (
          <View
            key={`img-${item.itemId}`}
            pointerEvents="none"
            style={[
              styles.abs,
              {
                left: X(box.x),
                top: Y(box.y),
                width: box.width * SCALE,
                height: box.height * SCALE,
              },
            ]}
          >
            <ItemImage media={item.cutout} size="large" cutout transparent />
          </View>
        ) : null,
      )}
      <View style={[styles.abs, { left, top: AVATAR_TOP }]} pointerEvents="none">
        <AvatarLayer art={art} layer="head" width={AVATAR_WIDTH} />
      </View>
      {dressed.map(({ item, box }) => {
        const w = Math.max(sizes.minTouch, box.width * SCALE);
        const h = Math.max(sizes.minTouch, box.height * SCALE);
        return (
          <Pressable
            key={`hit-${item.itemId}`}
            testID={`scene-item-${item.itemId}`}
            accessibilityRole="button"
            accessibilityLabel={labelOf(item)}
            onPress={() => onOpenItem(item)}
            style={[styles.abs, { left: X(box.x), top: Y(box.y), width: w, height: h }]}
          />
        );
      })}
      {cards.map((item) => {
        const [x, y] = cardPlace[item.slot as CardSlot];
        return (
          <View key={`card-${item.itemId}`}>
            <Pressable
              testID={`scene-item-${item.itemId}`}
              accessibilityRole="button"
              accessibilityLabel={labelOf(item)}
              onPress={() => onOpenItem(item)}
              style={[styles.abs, ...cardStyle, { left: x, top: y }]}
            >
              {item.photo ? <ItemImage media={item.photo} size="small" /> : null}
            </Pressable>
            <Text
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              numberOfLines={1}
              style={[
                styles.abs,
                styles.label,
                { left: x - EDGE, top: y + 49, color: colors.textMuted },
              ]}
            >
              {ITEM_CATEGORY_LABELS_TR[item.slot]}
            </Text>
          </View>
        );
      })}
      {accessory ? (
        <View>
          <Pressable
            testID={`scene-item-${accessory.itemId}`}
            accessibilityRole="button"
            accessibilityLabel={labelOf(accessory)}
            onPress={() => onOpenItem(accessory)}
            style={[
              styles.abs,
              ...(cutoutOf(accessory) ? [styles.bare] : cardStyle),
              { left: EDGE, top: EDGE },
            ]}
          >
            {cutoutOf(accessory) && accessory.cutout ? (
              <ItemImage media={accessory.cutout} size="small" cutout transparent />
            ) : accessory.photo ? (
              <ItemImage media={accessory.photo} size="small" />
            ) : null}
          </Pressable>
          <Text
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            numberOfLines={1}
            style={[styles.abs, styles.label, { left: 0, top: 58, color: colors.textMuted }]}
          >
            {ITEM_CATEGORY_LABELS_TR.ACCESSORY}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  scene: { position: 'relative', borderRadius: radius.md, overflow: 'hidden' },
  abs: { position: 'absolute' },
  card: {
    width: CARD,
    height: CARD,
    borderRadius: 10,
    overflow: 'hidden',
    borderWidth: 2,
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  bare: { width: CARD, height: CARD },
  label: {
    width: LABEL_WIDTH,
    textAlign: 'center',
    ...typography.label,
    fontSize: 12,
    lineHeight: 14,
    letterSpacing: 0,
  },
});

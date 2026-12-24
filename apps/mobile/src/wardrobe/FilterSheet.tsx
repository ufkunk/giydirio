// G-02 Süzgeç alt sayfası (g3-gardirop-4): kategori (çoklu), renk, mevsim (sözleşme 8.3'te tek
// değerli), Durum: Temiz / Kirli / Etiket bekliyor; "Temizle" ve "Uygula".
import {
  ITEM_CATEGORIES,
  ITEM_CATEGORY_LABELS_TR,
  ITEM_COLORS,
  ITEM_COLOR_LABELS_TR,
  SEASONS,
  SEASON_LABELS_TR,
} from '@kombin/contract';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { BottomSheet } from '../components/BottomSheet.tsx';
import { Button } from '../components/Button.tsx';
import { Chip } from '../components/Chip.tsx';
import { useTheme } from '../theme/theme.ts';
import { spacing, typography } from '../theme/tokens.ts';
import { EMPTY_FILTER, type WardrobeFilter } from './api.ts';
import { WARDROBE_TEXTS as T } from './texts.ts';

export interface FilterSheetProps {
  visible: boolean;
  value: WardrobeFilter;
  onApply: (filter: WardrobeFilter) => void;
  onClose: () => void;
}

export function FilterSheet({ visible, value, onApply, onClose }: FilterSheetProps) {
  const { colors } = useTheme();
  const [draft, setDraft] = useState<WardrobeFilter>(value);
  useEffect(() => {
    if (visible) setDraft(value);
  }, [visible, value]);

  const section = (title: string) => (
    <Text style={[styles.section, { color: colors.textMuted }]}>
      {title.toLocaleUpperCase('tr')}
    </Text>
  );

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      title={T.filter}
      testID="filter-sheet"
      headerAction={
        <Button label={T.filterClearShort} variant="text" onPress={() => setDraft(EMPTY_FILTER)} />
      }
      footer={<Button label={T.filterApply} onPress={() => onApply(draft)} testID="filter-apply" />}
    >
      {section(T.sectionCategory)}
      <View style={styles.wrap}>
        {ITEM_CATEGORIES.map((category) => {
          const selected = draft.categories.includes(category);
          return (
            <Chip
              key={category}
              label={ITEM_CATEGORY_LABELS_TR[category]}
              selected={selected}
              onPress={() =>
                setDraft((d) => ({
                  ...d,
                  categories: selected
                    ? d.categories.filter((c) => c !== category)
                    : [...d.categories, category],
                }))
              }
            />
          );
        })}
      </View>
      {section(T.sectionColor)}
      <View style={styles.wrap}>
        {ITEM_COLORS.map((color) => (
          <Chip
            key={color}
            label={ITEM_COLOR_LABELS_TR[color]}
            color={color}
            selected={draft.color === color}
            onPress={() => setDraft((d) => ({ ...d, color: d.color === color ? null : color }))}
          />
        ))}
      </View>
      {section(T.sectionSeason)}
      <View style={styles.wrap}>
        {SEASONS.map((season) => (
          <Chip
            key={season}
            label={SEASON_LABELS_TR[season]}
            selected={draft.season === season}
            onPress={() => setDraft((d) => ({ ...d, season: d.season === season ? null : season }))}
          />
        ))}
      </View>
      {section(T.sectionState)}
      <View style={styles.wrap}>
        <Chip
          label={T.clean}
          icon="temiz"
          selected={draft.dirty === false}
          onPress={() => setDraft((d) => ({ ...d, dirty: d.dirty === false ? null : false }))}
        />
        <Chip
          label={T.dirty}
          icon="kirli"
          selected={draft.dirty === true}
          onPress={() => setDraft((d) => ({ ...d, dirty: d.dirty === true ? null : true }))}
        />
        <Chip
          label={T.untaggedChip}
          icon="etiket"
          selected={draft.tagged === false}
          onPress={() => setDraft((d) => ({ ...d, tagged: d.tagged === false ? null : false }))}
        />
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  section: { ...typography.label, marginTop: spacing.lg, marginBottom: spacing.sm },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
});

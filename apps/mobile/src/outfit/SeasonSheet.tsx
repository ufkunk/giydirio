// K-05 Mevsimi seç (g4-oneri-4 alt sayfa): yalnız hata kartının 2. adımından açılır. Üç satır
// (Yaz, İlkbahar/Sonbahar, Kış; 56 px), seçili satır dolgu + onay + kalın. Satıra dokunmak seçer ve
// kapatır; "Vazgeç" ve × seçimi değiştirmeden kapatır. Sıcaklık sınırları yazılmaz.
import { SEASONS, SEASON_LABELS_TR, type Season } from '@kombin/contract';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { BottomSheet } from '../components/BottomSheet.tsx';
import { Button } from '../components/Button.tsx';
import { Icon, type IconName } from '../components/Icon.tsx';
import { IconButton } from '../components/TopBar.tsx';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import { SEASON_SHEET_TEXTS as T } from './texts.ts';

const SEASON_ICON: Record<Season, IconName> = {
  SUMMER: 'gunes',
  SPRING_AUTUMN: 'bulut',
  WINTER: 'yagmur',
};

export function SeasonSheet({
  visible,
  value,
  onSelect,
  onClose,
}: {
  visible: boolean;
  value: Season | null;
  onSelect: (season: Season) => void;
  onClose: () => void;
}) {
  const { colors } = useTheme();
  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      title={T.title}
      testID="season-sheet"
      headerAction={<IconButton icon="kapat" label={T.close} onPress={onClose} />}
      footer={<Button label={T.cancel} variant="secondary" onPress={onClose} />}
    >
      <View accessibilityRole="radiogroup" style={styles.list}>
        {SEASONS.map((season) => {
          const selected = season === value;
          const fg = selected ? colors.primaryStrong : colors.text;
          return (
            <Pressable
              key={season}
              testID={`season-${season}`}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected }}
              accessibilityLabel={SEASON_LABELS_TR[season]}
              onPress={() => onSelect(season)}
              style={({ pressed }) => [
                styles.row,
                {
                  backgroundColor: selected
                    ? colors.primarySoft
                    : pressed
                      ? colors.surface2
                      : 'transparent',
                },
              ]}
            >
              <Icon name={SEASON_ICON[season]} color={fg} size={sizes.icon} />
              <Text style={[styles.label, { color: fg }, selected && styles.bold]}>
                {SEASON_LABELS_TR[season]}
              </Text>
              {selected ? <Icon name="onay" color={fg} size={sizes.icon} /> : null}
            </Pressable>
          );
        })}
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  list: { marginHorizontal: -spacing.lg },
  row: {
    minHeight: sizes.listRow,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.sm,
  },
  label: { ...typography.body, flex: 1 },
  bold: { fontWeight: '600' },
});

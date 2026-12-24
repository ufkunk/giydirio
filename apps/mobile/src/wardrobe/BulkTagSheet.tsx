// G-07 Toplu etiket (g3-gardirop-10): mevsim ve aktivite için "Ekle / Çıkar" (8.6 `ADD | REMOVE`);
// kategori ve renk seçilirse hepsinde değiştirir (`REPLACE`), seçilmezse dokunulmaz. Hiçbir alan
// seçilmeden "Uygula" pasif. "Çıkar"da bir parçanın tek mevsimi çıkıyorsa uyarı (K-9; engellemez).
import type {
  Activity,
  BulkUpdateRequest,
  ItemCategory,
  ItemColor,
  Season,
  WardrobeItem,
} from '@kombin/contract';
import {
  ACTIVITIES,
  ACTIVITY_LABELS_TR,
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
import { MessageBox } from '../components/MessageBox.tsx';
import { useTheme } from '../theme/theme.ts';
import { spacing, typography } from '../theme/tokens.ts';
import { TAGGING_TEXTS as T } from './texts.ts';

type Mode = 'ADD' | 'REMOVE';

export interface BulkDraft {
  seasonMode: Mode;
  seasons: Season[];
  activityMode: Mode;
  activities: Activity[];
  category: ItemCategory | null;
  colors: ItemColor[];
}

const EMPTY_DRAFT: BulkDraft = {
  seasonMode: 'ADD',
  seasons: [],
  activityMode: 'ADD',
  activities: [],
  category: null,
  colors: [],
};

export function bulkChanges(draft: BulkDraft): BulkUpdateRequest['changes'] | null {
  const changes: BulkUpdateRequest['changes'] = {};
  if (draft.seasons.length > 0) changes.seasons = { mode: draft.seasonMode, values: draft.seasons };
  if (draft.activities.length > 0) {
    changes.activities = { mode: draft.activityMode, values: draft.activities };
  }
  if (draft.category) changes.category = draft.category;
  if (draft.colors.length > 0) changes.colors = draft.colors;
  return Object.keys(changes).length > 0 ? changes : null;
}

/** "Çıkar" sonrası mevsimi kalmayacak parça sayısı (seçili parçaların etiketlerinden). */
export function lastSeasonCount(items: readonly WardrobeItem[], draft: BulkDraft): number {
  if (draft.seasonMode !== 'REMOVE' || draft.seasons.length === 0) return 0;
  return items.filter(
    (item) =>
      item.seasons.length > 0 && item.seasons.every((season) => draft.seasons.includes(season)),
  ).length;
}

function toggle<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

export interface BulkTagSheetProps {
  visible: boolean;
  items: readonly WardrobeItem[];
  busy: boolean;
  error: string | null;
  onApply: (changes: BulkUpdateRequest['changes']) => void;
  onClose: () => void;
}

export function BulkTagSheet({ visible, items, busy, error, onApply, onClose }: BulkTagSheetProps) {
  const { colors } = useTheme();
  const [draft, setDraft] = useState<BulkDraft>(EMPTY_DRAFT);
  useEffect(() => {
    if (visible) setDraft(EMPTY_DRAFT);
  }, [visible]);

  const changes = bulkChanges(draft);
  const lastSeason = lastSeasonCount(items, draft);
  const count = items.length;

  const section = (title: string) => (
    <Text style={[styles.section, { color: colors.textMuted }]}>
      {title.toLocaleUpperCase('tr')}
    </Text>
  );

  const modeRow = (mode: Mode, set: (mode: Mode) => void) => (
    <View style={styles.wrap}>
      <Chip label={T.add} selected={mode === 'ADD'} onPress={() => set('ADD')} compact />
      <Chip label={T.remove} selected={mode === 'REMOVE'} onPress={() => set('REMOVE')} compact />
    </View>
  );

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      title={T.bulkTitle(count)}
      testID="bulk-sheet"
      footer={
        <View style={styles.footer}>
          {lastSeason > 0 ? (
            <MessageBox kind="warn" icon="uyari" text={T.lastSeason(lastSeason)} />
          ) : null}
          {error ? <MessageBox kind="err" icon="uyari" text={error} /> : null}
          <Button
            label={T.bulkApply(count)}
            disabled={changes === null}
            busy={busy}
            busyLabel={T.saving}
            onPress={() => {
              if (changes) onApply(changes);
            }}
            testID="bulk-apply"
          />
        </View>
      }
    >
      {section(T.season.split(' · ')[0] ?? 'Mevsim')}
      {modeRow(draft.seasonMode, (seasonMode) => setDraft((d) => ({ ...d, seasonMode })))}
      <View style={[styles.wrap, styles.values]}>
        {SEASONS.map((season) => (
          <Chip
            key={season}
            label={SEASON_LABELS_TR[season]}
            selected={draft.seasons.includes(season)}
            onPress={() => setDraft((d) => ({ ...d, seasons: toggle(d.seasons, season) }))}
          />
        ))}
      </View>
      {section(T.activity.split(' · ')[0] ?? 'Aktivite')}
      {modeRow(draft.activityMode, (activityMode) => setDraft((d) => ({ ...d, activityMode })))}
      <View style={[styles.wrap, styles.values]}>
        {ACTIVITIES.map((activity) => (
          <Chip
            key={activity}
            label={ACTIVITY_LABELS_TR[activity]}
            selected={draft.activities.includes(activity)}
            onPress={() => setDraft((d) => ({ ...d, activities: toggle(d.activities, activity) }))}
          />
        ))}
      </View>
      {section(`${T.category}${T.bulkKeep}`)}
      <View style={styles.wrap}>
        {ITEM_CATEGORIES.map((category) => (
          <Chip
            key={category}
            label={ITEM_CATEGORY_LABELS_TR[category]}
            selected={draft.category === category}
            onPress={() =>
              setDraft((d) => ({ ...d, category: d.category === category ? null : category }))
            }
          />
        ))}
      </View>
      {section(`${T.color.split(' · ')[0] ?? 'Renk'}${T.bulkKeep}`)}
      <View style={styles.wrap}>
        {ITEM_COLORS.map((color) => (
          <Chip
            key={color}
            label={ITEM_COLOR_LABELS_TR[color]}
            color={color}
            selected={draft.colors.includes(color)}
            onPress={() =>
              setDraft((d) =>
                d.colors.includes(color) || d.colors.length < 2
                  ? { ...d, colors: toggle(d.colors, color) }
                  : d,
              )
            }
          />
        ))}
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  section: { ...typography.label, marginTop: spacing.lg, marginBottom: spacing.sm },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  values: { marginTop: spacing.sm },
  footer: { gap: spacing.sm },
});

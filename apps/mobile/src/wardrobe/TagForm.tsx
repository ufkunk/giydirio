// G-06 etiket formu (g3-gardirop-9; KOMBIN-GARDIROP-02). Kategori tek, renk 1-2 (öneri seçili gelir
// + "Önerilen" rozeti; ilk dokunuş öneriyi değiştirir, üçüncü renk "En çok 2 renk seçebilirsin."),
// mevsim çoklu, aktivite isteğe bağlı çoklu. Zorunlular eksikken "Kaydet" pasif ve neden yazılı.
// Seçimler "Kaydet"e kadar gönderilmez; tek PATCH (8.5). Kuyruk modunda "Atla" her zaman açık.
// Parça işlenirken renk önerisi sonradan gelirse ve kişi renk alanına dokunmadıysa seçili dolar.
import type {
  Activity,
  ItemCategory,
  ItemColor,
  Season,
  UpdateWardrobeItemRequest,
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
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '../components/Button.tsx';
import { Chip } from '../components/Chip.tsx';
import { Icon } from '../components/Icon.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { useTheme } from '../theme/theme.ts';
import { sizes, spacing, typography } from '../theme/tokens.ts';
import { ItemPhoto } from './ItemPhoto.tsx';
import { initialColors, missingTags, toggleColor } from './itemState.ts';
import { TAGGING_TEXTS as T, WARDROBE_TEXTS, missingReason } from './texts.ts';

/** Hızlı etiketlemede görüntü alanı (ekranın üst kısmı; seçimlere yer kalsın). */
const TAG_PHOTO_HEIGHT = 220;

export interface TagDraft {
  category: ItemCategory | null;
  colors: ItemColor[];
  colorTouched: boolean;
  seasons: Season[];
  activities: Activity[];
}

export function draftFromItem(item: WardrobeItem): TagDraft {
  return {
    category: item.category,
    colors: initialColors(item),
    colorTouched: item.colors.length > 0,
    seasons: [...item.seasons],
    activities: [...item.activities],
  };
}

/** Kaydedilecek alanlar (eksik zorunlu varsa `null`). */
export function draftChanges(draft: TagDraft): UpdateWardrobeItemRequest | null {
  const missing = missingTags(draft);
  if (missing.category || missing.color || missing.season || draft.category === null) return null;
  return {
    category: draft.category,
    colors: draft.colors,
    seasons: draft.seasons,
    activities: draft.activities,
  };
}

function toggle<V>(list: readonly V[], value: V): V[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

export interface TagFormProps {
  item: WardrobeItem;
  mode: 'queue' | 'single';
  busy: boolean;
  error: string | null;
  onSave: (changes: UpdateWardrobeItemRequest) => void;
  onSkip?: () => void;
}

export function TagForm({ item, mode, busy, error, onSave, onSkip }: TagFormProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [draft, setDraft] = useState<TagDraft>(() => draftFromItem(item));
  const [tooMany, setTooMany] = useState(false);

  // Öneri işlem bitince gelir: renk alanına dokunulmadıysa seçili dolar (g3-gardirop-9).
  const suggested = item.suggestedColor;
  useEffect(() => {
    if (suggested === null) return;
    setDraft((current) =>
      !current.colorTouched && current.colors.length === 0
        ? { ...current, colors: [suggested] }
        : current,
    );
  }, [suggested]);

  const changes = draftChanges(draft);
  const reason = missingReason(missingTags(draft));

  const section = (title: string) => (
    <Text style={[styles.section, { color: colors.textMuted }]}>
      {title.toLocaleUpperCase('tr')}
    </Text>
  );

  return (
    <View style={styles.fill}>
      <ScrollView contentContainerStyle={styles.content} testID="tag-form">
        <ItemPhoto item={item} height={TAG_PHOTO_HEIGHT} />

        {section(T.category)}
        <View style={styles.wrap}>
          {ITEM_CATEGORIES.map((category) => (
            <Chip
              key={category}
              label={ITEM_CATEGORY_LABELS_TR[category]}
              selected={draft.category === category}
              onPress={() =>
                setDraft((d) => ({ ...d, category: d.category === category ? null : category }))
              }
              testID={`tag-category-${category}`}
            />
          ))}
        </View>

        {section(T.color)}
        <View style={styles.wrap}>
          {ITEM_COLORS.map((color) => (
            <Chip
              key={color}
              label={ITEM_COLOR_LABELS_TR[color]}
              color={color}
              badge={suggested === color ? T.suggested : undefined}
              selected={draft.colors.includes(color)}
              onPress={() => {
                const result = toggleColor(
                  { colors: draft.colors, touched: draft.colorTouched, suggested },
                  color,
                );
                setTooMany(result.tooMany);
                setDraft((d) => ({ ...d, colors: result.colors, colorTouched: true }));
              }}
              testID={`tag-color-${color}`}
            />
          ))}
        </View>
        {tooMany ? (
          <View style={styles.help}>
            <Icon name="bilgi" color={colors.textMuted} size={sizes.iconInline} />
            <Text style={[styles.helpText, { color: colors.textMuted }]}>{T.maxColors}</Text>
          </View>
        ) : null}

        {section(T.season)}
        <View style={styles.wrap}>
          {SEASONS.map((season) => (
            <Chip
              key={season}
              label={SEASON_LABELS_TR[season]}
              selected={draft.seasons.includes(season)}
              onPress={() => setDraft((d) => ({ ...d, seasons: toggle(d.seasons, season) }))}
              testID={`tag-season-${season}`}
            />
          ))}
        </View>

        {section(T.activity)}
        <View style={styles.wrap}>
          {ACTIVITIES.map((activity) => (
            <Chip
              key={activity}
              label={ACTIVITY_LABELS_TR[activity]}
              selected={draft.activities.includes(activity)}
              onPress={() =>
                setDraft((d) => ({ ...d, activities: toggle(d.activities, activity) }))
              }
              testID={`tag-activity-${activity}`}
            />
          ))}
        </View>
        <Text style={[styles.helpText, styles.activityHelp, { color: colors.textMuted }]}>
          {T.activityHelp}
        </Text>
      </ScrollView>

      <View
        style={[
          styles.footer,
          { borderTopColor: colors.border, paddingBottom: insets.bottom + spacing.md },
        ]}
      >
        {error ? (
          <MessageBox kind="err" icon="uyari" text={error} testID="tag-error">
            <Button
              label={WARDROBE_TEXTS.retry}
              variant="text"
              onPress={() => {
                if (changes) onSave(changes);
              }}
            />
          </MessageBox>
        ) : null}
        {reason ? (
          <Text style={[styles.reason, { color: colors.textMuted }]} testID="tag-reason">
            {reason}
          </Text>
        ) : null}
        <View style={styles.buttons}>
          {mode === 'queue' && onSkip ? (
            <Button label={T.skip} variant="secondary" small onPress={onSkip} testID="tag-skip" />
          ) : null}
          <Button
            label={mode === 'queue' ? T.saveNext : T.save}
            disabled={changes === null}
            busy={busy}
            busyLabel={T.saving}
            onPress={() => {
              if (changes) onSave(changes);
            }}
            style={styles.saveButton}
            testID="tag-save"
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { padding: spacing.lg, paddingTop: spacing.sm },
  section: { ...typography.label, marginTop: spacing.lg, marginBottom: spacing.sm },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  help: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, marginTop: spacing.sm },
  helpText: { ...typography.caption },
  activityHelp: { marginTop: spacing.sm },
  footer: {
    borderTopWidth: 1,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    gap: spacing.sm,
  },
  reason: { ...typography.small, textAlign: 'center' },
  buttons: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  saveButton: { flex: 1 },
});

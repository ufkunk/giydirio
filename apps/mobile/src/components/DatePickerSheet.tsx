// Doğum tarihi seçici (g2-hesap-3 "doğum tarihi seçici (alt sayfa)"): Gün · Ay · Yıl çarkı, iki
// platformda aynı. Ay adla yazılır; seçili satır zemin + kalın yazıyla belirtilir (yalnız renge
// dayanmaz). Açılışta 1 Ocak 2000 (taslak öneri); bugünden sonrası ve 1900 öncesi seçilemez.
// "Tamam" sağda, "Vazgeç" solda; dışına dokunmak ve Android geri tuşu Vazgeç'tir. Ekran okuyucuda
// her çark ayrı ayarlanabilir öğedir ("Gün, 14").
import { useEffect, useRef, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MONTH_NAMES, T } from '../auth/texts.ts';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';

export interface CalendarDate {
  readonly year: number;
  readonly month: number; // 1-12
  readonly day: number;
}

export const MIN_BIRTH_YEAR = 1900;
export const DEFAULT_BIRTH_DATE: CalendarDate = { year: 2000, month: 1, day: 1 };

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Telefonun yerel bugünü. */
export function todayLocal(now = new Date()): CalendarDate {
  return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
}

function compare(a: CalendarDate, b: CalendarDate): number {
  return a.year - b.year || a.month - b.month || a.day - b.day;
}

/** Gün ayın gün sayısına, tarih bugüne ve 1900'e sıkıştırılır. */
export function clampDate(value: CalendarDate, today: CalendarDate = todayLocal()): CalendarDate {
  const year = Math.min(Math.max(value.year, MIN_BIRTH_YEAR), today.year);
  const month = Math.min(Math.max(value.month, 1), 12);
  const day = Math.min(Math.max(value.day, 1), daysInMonth(year, month));
  const result = { year, month, day };
  return compare(result, today) > 0 ? today : result;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** Ekranda: "14.03.2001". */
export function formatDisplayDate(value: CalendarDate): string {
  return `${pad(value.day)}.${pad(value.month)}.${value.year}`;
}

/** API'de (sözleşme 1.5 `birthDate`): "2001-03-14". */
export function formatApiDate(value: CalendarDate): string {
  return `${value.year}-${pad(value.month)}-${pad(value.day)}`;
}

const ROW = sizes.wheelRow;
const VISIBLE = sizes.wheelVisibleRows;
const SIDE_ROWS = Math.floor(VISIBLE / 2);

interface WheelProps {
  label: string;
  items: readonly string[];
  index: number;
  onChange: (index: number) => void;
  flex: number;
}

function Wheel({ label, items, index, onChange, flex }: WheelProps) {
  const { colors } = useTheme();
  const scroll = useRef<ScrollViewInstance>(null);

  useEffect(() => {
    scroll.current?.scrollTo({ y: index * ROW, animated: false });
  }, [index]);

  const settle = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const next = Math.min(
      items.length - 1,
      Math.max(0, Math.round(event.nativeEvent.contentOffset.y / ROW)),
    );
    if (next !== index) onChange(next);
  };

  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ text: items[index] ?? '' }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === 'increment' && index < items.length - 1) {
          onChange(index + 1);
        } else if (event.nativeEvent.actionName === 'decrement' && index > 0) {
          onChange(index - 1);
        }
      }}
      style={[styles.wheel, { flex }]}
    >
      <ScrollView
        ref={scroll}
        showsVerticalScrollIndicator={false}
        snapToInterval={ROW}
        decelerationRate="fast"
        contentContainerStyle={{ paddingVertical: ROW * SIDE_ROWS }}
        onMomentumScrollEnd={settle}
        onScrollEndDrag={settle}
        contentOffset={{ x: 0, y: index * ROW }}
      >
        {items.map((item, itemIndex) => {
          const distance = Math.abs(itemIndex - index);
          return (
            <Pressable key={item} style={styles.row} onPress={() => onChange(itemIndex)}>
              <Text
                style={[
                  distance === 0
                    ? [styles.selected, { color: colors.text }]
                    : distance === 1
                      ? [styles.near, { color: colors.textMuted }]
                      : [styles.far, { color: colors.textFaint }],
                ]}
              >
                {item}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

export interface DatePickerSheetProps {
  visible: boolean;
  value: CalendarDate | null;
  onCancel: () => void;
  onDone: (value: CalendarDate) => void;
}

export function DatePickerSheet({ visible, value, onCancel, onDone }: DatePickerSheetProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const today = todayLocal();
  const [draft, setDraft] = useState<CalendarDate>(() => clampDate(value ?? DEFAULT_BIRTH_DATE));

  useEffect(() => {
    if (visible) setDraft(clampDate(value ?? DEFAULT_BIRTH_DATE));
  }, [visible, value]);

  const years = Array.from({ length: today.year - MIN_BIRTH_YEAR + 1 }, (_, i) =>
    String(MIN_BIRTH_YEAR + i),
  );
  const days = Array.from({ length: daysInMonth(draft.year, draft.month) }, (_, i) =>
    String(i + 1),
  );

  const update = (patch: Partial<CalendarDate>) =>
    setDraft((current) => clampDate({ ...current, ...patch }));

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onCancel}>
      <View style={styles.fill}>
        <Pressable
          accessibilityLabel={T.cancel}
          accessibilityRole="button"
          style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]}
          onPress={onCancel}
        />
        <View
          testID="date-picker"
          accessibilityViewIsModal
          style={[
            styles.sheet,
            { backgroundColor: colors.surface, paddingBottom: insets.bottom + spacing.sm },
          ]}
        >
          <View style={[styles.handle, { backgroundColor: colors.borderStrong }]} />
          <View style={styles.header}>
            <PickerTextButton label={T.cancel} onPress={onCancel} />
            <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
              {T.datePickerTitle}
            </Text>
            <PickerTextButton label={T.done} strong onPress={() => onDone(draft)} />
          </View>
          <View style={styles.wheels}>
            <View
              pointerEvents="none"
              style={[
                styles.band,
                { backgroundColor: colors.surface2, borderColor: colors.border },
              ]}
            />
            <Wheel
              label={T.day}
              items={days}
              index={draft.day - 1}
              onChange={(i) => update({ day: i + 1 })}
              flex={1}
            />
            <Wheel
              label={T.month}
              items={MONTH_NAMES}
              index={draft.month - 1}
              onChange={(i) => update({ month: i + 1 })}
              flex={1.6}
            />
            <Wheel
              label={T.year}
              items={years}
              index={draft.year - MIN_BIRTH_YEAR}
              onChange={(i) => update({ year: MIN_BIRTH_YEAR + i })}
              flex={1}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

function PickerTextButton({
  label,
  onPress,
  strong = false,
}: {
  label: string;
  onPress: () => void;
  strong?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.textButton, pressed && { backgroundColor: colors.surface2 }]}
    >
      <Text style={[styles.textButtonLabel, { color: colors.primary }, strong && styles.strong]}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingTop: spacing.sm,
  },
  handle: {
    width: sizes.sheetHandleWidth,
    height: sizes.sheetHandleHeight,
    borderRadius: radius.full,
    alignSelf: 'center',
    marginBottom: spacing.xs,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.sm,
  },
  title: { ...typography.h3, flex: 1, textAlign: 'center' },
  textButton: {
    minHeight: sizes.minTouch,
    minWidth: sizes.minTouch,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textButtonLabel: { ...typography.bodyStrong },
  strong: { fontWeight: '700' },
  wheels: {
    flexDirection: 'row',
    marginTop: spacing.md,
    marginHorizontal: spacing.lg,
    height: ROW * VISIBLE,
  },
  band: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: ROW * SIDE_ROWS,
    height: ROW,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  wheel: { height: ROW * VISIBLE },
  row: { height: ROW, alignItems: 'center', justifyContent: 'center' },
  // Maket 20 / 18 / 16; ölçekteki en yakın adlar (h2 kalın, h3, body).
  selected: { ...typography.h2, fontWeight: '700' },
  near: { ...typography.h3, fontWeight: '400' },
  far: { ...typography.body },
});

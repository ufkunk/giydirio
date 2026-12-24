// Yükleme şeridi (README 6.5, g3-gardirop-7/8): yükleme sürerken bütün sekmelerde alt sekme
// çubuğunun üstünde; dokununca G-04. Bitince yüklenemeyen varsa "Yükleme bitti · 28 / 30" + kırmızı
// rozet G-04 açılana kadar kalır. Bağlantısız seçimin kopyası bulunduysa "Kontrol et".
import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Icon } from '../components/Icon.tsx';
import { useIsOnline } from '../network/online.ts';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import { UPLOAD_TEXTS as T } from '../wardrobe/texts.ts';
import { useUploadQueue } from './queue.ts';
import { stripState } from './selectors.ts';

export function UploadStrip() {
  const { colors } = useTheme();
  const router = useRouter();
  const online = useIsOnline();
  const state = stripState(useUploadQueue());
  if (state.kind === 'hidden') return null;

  const label =
    state.kind === 'running'
      ? T.stripRunning(state.uploaded, state.total)
      : state.kind === 'done'
        ? T.stripDone(state.uploaded, state.total)
        : T.duplicatesStrip(state.count);
  const progress =
    state.kind === 'running' && state.total > 0 ? Math.min(1, state.uploaded / state.total) : 0;

  return (
    <Pressable
      testID="upload-strip"
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => router.push('/yukleme')}
      style={[styles.strip, { backgroundColor: colors.surface, borderTopColor: colors.border }]}
    >
      <View style={styles.row}>
        <Icon
          name={state.kind === 'done' ? 'uyari' : 'yukle'}
          color={state.kind === 'done' ? colors.dangerStrong : colors.primary}
          size={sizes.iconStrip}
        />
        <Text numberOfLines={1} style={[styles.label, { color: colors.text }]}>
          {label}
        </Text>
        {state.kind === 'running' && !online ? (
          <Badge
            text={T.waitingConnectionBadge}
            bg={colors.warningSoft}
            fg={colors.warningStrong}
          />
        ) : null}
        {state.kind === 'done' ? (
          <Badge
            text={T.failedCount(state.failed)}
            bg={colors.dangerSoft}
            fg={colors.dangerStrong}
          />
        ) : null}
        {state.kind === 'duplicates' ? (
          <Text style={[styles.action, { color: colors.primary }]}>{T.check}</Text>
        ) : null}
      </View>
      {state.kind === 'running' ? (
        <View style={[styles.track, { backgroundColor: colors.surface3 }]}>
          <View
            style={[styles.bar, { width: `${progress * 100}%`, backgroundColor: colors.primary }]}
          />
        </View>
      ) : null}
    </Pressable>
  );
}

function Badge({ text, bg, fg }: { text: string; bg: string; fg: string }) {
  return (
    <View style={[styles.badge, { backgroundColor: bg }]}>
      <Text style={[styles.badgeText, { color: fg }]}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  strip: {
    minHeight: sizes.minTouch,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: spacing.xs,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  label: { ...typography.small, fontWeight: '600', flex: 1 },
  action: { ...typography.small, fontWeight: '600' },
  track: { height: 4, borderRadius: radius.full, overflow: 'hidden' },
  bar: { height: 4 },
  badge: { borderRadius: radius.sm, paddingHorizontal: spacing.sm, paddingVertical: 2 },
  badgeText: { ...typography.caption, fontWeight: '600' },
});

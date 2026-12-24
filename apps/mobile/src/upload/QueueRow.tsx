// Yükleme kuyruğu satırı (README 6.12, g3-gardirop-6/7/8): küçük resim (telefondaki kopya) + dosya
// adı + durum. Yükleniyor (çubuk), Sırada, işlenme / istek sınırı bilgisi (saat simgesi; hata
// sayılmaz), Yüklenemedi (+ "Tekrar dene" simge düğmesi ve yazılı "Kaldır"; Kaldır onaysız ve
// her zaman açık), eklenmedi (yeniden deneme yok). Kopya satırı iki seçenekli (Ekleme / Yine de
// ekle; seçili: dolgu + onay simgesi).
import { Image } from 'expo-image';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Icon, type IconName } from '../components/Icon.tsx';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import { UPLOAD_TEXTS as T } from '../wardrobe/texts.ts';

const THUMB = 44;

export type RowTone = 'normal' | 'info' | 'danger' | 'muted';

export interface QueueRowProps {
  fileName: string;
  fileUri: string | null;
  status: string;
  tone?: RowTone;
  /** Durum satırının simgesi (ör. saat: işlenme sınırı). */
  statusIcon?: IconName;
  /** Yükleniyor: belirsiz ilerleme çubuğu. */
  progress?: boolean;
  /** Satırın sağındaki eylemler. */
  actions?: ReactNode;
  /** Satırın altındaki ek içerik (ör. "Bağlantı yok." kutusu, kopya kararı). */
  footer?: ReactNode;
  testID?: string;
}

export function QueueRow({
  fileName,
  fileUri,
  status,
  tone = 'normal',
  statusIcon,
  progress = false,
  actions,
  footer,
  testID,
}: QueueRowProps) {
  const { colors } = useTheme();
  const statusColor =
    tone === 'danger'
      ? colors.dangerStrong
      : tone === 'info'
        ? colors.primaryStrong
        : colors.textMuted;
  return (
    <View testID={testID} style={styles.wrap}>
      <View style={styles.row}>
        <View style={[styles.thumb, { backgroundColor: colors.surface2 }]}>
          {fileUri ? (
            <Image
              source={{ uri: fileUri }}
              cachePolicy="none"
              contentFit="cover"
              accessible={false}
              style={styles.fill}
            />
          ) : (
            <Icon name="galeri" color={colors.textMuted} size={sizes.iconSmall} />
          )}
        </View>
        <View style={styles.texts}>
          <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>
            {fileName}
          </Text>
          <View style={styles.statusRow}>
            {statusIcon ? (
              <Icon name={statusIcon} color={statusColor} size={sizes.iconInline} />
            ) : null}
            <Text style={[styles.status, { color: statusColor }]}>{status}</Text>
          </View>
          {progress ? (
            <View style={[styles.track, { backgroundColor: colors.surface3 }]}>
              <View style={[styles.bar, { backgroundColor: colors.primary }]} />
            </View>
          ) : null}
        </View>
        {actions ? <View style={styles.actions}>{actions}</View> : null}
      </View>
      {footer ? <View style={styles.footer}>{footer}</View> : null}
    </View>
  );
}

/** "Tekrar dene" simge düğmesi (44 daire). */
export function RetryIconButton({
  onPress,
  disabled,
  testID,
}: {
  onPress: () => void;
  disabled: boolean;
  testID?: string;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={T.retry}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.iconButton,
        { borderColor: colors.borderStrong, opacity: disabled ? 0.45 : 1 },
        pressed && { backgroundColor: colors.surface2 },
      ]}
    >
      <Icon name="yenile" color={colors.text} size={sizes.iconSmall} />
    </Pressable>
  );
}

/** Kopya kararı: iki seçenekli düğme (varsayılan "Ekleme"). */
export function DuplicateChoice({
  value,
  onChange,
  testID,
}: {
  value: 'skip' | 'add';
  onChange: (value: 'skip' | 'add') => void;
  testID?: string;
}) {
  const { colors } = useTheme();
  const option = (key: 'skip' | 'add', label: string) => {
    const selected = value === key;
    return (
      <Pressable
        testID={testID ? `${testID}-${key}` : undefined}
        accessibilityRole="radio"
        accessibilityState={{ checked: selected }}
        accessibilityLabel={label}
        onPress={() => onChange(key)}
        style={[
          styles.option,
          {
            backgroundColor: selected ? colors.primarySoft : colors.surface,
            borderColor: selected ? colors.primary : colors.borderStrong,
          },
        ]}
      >
        {selected ? (
          <Icon name="onay" color={colors.primaryStrong} size={sizes.iconInline} />
        ) : null}
        <Text
          style={[
            styles.optionText,
            { color: selected ? colors.primaryStrong : colors.text },
            selected && styles.optionSelected,
          ]}
        >
          {label}
        </Text>
      </Pressable>
    );
  };
  return (
    <View accessibilityRole="radiogroup" style={styles.choice}>
      {option('skip', T.skipDuplicate)}
      {option('add', T.addAnyway)}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingVertical: spacing.sm, gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  thumb: {
    width: THUMB,
    height: THUMB,
    borderRadius: radius.sm,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  fill: { width: '100%', height: '100%' },
  texts: { flex: 1, gap: 2 },
  name: { ...typography.small, fontWeight: '600' },
  statusRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.xs },
  status: { ...typography.caption, flexShrink: 1 },
  track: { height: 4, borderRadius: radius.full, overflow: 'hidden', marginTop: spacing.xs },
  bar: { height: 4, width: '40%' },
  actions: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  footer: { paddingLeft: THUMB + spacing.md },
  iconButton: {
    width: sizes.iconButton,
    height: sizes.iconButton,
    borderRadius: radius.full,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  choice: { flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' },
  option: {
    minHeight: sizes.minTouch,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    borderRadius: radius.full,
    borderWidth: sizes.borderStrongWidth,
  },
  optionText: { ...typography.small },
  optionSelected: { fontWeight: '700' },
});

// S-07 "Paylaşımın kaldırıldı" tek seferlik penceresi (g2-hesap-11; KOMBIN-BILDIRIM-01 rev. 16.1,
// 16.4; MODERASYON-03). Ortada pencere, köşe 24 (README 6 madde 14), `scrim` arka plan. Başlık
// N = 1'de tekil, N > 1'de çoğul; metin N'ye göre. "Topluluk kuralları" belgeyi açar (pencere kalır).
// "Tamam", dışına dokunmak ve Android geri tuşu aynıdır: bekleyenlerin hepsi birlikte okundu olur.
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { A } from '../account/texts.ts';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import { Button } from './Button.tsx';
import { Icon } from './Icon.tsx';

/** Maket `s07Pencere`: yan boşluk 18, iç boşluk 20, "Tamam" en az 120 genişlik. */
const DIALOG_SIDE_MARGIN = 18;
const OK_MIN_WIDTH = 120;

export interface RemovedSharesDialogProps {
  count: number;
  onDismiss: () => void;
  onOpenGuidelines: () => void;
}

export function RemovedSharesDialog({
  count,
  onDismiss,
  onOpenGuidelines,
}: RemovedSharesDialogProps) {
  const { colors } = useTheme();
  const visible = count > 0;
  return (
    <Modal transparent visible={visible} animationType="fade" onRequestClose={onDismiss}>
      <View style={styles.root}>
        <Pressable
          testID="removed-shares-scrim"
          accessible={false}
          onPress={onDismiss}
          style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]}
        />
        <View
          testID="removed-shares-dialog"
          accessibilityViewIsModal
          style={[styles.dialog, { backgroundColor: colors.surface }]}
        >
          <View style={styles.titleRow}>
            <Icon name="gozyok" color={colors.warning} size={sizes.icon} />
            <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
              {A.removedTitle(count)}
            </Text>
          </View>
          <Text style={[styles.body, { color: colors.textMuted }]}>{A.removedBody(count)}</Text>
          <View style={styles.linkRow}>
            <Button label={A.guidelines} icon="belge" variant="text" onPress={onOpenGuidelines} />
          </View>
          <View style={styles.actions}>
            <Button label={A.ok} small onPress={onDismiss} style={styles.ok} testID="removed-ok" />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'center', paddingHorizontal: DIALOG_SIDE_MARGIN },
  dialog: { borderRadius: radius.xl, padding: spacing.xl },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { ...typography.h2, flex: 1 },
  body: { ...typography.body, marginTop: spacing.sm, marginBottom: spacing.xs },
  linkRow: { flexDirection: 'row', marginLeft: -spacing.sm },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', marginTop: spacing.md },
  ok: { minWidth: OK_MIN_WIDTH },
});

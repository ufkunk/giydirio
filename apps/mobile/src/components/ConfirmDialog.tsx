// Onay penceresi (README 6.14): ortada, köşe 24, `h2` başlık + açıklama + iki düğme yan yana;
// onaylayan düğme sağda, Vazgeç solda; tehlikeli eylemde uyarı simgesi + `danger` düğme. Dışına
// dokunmak ve Android geri tuşu Vazgeç'tir.
import type { ReactNode } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import { Button } from './Button.tsx';
import { Icon } from './Icon.tsx';
import { MessageBox } from './MessageBox.tsx';

export interface ConfirmDialogProps {
  visible: boolean;
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** Bağlantı yoksa pencere kapanmaz: düğmelerin üstünde "Bağlantı yok." + "Tekrar dene". */
  error?: string | null;
  /**
   * Hata türü: `offline` (varsayılan) bağlantı simgesi + "Tekrar dene"; `final` uyarı simgesi,
   * "Tekrar dene" yok (ör. M-02 `404` "Bu hesap artık görüntülenemiyor.").
   */
  errorKind?: 'offline' | 'final';
  /** Onay düğmesi pasif (ör. `404` sonrası ya da `429` `Retry-After` dolana kadar). */
  confirmDisabled?: boolean;
  retryLabel?: string;
  /** Açıklama ile düğmeler arasında ek öğe (ör. Y-07 bağlantı yok bilgi satırı). */
  notice?: ReactNode;
  /** `busy` iken onay düğmesinin yazısı (ör. "Çıkılıyor"). */
  busyLabel?: string;
  testID?: string;
}

export function ConfirmDialog({
  visible,
  title,
  body,
  confirmLabel,
  cancelLabel,
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
  error = null,
  errorKind = 'offline',
  confirmDisabled = false,
  retryLabel = 'Tekrar dene',
  notice,
  busyLabel,
  testID,
}: ConfirmDialogProps) {
  const { colors } = useTheme();
  return (
    <Modal transparent visible={visible} animationType="fade" onRequestClose={onCancel}>
      <View style={styles.root}>
        <Pressable
          accessible={false}
          onPress={onCancel}
          style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]}
        />
        <View
          testID={testID}
          accessibilityViewIsModal
          style={[styles.dialog, { backgroundColor: colors.surface }]}
        >
          <View style={styles.titleRow}>
            {danger ? <Icon name="uyari" color={colors.danger} size={sizes.icon} /> : null}
            <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
              {title}
            </Text>
          </View>
          <Text style={[styles.body, { color: colors.textMuted }]}>{body}</Text>
          {notice ? <View style={styles.error}>{notice}</View> : null}
          {error ? (
            <View style={styles.error}>
              <MessageBox
                kind="err"
                icon={errorKind === 'offline' ? 'baglantiyok' : 'uyari'}
                text={error}
                testID={testID ? `${testID}-error` : undefined}
              >
                {errorKind === 'offline' ? (
                  <Button
                    label={retryLabel}
                    variant="text"
                    disabled={confirmDisabled}
                    onPress={onConfirm}
                    testID={testID ? `${testID}-retry` : undefined}
                  />
                ) : null}
              </MessageBox>
            </View>
          ) : null}
          <View style={styles.actions}>
            <Button
              label={cancelLabel}
              variant="secondary"
              small
              onPress={onCancel}
              testID={testID ? `${testID}-cancel` : undefined}
            />
            <Button
              label={confirmLabel}
              variant={danger ? 'danger' : 'primary'}
              small
              busy={busy}
              busyLabel={busyLabel}
              disabled={confirmDisabled}
              onPress={onConfirm}
              testID={testID ? `${testID}-confirm` : undefined}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'center', paddingHorizontal: spacing.xl },
  dialog: { borderRadius: radius.xl, padding: spacing.xl },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { ...typography.h2, flex: 1 },
  body: { ...typography.body, marginTop: spacing.sm },
  error: { marginTop: spacing.lg },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.xl,
  },
});

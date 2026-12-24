// P-10 "Bunu giydim" başarı alt sayfası (g4-oneri-7; KOMBIN-PAYLASIM-01, GARDIROP-03). Yalnız 12.1
// `201`'den (yeni kayıt) hemen sonra açılır. 64'lük `success-soft` dairede onay + "Giydiklerime
// kaydedildi." (`h2`, durum duyurusu); birincil "Paylaş" (→ P-11, M5), ikincil "Parçaları kirli yap"
// [Z], metin düğmesi "Şimdi değil" ve altında "Paylaşım yalnız şimdi yapılabilir.". Dışına dokunmak
// ve Android geri tuşu "Şimdi değil"dir.
// - "Paylaş" ve ipucu yalnız paylaşım köprüsü bağlıyken görünür (M5; share/bridge.ts). M4b'de yoktur.
// - "Parçaları kirli yap": 8.6 `bulk-update { isDirty: true }`; başarıda düğme kalkar, "N parça kirli
//   yapıldı." kısa bildirimi (4 sn, sayıya aksesuar dahil). Bağlantı yoksa düğmenin üstünde "Bağlantı
//   yok." + "Tekrar dene"; başka hata API metniyle, düğme durur. `404`'te eksik parçalar çıkarılıp
//   kalanlarla yeniden denenir (oneriler.tsx); hiç parça kalmadıysa API metni kalır, düğme kalkar.
import { StyleSheet, Text, View } from 'react-native';
import { BottomSheet } from '../components/BottomSheet.tsx';
import { Button } from '../components/Button.tsx';
import { Icon } from '../components/Icon.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { Toast } from '../components/Toast.tsx';
import { useTheme } from '../theme/theme.ts';
import { spacing, typography } from '../theme/tokens.ts';
import { WEAR_TEXTS as T } from './texts.ts';

export type DirtyState =
  | { kind: 'idle' }
  | { kind: 'busy' }
  | { kind: 'done' }
  | { kind: 'offline' }
  | { kind: 'error'; text: string }
  /** 8.6 `404`: kombindeki parçaların hiçbiri artık yok; düğme kalkar, API metni gösterilir. */
  | { kind: 'gone'; text: string };

const SUCCESS_CIRCLE = 64;

export interface WornSheetProps {
  visible: boolean;
  /** `null`: paylaşım köprüsü yok (M5 öncesi) → "Paylaş" ve ipucu gösterilmez. */
  onShare: (() => void) | null;
  dirty: DirtyState;
  onMakeDirty: () => void;
  onClose: () => void;
  toast: string | null;
  onToastHide: () => void;
}

export function WornSheet({
  visible,
  onShare,
  dirty,
  onMakeDirty,
  onClose,
  toast,
  onToastHide,
}: WornSheetProps) {
  const { colors } = useTheme();
  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      testID="worn-sheet"
      overlay={<Toast message={toast} onHide={onToastHide} />}
    >
      <View style={styles.head}>
        <View
          style={[styles.circle, { backgroundColor: colors.successSoft }]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <Icon name="onay" color={colors.successStrong} size={32} strokeWidth={1.4} />
        </View>
        <Text
          accessibilityRole="header"
          accessibilityLiveRegion="polite"
          style={[styles.title, { color: colors.text }]}
        >
          {T.saved}
        </Text>
      </View>
      <View style={styles.actions}>
        {onShare ? (
          <Button label={T.share} icon="paylas" onPress={onShare} testID="worn-share" />
        ) : null}
        {dirty.kind === 'offline' ? (
          <MessageBox kind="err" icon="baglantiyok" text={T.offline} testID="worn-dirty-offline">
            <Button
              label={T.retry}
              variant="secondary"
              small
              icon="yenile"
              onPress={onMakeDirty}
              testID="worn-dirty-retry"
            />
          </MessageBox>
        ) : null}
        {dirty.kind === 'error' || dirty.kind === 'gone' ? (
          <MessageBox kind="err" icon="uyari" text={dirty.text} testID="worn-dirty-error" />
        ) : null}
        {dirty.kind !== 'done' && dirty.kind !== 'gone' ? (
          <Button
            label={T.makeDirty}
            variant="secondary"
            icon="kirli"
            busy={dirty.kind === 'busy'}
            busyLabel={T.makingDirty}
            onPress={onMakeDirty}
            testID="worn-dirty"
          />
        ) : null}
        <Button label={T.notNow} variant="text" onPress={onClose} testID="worn-not-now" />
        {onShare ? (
          <Text style={[styles.help, { color: colors.textMuted }]}>{T.shareOnlyNow}</Text>
        ) : null}
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  head: {
    alignItems: 'center',
    gap: 10,
    paddingTop: spacing.sm,
    paddingBottom: spacing.lg,
  },
  circle: {
    width: SUCCESS_CIRCLE,
    height: SUCCESS_CIRCLE,
    borderRadius: SUCCESS_CIRCLE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { ...typography.h2, textAlign: 'center' },
  actions: { gap: spacing.sm },
  help: { ...typography.small, textAlign: 'center' },
});

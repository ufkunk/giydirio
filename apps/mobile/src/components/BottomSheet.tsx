// Alt sayfa (README 6.14): tutamak + içerik; üst köşeler 24. Dışına dokunmak ve Android geri tuşu
// kapatır. Cihazın alt güvenli alanı eklenir.
import type { ReactNode } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';

export interface BottomSheetProps {
  visible: boolean;
  onClose: () => void;
  title?: string;
  /** Başlık satırının sağı (ör. "Temizle"). */
  headerAction?: ReactNode;
  /** Kaydırılmayan alt çubuk (ör. "Uygula"). */
  footer?: ReactNode;
  children: ReactNode;
  /** Sayfanın üstüne çizilen öğe (ör. kısa bildirim; P-10 "5 parça kirli yapıldı."). */
  overlay?: ReactNode;
  testID?: string;
}

export function BottomSheet({
  visible,
  onClose,
  title,
  headerAction,
  footer,
  children,
  overlay,
  testID,
}: BottomSheetProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Modal transparent visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.root}>
        <Pressable
          accessible={false}
          onPress={onClose}
          style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]}
        />
        <View
          testID={testID}
          accessibilityViewIsModal
          style={[
            styles.sheet,
            { backgroundColor: colors.surface, paddingBottom: insets.bottom + spacing.md },
          ]}
        >
          <View style={[styles.handle, { backgroundColor: colors.borderStrong }]} />
          {title ? (
            <View style={styles.header}>
              <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
                {title}
              </Text>
              {headerAction}
            </View>
          ) : null}
          <ScrollView contentContainerStyle={styles.content}>{children}</ScrollView>
          {footer ? <View style={styles.footer}>{footer}</View> : null}
          {/* Sayfanın içinde: `accessibilityViewIsModal` dışında kalırsa ekran okuyucu duyurmaz. */}
          {overlay}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    maxHeight: '88%',
    paddingTop: spacing.sm,
  },
  handle: {
    alignSelf: 'center',
    width: sizes.sheetHandleWidth,
    height: sizes.sheetHandleHeight,
    borderRadius: radius.full,
    marginBottom: spacing.sm,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    minHeight: sizes.minTouch,
  },
  title: { ...typography.h3 },
  content: { paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
  footer: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
});

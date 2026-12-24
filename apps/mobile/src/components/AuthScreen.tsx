// Hesap ekranlarının ortak kabı: kaydırılır form, klavye açıkken odaktaki alan görünür kalır
// (g2-hesap-4 notu), alt güvenli alan boşluğu. Durum çubuğu boşluğu ve "Bağlantı yok" şeridi kök
// yerleşimdedir. Birincil düğme klavyeye yapışmaz, formun sonunda kalır.
import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme/theme.ts';
import { spacing } from '../theme/tokens.ts';

export interface AuthScreenProps {
  header?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  testID?: string;
}

export function AuthScreen({ header, children, footer, testID }: AuthScreenProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <KeyboardAvoidingView
      testID={testID}
      style={[styles.fill, { backgroundColor: colors.bg }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      {header}
      <ScrollView
        style={styles.fill}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.lg }]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
      >
        <View style={styles.form}>{children}</View>
        {footer ? (
          <>
            <View style={styles.fill} />
            {footer}
          </>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { flexGrow: 1 },
  form: { gap: spacing.lg, paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
});

// S-06 Askı ekranı (g2-hesap-10; akis.md S-06; KOMBIN-GENEL-01, MODERASYON-03, HESAP-05, YASAL-04;
// sözleşme 1.4, 5.4). Doğru şifreyle girişte `403 ACCOUNT_SUSPENDED` gelince açılır; oturum yoktur.
// Başka hiçbir ekran yok, alt sekme yok: kök yığında tek ekrandır, Android geri tuşu uygulamayı
// kapatır (S-02 ile aynı).
// - Destek satırı: `details.supportEmail` (yoksa `meta.supportEmail`); dokununca e-posta uygulaması.
//   Adres hiç yoksa satır gösterilmez (yalnız sunucu yapılandırması eksikken olur, sözleşme 4.2).
// - "Çıkış": onaysız; askı durumu ve hesap akışının bilgileri temizlenir, H-01'e dönülür. Başka
//   hesabın bekleyen kuyruğuna dokunulmaz (account/accountActions.ts).
// - "Hesabımı sil": Y-08 oturumsuz formu (5.8; e-posta/kullanıcı adı girişte yazılanla dolu, askı
//   uyarısıyla), tam ekran pencerede (account/AccountDeletionHost.tsx). Başarıda askı durumu ve
//   telefondaki bilgiler silinir, H-01 "Hesabın ve verilerin silindi…" kutusuyla açılır.
import { useEffect } from 'react';
import { BackHandler, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAccountActions } from '../account/accountActions.ts';
import { A } from '../account/texts.ts';
import { useMeta } from '../api/meta.ts';
import { Button } from '../components/Button.tsx';
import { Icon } from '../components/Icon.tsx';
import { useSuspension } from '../session/suspension.ts';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';

/** Maket: 88 px `danger-soft` daire, 44 px `engel` simgesi, çizgi 1,4. */
const BADGE_SIZE = 88;
const BADGE_ICON_SIZE = 44;
const BADGE_ICON_STROKE = 1.4;

export default function SuspendedScreen() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const suspension = useSuspension();
  const meta = useMeta();
  const actions = useAccountActions();
  const supportEmail = suspension?.supportEmail || meta.data?.supportEmail || '';

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      BackHandler.exitApp();
      return true;
    });
    return () => subscription.remove();
  }, []);

  return (
    <View testID="screen-suspended" style={[styles.screen, { backgroundColor: colors.bg }]}>
      <View style={styles.fill} />
      <View style={styles.center}>
        <View style={[styles.badge, { backgroundColor: colors.dangerSoft }]}>
          <Icon
            name="engel"
            color={colors.dangerStrong}
            size={BADGE_ICON_SIZE}
            strokeWidth={BADGE_ICON_STROKE}
          />
        </View>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
          {A.suspendedTitle}
        </Text>
        <Text style={[styles.body, { color: colors.textMuted }]}>{A.suspendedBody}</Text>
      </View>
      {supportEmail !== '' ? (
        <View
          style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
        >
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={`${A.supportLabel}: ${supportEmail}`}
            onPress={() => void Linking.openURL(`mailto:${supportEmail}`).catch(() => undefined)}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surface2 }]}
            testID="support-email"
          >
            <Icon name="eposta" color={colors.textMuted} size={sizes.icon} />
            <View style={styles.fill}>
              <Text style={[styles.small, { color: colors.textMuted }]}>{A.supportLabel}</Text>
              <Text style={[styles.strong, { color: colors.primary }]}>{supportEmail}</Text>
            </View>
            <Icon name="ileri" color={colors.textMuted} size={sizes.iconSmall} />
          </Pressable>
        </View>
      ) : null}
      <View style={styles.fill} />
      <View style={[styles.actions, { paddingBottom: insets.bottom + spacing.lg }]}>
        <Button
          label={A.suspendedSignOut}
          icon="cikis"
          variant="secondary"
          onPress={actions.leaveSuspended}
          testID="suspended-sign-out"
        />
        <Button
          label={A.deleteAccount}
          icon="sil"
          variant="secondaryDanger"
          onPress={actions.deleteAccount}
          testID="suspended-delete-account"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  fill: { flex: 1 },
  center: {
    alignItems: 'center',
    gap: spacing.lg,
    paddingHorizontal: spacing.lg,
  },
  badge: {
    width: BADGE_SIZE,
    height: BADGE_SIZE,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { ...typography.h2, textAlign: 'center' },
  body: { ...typography.body, textAlign: 'center' },
  small: { ...typography.small },
  strong: { ...typography.bodyStrong },
  card: {
    marginTop: spacing.xl,
    marginHorizontal: spacing.lg,
    borderWidth: 1,
    borderRadius: radius.lg,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: sizes.listRowTwoLine,
    paddingVertical: spacing.sm,
    paddingLeft: spacing.lg,
    paddingRight: spacing.md,
  },
  actions: { gap: spacing.sm, paddingHorizontal: spacing.lg },
});

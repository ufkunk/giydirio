// Y-01 Ayarlar (g6-ayarlar-1, -360; akis.md Y-01, 6/17; KOMBIN-HESAP-02, -04, -05, YASAL-01, -02,
// -04, -06, MODERASYON-02, -03). Profil sekmesinin (P-30) sağ üstündeki Ayarlar simgesinden açılır;
// alt sekme bu yığında gizlidir. Veriler `GET /me`'den (kalıcı önbellek).
// Bölümler maket sırasıyla:
// - Moderasyon (yalnız `me.role` MODERATOR / OWNER; en üstte): Şikayetler (+ `badges.
//   openModerationCases` rozeti) → M-03, Askıdaki hesaplar (sayısız) → M-05 (M6c).
// - Hesap: Görünen ad → Y-02, Şifre değiştir → Y-03; e-posta ve kullanıcı adı salt okunur.
// - Hava ve konum → Y-04 (değer: rıza durumu + kayıtlı şehir).
// - Avatar → G-10 "Kaydet" kipi (küçük resim + ad, seçilmemişse "Seçilmedi").
// - Gizlilik: Engellediklerim → Y-05 (M6b). Maketteki sayı değeri gösterilmez: 15.4 sayfalıdır,
//   toplam sayı veren bir alan yok (Okkotsu / Panda notu).
// - Yasal: dört metin uygulama içi tarayıcıda (Y-06; bağlantı yoksa kendi hata ekranı);
//   "Açık kaynak lisansları" → Y-09 (uygulamanın kendi ekranı, M6c).
// - Destek: adres `meta.supportEmail`; dokununca e-posta uygulaması.
// - Çıkış yap → Y-07 penceresi; Hesabımı sil → Y-08. İkisi yükleme ve hata hâlinde de görünür.
// - En altta sürüm (`X-App-Version` ile aynı).
import { isAvatarId, type Me } from '@kombin/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useRef, type ReactNode } from 'react';
import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAccountActions } from '../account/accountActions.ts';
import { NetworkError } from '../api/errors.ts';
import { useMe } from '../api/me.ts';
import { useMeta } from '../api/meta.ts';
import { AvatarBust } from '../avatar/AvatarFigure.tsx';
import { avatarArt, avatarLabel } from '../avatar/avatars.ts';
import { Button } from '../components/Button.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { Toast, useToast } from '../components/Toast.tsx';
import { TopBar } from '../components/TopBar.tsx';
import { APP_VERSION } from '../config.ts';
import { useIsOnline } from '../network/online.ts';
import { cityName } from '../outfit/citySearch.ts';
import { takeSettingsFlash } from '../settings/flash.ts';
import { LEGAL_ORDER, LEGAL_TITLES, openLegalDocument } from '../settings/legal.ts';
import { SectionHeader, SettingGroup, SettingRow } from '../settings/SettingRow.tsx';
import { SETTINGS_TEXTS as T } from '../settings/texts.ts';
import { useSinglePush } from '../settings/useSinglePush.ts';
import { useBadges } from '../social/badges.ts';
import { useTheme } from '../theme/theme.ts';
import { radius, spacing, typography } from '../theme/tokens.ts';

const AVATAR_MINI = 32;

export default function SettingsScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const push = useSinglePush();
  const insets = useSafeAreaInsets();
  const me = useMe(true);
  const actions = useAccountActions();
  const { message: toast, show: showToast, hide: hideToast } = useToast();

  useFocusEffect(
    useCallback(() => {
      const message = takeSettingsFlash();
      if (message) showToast(message);
    }, [showToast]),
  );

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/profil');
  }, [router]);

  let body: ReactNode;
  if (me.data) {
    body = <SettingsSections me={me.data} />;
  } else if (me.isError) {
    const offline = me.error instanceof NetworkError;
    body = (
      <View style={styles.pad}>
        <MessageBox
          kind="err"
          icon={offline ? 'baglantiyok' : 'uyari'}
          text={offline ? T.offline : T.error}
          testID="settings-error"
        >
          <Button
            label={T.retry}
            variant="secondary"
            small
            icon="yenile"
            onPress={() => void me.refetch()}
            testID="settings-retry"
          />
        </MessageBox>
      </View>
    );
  } else {
    body = <SettingsSkeleton />;
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]} testID="screen-settings">
      <TopBar title={T.title} onBack={leave} />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + spacing.huge }}>
        {body}
        <View style={styles.gap} />
        <SettingGroup>
          <SettingRow
            icon="cikis"
            title={T.signOut}
            noChevron
            onPress={actions.confirmSignOut}
            testID="settings-sign-out"
          />
          <SettingRow
            icon="sil"
            title={T.deleteAccount}
            danger
            divider
            onPress={() => push('/hesap-sil')}
            testID="settings-delete-account"
          />
        </SettingGroup>
        <Text style={[styles.version, { color: colors.textMuted }]} testID="settings-version">
          {T.version(APP_VERSION)}
        </Text>
      </ScrollView>
      <Toast message={toast} onHide={hideToast} />
    </View>
  );
}

function SettingsSections({ me }: { me: Me }) {
  const push = useSinglePush();
  const opening = useRef(false);
  const client = useQueryClient();
  const online = useIsOnline();
  const meta = useMeta();
  const badges = useBadges();
  const moderator = me.role === 'MODERATOR' || me.role === 'OWNER';
  const consentOn = me.locationConsent?.status === 'GRANTED';
  const city = cityName(me.preferences?.cityId);
  const avatarId = me.preferences?.avatarId;
  const art = avatarArt(avatarId);
  const avatarName = art && isAvatarId(avatarId) ? avatarLabel(avatarId) : T.avatarNone;
  const supportEmail = meta.data?.supportEmail ?? '';

  // Çift dokunuşta tarayıcı iki kez açılmasın.
  const openLegal = (doc: (typeof LEGAL_ORDER)[number]) => {
    if (opening.current) return;
    opening.current = true;
    void openLegalDocument(client, doc, online)
      .then((opened) => {
        if (!opened) push({ pathname: '/yasal-metin', params: { belge: doc } });
      })
      .finally(() => {
        opening.current = false;
      });
  };

  return (
    <View>
      {moderator ? (
        <>
          <SectionHeader title={T.sectionModeration} />
          <SettingGroup testID="settings-moderation">
            <SettingRow
              icon="kalkan"
              title={T.reports}
              badge={badges.openModerationCases ?? 0}
              onPress={() => push('/sikayetler')}
              testID="settings-reports"
            />
            <SettingRow
              icon="engel"
              title={T.suspendedAccounts}
              divider
              onPress={() => push('/askidakiler')}
              testID="settings-suspended"
            />
          </SettingGroup>
        </>
      ) : null}

      <SectionHeader title={T.sectionAccount} />
      <SettingGroup>
        <SettingRow
          icon="profil"
          title={T.displayName}
          value={me.displayName}
          onPress={() => push('/gorunen-ad')}
          testID="settings-display-name"
        />
        <SettingRow
          icon="kilit"
          title={T.changePassword}
          divider
          onPress={() => push('/sifre-degistir')}
          testID="settings-password"
        />
        <SettingRow
          icon="eposta"
          caption={T.emailLabel}
          title={me.email}
          value={T.readOnly}
          readOnly
          divider
          testID="settings-email"
        />
        <SettingRow
          icon="ara"
          caption={T.usernameLabel}
          title={`@${me.username}`}
          value={T.readOnly}
          readOnly
          divider
          testID="settings-username"
        />
      </SettingGroup>

      <SectionHeader title={T.sectionWeather} />
      <SettingGroup>
        <SettingRow
          icon="konum"
          title={T.locationAndCity}
          value={T.locationValue(consentOn, city)}
          onPress={() => push('/hava-konum')}
          testID="settings-weather"
        />
      </SettingGroup>

      <SectionHeader title={T.sectionAvatar} />
      <SettingGroup>
        <SettingRow
          icon="kombin"
          title={T.avatar}
          value={avatarName}
          valueLead={art ? <AvatarBust art={art} size={AVATAR_MINI} /> : undefined}
          accessibilityLabel={`${T.avatar}, ${avatarName}`}
          onPress={() => push({ pathname: '/avatar-sec', params: { mod: 'ayar' } })}
          testID="settings-avatar"
        />
      </SettingGroup>

      <SectionHeader title={T.sectionPrivacy} />
      <SettingGroup>
        <SettingRow
          icon="engel"
          title={T.blocked}
          onPress={() => push('/engellediklerim')}
          testID="settings-blocked"
        />
      </SettingGroup>

      <SectionHeader title={T.sectionLegal} />
      <SettingGroup>
        {LEGAL_ORDER.map((doc, index) => (
          <SettingRow
            key={doc}
            icon="belge"
            title={LEGAL_TITLES[doc]}
            divider={index > 0}
            accessibilityRole="link"
            onPress={() => openLegal(doc)}
            testID={`settings-legal-${doc}`}
          />
        ))}
        <SettingRow
          icon="belge"
          title={T.licenses}
          divider
          onPress={() => push('/lisanslar')}
          testID="settings-licenses"
        />
      </SettingGroup>

      {supportEmail !== '' ? (
        <>
          <SectionHeader title={T.sectionSupport} />
          <SettingGroup>
            <SettingRow
              icon="eposta"
              caption={T.supportLabel}
              title={supportEmail}
              titleColor="primary"
              accessibilityRole="link"
              accessibilityLabel={`${T.supportLabel}: ${supportEmail}`}
              onPress={() => void Linking.openURL(`mailto:${supportEmail}`).catch(() => undefined)}
              testID="settings-support"
            />
          </SettingGroup>
        </>
      ) : null}
    </View>
  );
}

/** Önbellek yokken (ilk açılış nadiren): 4 iskelet satır; Moderasyon bölümü rol bilinmeden çizilmez. */
function SettingsSkeleton() {
  const { colors } = useTheme();
  return (
    <View testID="settings-loading" accessibilityLabel={T.loading} style={styles.skeletonWrap}>
      <SettingGroup>
        {[0, 1, 2, 3].map((n) => (
          <View
            key={n}
            style={[styles.skRow, n > 0 && { borderTopWidth: 1, borderTopColor: colors.border }]}
          >
            <View style={[styles.skIcon, { backgroundColor: colors.surface3 }]} />
            <View style={[styles.skLine, { backgroundColor: colors.surface3 }]} />
          </View>
        ))}
      </SettingGroup>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  pad: { paddingHorizontal: spacing.lg, paddingTop: spacing.lg },
  gap: { height: spacing.xxl },
  version: {
    ...typography.caption,
    textAlign: 'center',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
  },
  skeletonWrap: { paddingTop: spacing.lg },
  skRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 56,
    paddingHorizontal: spacing.lg,
  },
  skIcon: { width: 24, height: 24, borderRadius: 6 },
  skLine: { flex: 1, maxWidth: 180, height: 16, borderRadius: radius.sm },
});

// Uygulamanın bütün rotalarıyla uçtan uca çizim (expo-router test yardımcısı) ve ortak sıfırlama.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { onlineManager } from '@tanstack/react-query';
import * as Network from 'expo-network';
import { renderRouter } from 'expo-router/testing-library';
import RootLayout from '../src/app/_layout';
import AccountLayout from '../src/app/(hesap)/_layout';
import LoginScreen from '../src/app/(hesap)/giris';
import RegisterScreen from '../src/app/(hesap)/kayit';
import VerifyEmailScreen from '../src/app/(hesap)/dogrulama';
import ResendCodeScreen from '../src/app/(hesap)/kod-gonder';
import ForgotPasswordScreen from '../src/app/(hesap)/sifremi-unuttum';
import NewPasswordScreen from '../src/app/(hesap)/yeni-sifre';
import LegalAcceptanceScreen from '../src/app/yasal-kabul';
import SuspendedScreen from '../src/app/askida';
import TabsLayout from '../src/app/(tabs)/_layout';
import FeedScreen from '../src/app/(tabs)/index';
import OutfitScreen from '../src/app/(tabs)/kombin';
import WardrobeScreen from '../src/app/(tabs)/gardirop';
import FriendsScreen from '../src/app/(tabs)/arkadaslar';
import ProfileScreen from '../src/app/(tabs)/profil';
import UploadScreen from '../src/app/yukleme';
import TaggingScreen from '../src/app/etiketleme';
import ItemDetailScreen from '../src/app/parca/[id]';
import AvatarPickerScreen from '../src/app/avatar-sec';
import CityPickerScreen from '../src/app/sehir-sec';
import SuggestionsScreen from '../src/app/oneriler';
import OutfitItemScreen from '../src/app/kombin-parca/[id]';
import LikedOutfitsScreen from '../src/app/begendiklerim';
import ShareComposeScreen from '../src/app/paylas';
import ShareDetailScreen from '../src/app/paylasim/[id]';
import EditCaptionScreen from '../src/app/aciklama/[id]';
import UserSearchScreen from '../src/app/arkadas-ara';
import PersonProfileScreen from '../src/app/kisi/[id]';
import NotificationsScreen from '../src/app/bildirimler';
import SettingsScreen from '../src/app/ayarlar';
import DisplayNameScreen from '../src/app/gorunen-ad';
import ChangePasswordScreen from '../src/app/sifre-degistir';
import WeatherLocationScreen from '../src/app/hava-konum';
import LocationConsentScreen from '../src/app/konum-rizasi';
import LegalTextScreen from '../src/app/yasal-metin';
import DeleteAccountScreen from '../src/app/hesap-sil';
import BlockedUsersScreen from '../src/app/engellediklerim';
import ReportScreen from '../src/app/sikayet';
import CasesScreen from '../src/app/sikayetler';
import CaseDetailScreen from '../src/app/sikayet-kaydi/[id]';
import SuspendedUsersScreen from '../src/app/askidakiler';
import LicensesScreen from '../src/app/lisanslar';
import LicenseDetailScreen from '../src/app/lisans';
import { setLicenseModelForTests, setLicenseSourceForTests } from '../src/licenses/catalog';
import { resetModeratorStateForTests } from '../src/moderation/moderatorState';
import { resetBlockDialogForTests } from '../src/moderation/BlockDialog';
import { resetModerationEvents } from '../src/moderation/events';
import { resetModerationLocksForTests } from '../src/moderation/reportLock';
import { resetAccountDeletionForTests } from '../src/account/deletion';
import { resetSignOutDialogForTests } from '../src/account/SignOutDialog';
import { resetBadgesForTests } from '../src/social/badges';
import { setSearchLock } from '../src/social/searchLock';
import { resetOutfitFlow } from '../src/outfit/flow';
import { registerShareBridge } from '../src/share/bridge';
import { clearShareDraft } from '../src/share/draft';
import { shareQueue } from '../src/share/queue';
import { intake } from '../src/upload/intake';
import { uploadQueue } from '../src/upload/queue';
import { resetUpdateGateForTests } from '../src/api/updateGate';
import { resetAuthMemoryForTests } from '../src/auth/authMemory';
import { resetLoginLocksForTests } from '../src/auth/loginLocks';
import { resetPendingVerificationForTests } from '../src/auth/pendingVerification';
import { appQueryClient, queryPersister } from '../src/query/queryClient';
import { INSTALL_MARKER_NAME, resetInstallMarkerForTests } from '../src/session/installMarker';
import { SECURE_KEYS } from '../src/session/secureStorage';
import { resetSessionForTests } from '../src/session/session';
import { runSessionTask } from '../src/session/sessionEnd';
import { resetSuspensionForTests } from '../src/session/suspension';
import { resetLaunchForTests } from '../src/navigation/launch';
import { fileSet, secureStoreMap } from './helpers';

// Bu yardımcıyı içe alan her dosya bütün uygulamayı çizer; makine doluyken (tam koşu, çok işçi)
// tek bir test 5 sn'yi aşabiliyordu (Kugisaki M6c Ş1). Süre yalnız bu dosyalar için uzar; birim
// testleri 5 sn'de kalır.
export const APP_TEST_TIMEOUT_MS = 20_000;
jest.setTimeout(APP_TEST_TIMEOUT_MS);

export const META = {
  minAppVersion: '0.0.0',
  legal: {
    TERMS_OF_USE: { version: 1, url: 'https://ornek.test/yasal/kullanici-sozlesmesi' },
    COMMUNITY_GUIDELINES: { version: 1, url: 'https://ornek.test/yasal/topluluk-kurallari' },
    PRIVACY_POLICY: { version: 1, url: 'https://ornek.test/yasal/gizlilik' },
    KVKK_NOTICE: { version: 1, url: 'https://ornek.test/yasal/kvkk' },
  },
  locationConsentTextVersion: 2,
  supportEmail: 'destek@ornek.test',
  accountDeletionUrl: 'https://ornek.test/hesap/sil',
  passwordResetUrl: 'https://ornek.test/sifre-sifirla',
  weatherAttribution: 'Hava verisi: MET Norway',
  limits: {},
  registrationOpen: true,
  uploadsOpen: true,
};

export const USER_ID = '0b9c1c3e-4f6a-4c55-9a33-1d2e3f4a5b6c';
export const TOKEN = 'q3V8xM0d1n5hY9bS-2kLr6tPzA7cW4uE0fJgH1iKoQs';
export const CHALLENGE_1 = '3b2f6c1e-8a51-4c6f-9d0e-2a7b5f4c1d90';
export const CHALLENGE_2 = '5c3e7d2f-9b62-4d70-8e1f-3b8c6a5d2e01';

export function sessionBody(id = USER_ID) {
  return {
    token: TOKEN,
    expiresAt: '2027-03-09T08:20:00.000Z',
    me: {
      id,
      username: 'Ayse_K',
      displayName: 'Ayşe K.',
      email: 'ayse@ornek.com',
      role: 'USER',
      createdAt: '2026-12-09T08:15:30.123Z',
      legal: { pendingDocuments: [], firstAcceptance: false },
      preferences: { cityId: null, lastActivity: null, avatarId: null },
      locationConsent: { status: 'NONE', textVersion: null, updatedAt: null },
      pendingAlerts: [],
      friendCount: 0,
    },
  };
}

/** `resendAvailableAt`: şimdi + `seconds`. */
export function challengeBody(challengeId = CHALLENGE_1, seconds = 60, ttl = 900) {
  return {
    challengeId,
    resendAvailableAt: new Date(Date.now() + seconds * 1000).toISOString(),
    codeTtlSeconds: ttl,
  };
}

export const ROUTES = {
  _layout: RootLayout,
  '(hesap)/_layout': AccountLayout,
  '(hesap)/giris': LoginScreen,
  '(hesap)/kayit': RegisterScreen,
  '(hesap)/dogrulama': VerifyEmailScreen,
  '(hesap)/kod-gonder': ResendCodeScreen,
  '(hesap)/sifremi-unuttum': ForgotPasswordScreen,
  '(hesap)/yeni-sifre': NewPasswordScreen,
  'yasal-kabul': LegalAcceptanceScreen,
  askida: SuspendedScreen,
  '(tabs)/_layout': TabsLayout,
  '(tabs)/index': FeedScreen,
  '(tabs)/kombin': OutfitScreen,
  '(tabs)/gardirop': WardrobeScreen,
  '(tabs)/arkadaslar': FriendsScreen,
  '(tabs)/profil': ProfileScreen,
  yukleme: UploadScreen,
  etiketleme: TaggingScreen,
  'parca/[id]': ItemDetailScreen,
  'avatar-sec': AvatarPickerScreen,
  'sehir-sec': CityPickerScreen,
  oneriler: SuggestionsScreen,
  'kombin-parca/[id]': OutfitItemScreen,
  begendiklerim: LikedOutfitsScreen,
  paylas: ShareComposeScreen,
  'paylasim/[id]': ShareDetailScreen,
  'aciklama/[id]': EditCaptionScreen,
  'arkadas-ara': UserSearchScreen,
  'kisi/[id]': PersonProfileScreen,
  bildirimler: NotificationsScreen,
  ayarlar: SettingsScreen,
  'gorunen-ad': DisplayNameScreen,
  'sifre-degistir': ChangePasswordScreen,
  'hava-konum': WeatherLocationScreen,
  'konum-rizasi': LocationConsentScreen,
  'yasal-metin': LegalTextScreen,
  'hesap-sil': DeleteAccountScreen,
  engellediklerim: BlockedUsersScreen,
  sikayet: ReportScreen,
  sikayetler: CasesScreen,
  'sikayet-kaydi/[id]': CaseDetailScreen,
  askidakiler: SuspendedUsersScreen,
  lisanslar: LicensesScreen,
  lisans: LicenseDetailScreen,
};

export function renderApp(initialUrl = '/') {
  return renderRouter(ROUTES, { initialUrl });
}

/** Güvenli depoya oturum jetonu (açılışta oturum var). */
export function seedSession(token = TOKEN, owner: string | null = USER_ID): void {
  secureStoreMap().set(SECURE_KEYS.sessionToken, token);
  if (owner) secureStoreMap().set(SECURE_KEYS.cacheOwner, owner);
}

export const INSTALL_MARKER_URI = `file:///doc/${INSTALL_MARKER_NAME}`;

export async function resetApp(): Promise<void> {
  // Önceki testin süren oturum temizliği bitsin.
  await runSessionTask(() => Promise.resolve());
  resetUpdateGateForTests();
  resetSessionForTests();
  resetSuspensionForTests();
  resetLaunchForTests();
  resetAuthMemoryForTests();
  resetLoginLocksForTests();
  resetPendingVerificationForTests();
  resetOutfitFlow();
  registerShareBridge(null);
  resetBadgesForTests();
  resetAccountDeletionForTests();
  resetSignOutDialogForTests();
  setSearchLock(null);
  resetModerationLocksForTests();
  resetBlockDialogForTests();
  resetModerationEvents();
  resetModeratorStateForTests();
  setLicenseSourceForTests(null);
  setLicenseModelForTests(undefined);
  appQueryClient.clear();
  queryPersister.setOwner(null);
  intake.cancel();
  await uploadQueue.clear();
  clearShareDraft();
  await shareQueue.clear();
  fileSet().clear();
  secureStoreMap().clear();
  await AsyncStorage.clear();
  // Uygulama daha önce açılmış sayılır; yoksa açılış güvenli depoyu boşaltır (S-301).
  resetInstallMarkerForTests();
  fileSet().add(INSTALL_MARKER_URI);
  onlineManager.setOnline(true);
  jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({
    isConnected: true,
    isInternetReachable: true,
  } as Network.NetworkState);
}

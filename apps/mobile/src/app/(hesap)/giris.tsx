// H-01 Giriş (g2-hesap-1, g2-hesap-9 S-03/S-04, g2-hesap-7 başarı kutusu, g2-hesap-360).
// - Hata: "E-posta/kullanıcı adı veya şifre hatalı." (doğrulanmamış hesapta da aynı); hangi alanın
//   yanlış olduğu söylenmez, alanlar kırmızıya dönmez; şifre boşaltılır ve odaklanır.
// - `429 LOGIN_LOCKED`: yazılan tanımlayıcıya bağlı kilit, `Retry-After` dolana kadar düğme pasif;
//   başka tanımlayıcı yazılınca düğme açılır (loginLocks.ts). `429 RATE_LIMITED`: aynı düzen.
// - S-04: oturum `401` ile düştüyse üstte "Oturumun sona erdi, yeniden giriş yap." (başarılı girişe
//   kadar durur). Alanlar boştur; önceki kullanıcının adı gösterilmez.
// - Silinme uyarısı (h1-uyari, S-304): gönderilmemiş fotoğraf veya paylaşım bekliyorsa aynı yerde
//   sarı kutu. S-04 cümlesi onun kalın ilk satırı olur, ayrı mavi kutu çıkmaz; "Şifren değişti…"
//   kutusuyla birlikteyse yazılmaz.
// - `403 ACCOUNT_SUSPENDED` (doğru şifre, askıdaki hesap): S-06 askı ekranı (askida.tsx).
// - "Kodu girmedin mi? Kodu yeniden gönder" her zaman görünür (KOMBIN-HESAP-02) → H-04; girişte
//   yazılan şifre yalnız bellekte H-03'e taşınır (hâl (c)).
import { identifierSchema, passwordSchema } from '@kombin/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View, type TextInputInstance } from 'react-native';
import { clearAccountDeletedNotice, useAccountDeletedNotice } from '../../account/deletion.ts';
import { useUnsentNotice } from '../../account/unsentNotice.ts';
import { UnsentNoticeBox } from '../../account/UnsentNoticeBox.tsx';
import { login } from '../../auth/api.ts';
import {
  forgetPassword,
  rememberPassword,
  setResetEmailDraft,
  takeLoginNotice,
} from '../../auth/authMemory.ts';
import { FormBoxView } from '../../auth/FormBoxView.tsx';
import { activeLock, lockAll, lockIdentifier } from '../../auth/loginLocks.ts';
import { takeOpenVerificationOnLaunch } from '../../auth/pendingVerification.ts';
import { finishSignIn } from '../../auth/session.ts';
import {
  genericSubmitError,
  isAbort,
  isCode,
  retryAfterOf,
  type FormBox,
} from '../../auth/submitErrors.ts';
import { T } from '../../auth/texts.ts';
import { useRemainingSeconds } from '../../auth/useRemaining.ts';
import { AuthScreen } from '../../components/AuthScreen.tsx';
import { Logo } from '../../components/Brand.tsx';
import { Button } from '../../components/Button.tsx';
import { MessageBox } from '../../components/MessageBox.tsx';
import { TextField } from '../../components/TextField.tsx';
import { useSession } from '../../session/session.ts';
import { SETTINGS_TEXTS } from '../../settings/texts.ts';
import { setSuspension } from '../../session/suspension.ts';
import { useTheme } from '../../theme/theme.ts';
import { spacing, typography } from '../../theme/tokens.ts';

const LOGO_HEIGHT = 36;

export default function LoginScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const queryClient = useQueryClient();
  const session = useSession();
  const passwordRef = useRef<TextInputInstance>(null);

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [box, setBox] = useState<FormBox | null>(null);
  const [busy, setBusy] = useState(false);
  const [passwordChanged, setPasswordChanged] = useState(false);
  const [, setLockVersion] = useState(0);

  // S-01 → H-03: açılışta bekleyen doğrulama varsa kod ekranı açılır (bir kez).
  useEffect(() => {
    if (takeOpenVerificationOnLaunch()) {
      router.push({ pathname: '/dogrulama', params: { yol: 'kayit' } });
    }
  }, [router]);

  // H-06 başarısı: "Şifren değişti…" kutusu, tanımlayıcı alanında sıfırlamadaki e-posta, şifre boş.
  // Y-08 başarısı: "Hesabın ve verilerin silindi…" kutusu; başka ekrana geçince kalkar.
  useFocusEffect(
    useCallback(() => {
      const notice = takeLoginNotice();
      if (notice) {
        setPasswordChanged(true);
        setIdentifier(notice.identifier);
        setPassword('');
        setBox(null);
      }
      return () => clearAccountDeletedNotice();
    }, []),
  );
  const accountDeleted = useAccountDeletedNotice();
  const unsent = useUnsentNotice();

  const lock = activeLock(identifier);
  const lockSeconds = useRemainingSeconds(lock?.until ?? null);
  const locked = lock !== null && lockSeconds > 0;
  const lockBox: FormBox | null = locked
    ? {
        kind: 'err',
        icon: 'saat',
        text: lock.kind === 'identifier' ? T.loginLocked : T.rateLimited,
      }
    : null;

  const submit = useCallback(async () => {
    if (busy) return;
    setBox(null);
    const id = identifier;
    const pw = password;
    if (activeLock(id) !== null) return;
    // Biçimi geçersiz bilgi sunucuya gitmez; hangi alanın yanlış olduğu yine söylenmez.
    if (!identifierSchema.safeParse(id).success || !passwordSchema.safeParse(pw).success) {
      setBox({ kind: 'err', icon: 'uyari', text: T.invalidCredentials });
      setPassword('');
      passwordRef.current?.focus();
      return;
    }
    setBusy(true);
    try {
      const result = await login({ identifier: id.trim(), password: pw });
      await finishSignIn(queryClient, result);
      return;
    } catch (error) {
      if (isAbort(error)) return;
      if (isCode(error, 'INVALID_CREDENTIALS')) {
        setBox({ kind: 'err', icon: 'uyari', text: T.invalidCredentials });
        setPassword('');
        passwordRef.current?.focus();
      } else if (isCode(error, 'LOGIN_LOCKED')) {
        lockIdentifier(id, retryAfterOf(error));
        setLockVersion((value) => value + 1);
      } else if (isCode(error, 'RATE_LIMITED')) {
        lockAll(retryAfterOf(error));
        setLockVersion((value) => value + 1);
      } else if (isCode(error, 'ACCOUNT_SUSPENDED')) {
        // S-06: jeton yok; askı durumu yalnız bellekte. Şifre alanı boşaltılır.
        const fromDetails = error.details?.supportEmail;
        setPassword('');
        setSuspension({
          supportEmail: typeof fromDetails === 'string' ? fromDetails : '',
          identifier: id.trim(),
        });
      } else {
        setBox(genericSubmitError(error).box);
      }
    } finally {
      setBusy(false);
    }
  }, [busy, identifier, password, queryClient]);

  // Silme kutusu başka ekrana geçerken kalkar (odak kaybı temizliğine ek olarak, açıkça).
  const goForgot = () => {
    setResetEmailDraft(identifier.includes('@') ? identifier.trim() : '');
    clearAccountDeletedNotice();
    router.push('/sifremi-unuttum');
  };

  const goResend = () => {
    if (password === '') forgetPassword();
    else rememberPassword(password, 'login');
    clearAccountDeletedNotice();
    router.push('/kod-gonder');
  };

  const goRegister = () => {
    clearAccountDeletedNotice();
    router.push('/kayit');
  };

  const shownBox = lockBox ?? box;

  return (
    <AuthScreen
      testID="screen-login"
      footer={
        <View>
          <View style={[styles.divider, { backgroundColor: colors.border }]} />
          <View style={styles.centerRow}>
            <Text style={[styles.body, { color: colors.textMuted }]}>{T.noAccount}</Text>
            <Button label={T.registerLink} variant="text" onPress={goRegister} />
          </View>
        </View>
      }
    >
      <View style={styles.brand}>
        <Logo height={LOGO_HEIGHT} color={colors.text} />
        <Text style={[styles.body, styles.tagline, { color: colors.textMuted }]}>{T.tagline}</Text>
      </View>
      <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
        {T.loginTitle}
      </Text>
      {unsent ? (
        <UnsentNoticeBox
          notice={unsent}
          sessionExpired={session.status === 'expired' && !passwordChanged}
        />
      ) : session.status === 'expired' ? (
        <MessageBox kind="info" icon="bilgi" text={T.sessionExpired} testID="notice-expired" />
      ) : null}
      {accountDeleted ? (
        <MessageBox
          kind="ok"
          icon="onay"
          text={SETTINGS_TEXTS.accountDeleted}
          testID="notice-account-deleted"
        />
      ) : null}
      {passwordChanged ? (
        <MessageBox
          kind="ok"
          icon="onay"
          text={T.passwordChanged}
          testID="notice-password-changed"
        />
      ) : null}
      <TextField
        label={T.identifierLabel}
        value={identifier}
        onChangeText={setIdentifier}
        placeholder={T.identifierPlaceholder}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
        textContentType="username"
        autoComplete="username"
        returnKeyType="next"
        onSubmitEditing={() => passwordRef.current?.focus()}
        editable={!busy}
      />
      <TextField
        ref={passwordRef}
        label={T.passwordLabel}
        value={password}
        onChangeText={setPassword}
        password
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="password"
        autoComplete="current-password"
        returnKeyType="go"
        onSubmitEditing={() => void submit()}
        editable={!busy}
      />
      <View style={styles.forgotRow}>
        <Button label={T.forgotPassword} variant="text" onPress={goForgot} />
      </View>
      <FormBoxView box={shownBox} onRetry={() => void submit()} />
      <Button
        label={T.loginButton}
        busy={busy}
        busyLabel={T.loginBusy}
        disabled={locked || identifier.trim() === '' || password === ''}
        onPress={() => void submit()}
      />
      <View style={[styles.centerRow, styles.resendRow]}>
        <Text style={[styles.small, { color: colors.textMuted }]}>{T.resendPrompt}</Text>
        <Button label={T.resendLink} variant="text" onPress={goResend} />
      </View>
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  brand: { paddingTop: spacing.xl },
  tagline: { marginTop: spacing.md },
  title: { ...typography.h2, marginTop: spacing.sm },
  body: { ...typography.body },
  small: { ...typography.small },
  forgotRow: { flexDirection: 'row', justifyContent: 'flex-end', marginVertical: -spacing.sm },
  centerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
  },
  resendRow: { marginTop: -spacing.xs },
  divider: { height: StyleSheet.hairlineWidth, marginHorizontal: 0 },
});

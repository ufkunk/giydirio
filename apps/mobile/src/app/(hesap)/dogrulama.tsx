// H-03 E-posta doğrulama kodu (g2-hesap-4, -5, -12, -360; akis.md H-03; sözleşme 5.2, 5.3;
// KOMBIN-HESAP-01 "Kod ekranında şifre", karar 45/47, yönetici kararı Ö-2).
//
// Şifre alanı geliş yoluna göre üç hâldedir. Şifre YALNIZ BELLEKTE durur (authMemory + bileşen
// durumu); diske, güvenli depoya, gezinme parametrelerine ve loga yazılmaz.
// (a) Kayıttan hemen sonra: H-02'deki şifre gönderilir, alan başta görünmez, 6. rakamda kendiliğinden
//     gönderilir. İlk `INVALID_CODE`'dan sonra alan bellekteki şifreyle dolu açılır, açıklama cümlesi
//     (b)'deki gibi olur, "Şifremi unuttum" görünür; alan bu ekranda bir daha gizlenmez.
// (b) Uygulama yeniden açıldı (bekleyen doğrulama) veya bellek boş: alan görünür ve boş.
// (c) Giriş ekranından gelince (H-01 → H-04 → H-03): alan görünür ve girişte yazılan şifreyle dolu.
// Alan görünürken kendiliğinden gönderim yok; "Doğrula" 6 rakam + boş olmayan şifreyle açılır;
// 8 karakterden kısa şifre istemcide yakalanır ("En az 8 karakter.", deneme harcanmaz).
// `INVALID_CODE` metni her hâlde "Kod veya şifre hatalı."; alanlar kırmızıya dönmez, tek hata kutusu
// düğmenin üstünde; rakamlar ve şifre silinmez, ilk kutuya odaklanılır; bir alan değişince kutu kalkar.
// Başarı → Gardırop sekmesi (boş gardırop, G-01).
import { passwordSchema } from '@kombin/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, StyleSheet, Text, View, type TextInputInstance } from 'react-native';
import { resendVerification, verifyEmail } from '../../auth/api.ts';
import { getRememberedPassword, setResetEmailDraft } from '../../auth/authMemory.ts';
import { FormBoxView } from '../../auth/FormBoxView.tsx';
import { getPendingVerification, savePendingVerification } from '../../auth/pendingVerification.ts';
import { finishSignIn } from '../../auth/session.ts';
import {
  genericSubmitError,
  isAbort,
  isCode,
  retryAfterOf,
  type FormBox,
} from '../../auth/submitErrors.ts';
import { T, formatCountdown } from '../../auth/texts.ts';
import { resendDeadline, useRemainingSeconds } from '../../auth/useRemaining.ts';
import { AuthScreen } from '../../components/AuthScreen.tsx';
import { Button } from '../../components/Button.tsx';
import { CodeInput, type CodeInputHandle } from '../../components/CodeInput.tsx';
import { FieldMessage, TextField } from '../../components/TextField.tsx';
import { TopBar } from '../../components/TopBar.tsx';
import { useTheme } from '../../theme/theme.ts';
import { sizes, spacing, typography } from '../../theme/tokens.ts';

type CodeState = 'ok' | 'expired' | 'locked';

export default function VerifyEmailScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{ yol?: string }>();
  const neutral = params.yol === 'yeniden';
  const codeRef = useRef<CodeInputHandle>(null);
  const passwordRef = useRef<TextInputInstance>(null);

  const [pending] = useState(() => getPendingVerification());
  const [remembered] = useState(() => getRememberedPassword());
  const [challengeId, setChallengeId] = useState(pending?.challengeId ?? '');
  const [resendUntil, setResendUntil] = useState<number | null>(() =>
    pending ? resendDeadline(pending.resendAvailableAt) : null,
  );
  const [passwordVisible, setPasswordVisible] = useState(remembered?.source !== 'register');
  const [password, setPassword] = useState(remembered?.source === 'login' ? remembered.value : '');
  const [code, setCode] = useState('');
  const [codeState, setCodeState] = useState<CodeState>('ok');
  const [box, setBox] = useState<FormBox | null>(null);
  const [passwordTooShort, setPasswordTooShort] = useState(false);
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [rateUntil, setRateUntil] = useState<number | null>(null);
  // Saat simgeli (429) kutu kendi süresi boyunca görünür: doğrulamanın IP sınırı da yeniden
  // gönderme sınırı da (M2a K1: yeniden gönderme 429'unda kutu görünmüyordu).
  const [boxUntil, setBoxUntil] = useState<number | null>(null);
  const rateSeconds = useRemainingSeconds(rateUntil);
  const resendSeconds = useRemainingSeconds(resendUntil);
  const boxSeconds = useRemainingSeconds(boxUntil);
  const rateLocked = rateSeconds > 0;

  // Bekleyen doğrulama yoksa (24 saat doldu) bu ekranın işi yok: giriş ekranına dönülür.
  useEffect(() => {
    if (!pending) router.replace('/giris');
  }, [pending, router]);

  const email = pending?.email ?? '';
  const title = neutral ? T.sentNeutral : T.sentAfterRegister;

  const send = async (digits: string, passwordShown: boolean, typedPassword: string) => {
    if (busy || codeState !== 'ok' || rateLocked || digits.length !== 6) return;
    const pw = passwordShown ? typedPassword : (remembered?.value ?? '');
    if (!passwordSchema.safeParse(pw).success) {
      if (passwordShown) {
        setPasswordTooShort(true);
        passwordRef.current?.focus();
      } else {
        // Bellekte geçerli şifre yok: alan açılır (hâl (b) gibi).
        setPasswordVisible(true);
      }
      return;
    }
    setBox(null);
    setBusy(true);
    try {
      const session = await verifyEmail({ challengeId, code: digits, password: pw });
      await finishSignIn(queryClient, session, 'gardirop');
      return;
    } catch (error) {
      if (isAbort(error)) return;
      if (isCode(error, 'INVALID_CODE')) {
        setBox({ kind: 'err', icon: 'uyari', text: T.codeOrPasswordWrong });
        if (!passwordShown) {
          // Ö-2: alan bellekteki şifreyle dolu açılır ve bir daha gizlenmez.
          setPassword(remembered?.value ?? '');
          setPasswordVisible(true);
        }
        codeRef.current?.focus();
      } else if (isCode(error, 'CODE_EXPIRED')) {
        setCodeState('expired');
      } else if (isCode(error, 'CODE_LOCKED')) {
        setCodeState('locked');
      } else if (isCode(error, 'RATE_LIMITED')) {
        const until = Date.now() + retryAfterOf(error) * 1000;
        setRateUntil(until);
        setBoxUntil(until);
        setBox({ kind: 'err', icon: 'saat', text: T.rateLimited });
      } else {
        setBox(genericSubmitError(error).box);
      }
    } finally {
      setBusy(false);
    }
  };

  const submit = () => void send(code, passwordVisible, password);

  const onCodeChange = (digits: string) => {
    setCode(digits);
    if (box && box.icon !== 'saat') setBox(null);
    // Şifre alanı yokken 6. rakamda kendiliğinden gönderilir (hâl (a)).
    if (digits.length === 6 && !passwordVisible) void send(digits, false, '');
  };

  const resend = async () => {
    if (resending || !pending) return;
    setResending(true);
    try {
      const challenge = await resendVerification({ email, previousChallengeId: challengeId });
      setChallengeId(challenge.challengeId);
      setResendUntil(resendDeadline(challenge.resendAvailableAt));
      await savePendingVerification({
        email,
        challengeId: challenge.challengeId,
        resendAvailableAt: challenge.resendAvailableAt,
      });
      setCode('');
      setCodeState('ok');
      setBox(null);
      codeRef.current?.focus();
      AccessibilityInfo.announceForAccessibility(title);
    } catch (error) {
      if (isAbort(error)) return;
      const { box: next, lockFor } = genericSubmitError(error);
      setBox(next);
      if (lockFor !== undefined) {
        const until = Date.now() + lockFor * 1000;
        setResendUntil(until);
        setBoxUntil(until);
      }
    } finally {
      setResending(false);
    }
  };

  const codeError =
    codeState === 'expired' ? T.codeExpired : codeState === 'locked' ? T.codeLocked : null;
  const canSubmit =
    code.length === 6 && (!passwordVisible || password !== '') && codeState === 'ok' && !rateLocked;
  const shownBox = box && (box.icon !== 'saat' || boxSeconds > 0) ? box : null;

  if (!pending) return null;

  return (
    <AuthScreen
      testID="screen-verify"
      header={
        <TopBar
          title={T.verifyTitle}
          onBack={() => (router.canGoBack() ? router.back() : router.replace('/giris'))}
        />
      }
    >
      <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
        {title}
      </Text>
      <Text style={[styles.body, styles.intro, { color: colors.textMuted }]}>
        <Text style={[styles.strong, { color: colors.text }]}>{email}</Text>
        {T.codeInstructionBefore}
        {passwordVisible ? T.codeInstructionPassword : ''}
        {T.codeInstructionAfter}
      </Text>
      <View style={styles.field}>
        <Text style={[styles.label, { color: colors.text }]}>{T.codeLabel}</Text>
        <CodeInput
          ref={codeRef}
          testID="code-input"
          value={code}
          onChange={onCodeChange}
          accessibilityLabel={T.codeGroupLabel}
          error={codeError !== null}
          editable={!busy}
          autoFocus
          returnKeyType={passwordVisible ? 'next' : 'done'}
          onSubmitEditing={() => (passwordVisible ? passwordRef.current?.focus() : submit())}
        />
        {codeError ? <FieldMessage text={codeError} error /> : null}
      </View>
      {passwordVisible ? (
        <>
          <TextField
            ref={passwordRef}
            label={T.passwordLabel}
            value={password}
            onChangeText={(value) => {
              setPassword(value);
              setPasswordTooShort(false);
              if (box && box.icon !== 'saat') setBox(null);
            }}
            password
            help={passwordTooShort ? T.passwordHelp : T.passwordReason}
            helpIsError={passwordTooShort}
            accessibilityHint={T.passwordReason}
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="password"
            autoComplete="current-password"
            returnKeyType="go"
            returnKeyLabel={T.verifyButton}
            onSubmitEditing={submit}
            editable={!busy}
            testID="verify-password"
          />
          <View style={styles.forgotRow}>
            <Button
              label={T.forgotPassword}
              variant="text"
              onPress={() => {
                setResetEmailDraft(email);
                router.push('/sifremi-unuttum');
              }}
            />
          </View>
        </>
      ) : null}
      <FormBoxView box={shownBox} onRetry={submit} />
      <Button
        label={T.verifyButton}
        busy={busy}
        busyLabel={T.verifyBusy}
        disabled={!canSubmit}
        onPress={submit}
      />
      <View style={styles.center}>
        {resendSeconds > 0 ? (
          <Text
            style={[styles.help, { color: colors.textMuted }]}
            accessibilityLabel={T.resendCountdown(formatCountdown(resendSeconds))}
          >
            {T.resendCountdown(formatCountdown(resendSeconds))}
          </Text>
        ) : (
          <Button
            label={T.resendLink}
            variant={codeState === 'ok' ? 'text' : 'secondary'}
            small={codeState !== 'ok'}
            icon={codeState === 'ok' ? undefined : 'yenile'}
            busy={resending}
            busyLabel={T.sending}
            onPress={() => void resend()}
          />
        )}
      </View>
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  title: { ...typography.h2 },
  body: { ...typography.body },
  intro: { marginTop: -spacing.sm },
  strong: { fontWeight: '700' },
  field: { gap: sizes.fieldGap },
  label: { ...typography.small, fontWeight: '600' },
  help: { ...typography.caption, textAlign: 'center' },
  forgotRow: { flexDirection: 'row', justifyContent: 'flex-end', marginVertical: -spacing.sm },
  center: { alignItems: 'center' },
});

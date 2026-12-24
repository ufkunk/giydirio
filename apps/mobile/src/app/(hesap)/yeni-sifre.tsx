// H-06 Kod ve yeni şifre (g2-hesap-7; sözleşme 5.6, 5.7; KOMBIN-HESAP-03).
// Kod ve yeni şifre tek ekranda, tek birincil düğme. Kısa şifre önce istemcide yakalanır (kodun
// deneme hakkı harcanmaz). Kod hataları kodun altında, sözleşmedeki metinlerle (H-03'teki "Kod veya
// şifre hatalı." kuralı burada geçmez; burada şifre denetlenmez). Başarıda bütün oturumlar kapanır →
// H-01 + "Şifren değişti. Yeni şifrenle giriş yap." (tanımlayıcı alanında bu e-posta, şifre boş).
import { passwordSchema } from '@kombin/contract';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View, type TextInputInstance } from 'react-native';
import { confirmPasswordReset, requestPasswordReset } from '../../auth/api.ts';
import { getResetChallenge, setLoginNotice, setResetChallenge } from '../../auth/authMemory.ts';
import { FormBoxView } from '../../auth/FormBoxView.tsx';
import {
  clearPendingVerification,
  getPendingVerification,
} from '../../auth/pendingVerification.ts';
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
import { MessageBox } from '../../components/MessageBox.tsx';
import { FieldMessage, TextField } from '../../components/TextField.tsx';
import { TopBar } from '../../components/TopBar.tsx';
import { useTheme } from '../../theme/theme.ts';
import { sizes, spacing, typography } from '../../theme/tokens.ts';

type CodeError = 'invalid' | 'expired' | 'locked' | null;

export default function NewPasswordScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const codeRef = useRef<CodeInputHandle>(null);
  const passwordRef = useRef<TextInputInstance>(null);

  const [initial] = useState(() => getResetChallenge());
  const [challengeId, setChallengeId] = useState(initial?.challengeId ?? '');
  const [resendUntil, setResendUntil] = useState<number | null>(() =>
    initial ? resendDeadline(initial.resendAvailableAt) : null,
  );
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<CodeError>(null);
  const [password, setPassword] = useState('');
  const [passwordInvalid, setPasswordInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [box, setBox] = useState<FormBox | null>(null);
  const [rateUntil, setRateUntil] = useState<number | null>(null);
  // Saat simgeli (429) kutu kendi süresi boyunca görünür (M2a K1; dogrulama.tsx ile aynı).
  const [boxUntil, setBoxUntil] = useState<number | null>(null);
  const rateLocked = useRemainingSeconds(rateUntil) > 0;
  const resendSeconds = useRemainingSeconds(resendUntil);
  const boxSeconds = useRemainingSeconds(boxUntil);

  useEffect(() => {
    if (!initial) router.replace('/sifremi-unuttum');
  }, [initial, router]);

  const email = initial?.email ?? '';
  const blocked = codeError === 'expired' || codeError === 'locked';

  const submit = async () => {
    if (busy || blocked || rateLocked || code.length !== 6) return;
    if (!passwordSchema.safeParse(password).success) {
      setPasswordInvalid(true);
      passwordRef.current?.focus();
      return;
    }
    setBox(null);
    setBusy(true);
    try {
      await confirmPasswordReset({ challengeId, code, newPassword: password });
      setResetChallenge(null);
      // Doğrulanmamış hesap bu yolla devralındıysa bekleyen doğrulamaya gerek kalmadı.
      if (getPendingVerification()?.email === email) await clearPendingVerification();
      setLoginNotice({ kind: 'passwordChanged', identifier: email });
      router.dismissTo('/giris');
    } catch (error) {
      if (isAbort(error)) return;
      if (isCode(error, 'INVALID_CODE')) {
        setCodeError('invalid');
        codeRef.current?.focus();
      } else if (isCode(error, 'CODE_EXPIRED')) {
        setCodeError('expired');
      } else if (isCode(error, 'CODE_LOCKED')) {
        setCodeError('locked');
      } else if (isCode(error, 'VALIDATION_ERROR')) {
        setPasswordInvalid(true);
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

  const resend = async () => {
    if (resending || !initial) return;
    setResending(true);
    try {
      const challenge = await requestPasswordReset(email);
      setChallengeId(challenge.challengeId);
      setResendUntil(resendDeadline(challenge.resendAvailableAt));
      setResetChallenge({
        email,
        challengeId: challenge.challengeId,
        resendAvailableAt: challenge.resendAvailableAt,
      });
      setCode('');
      setCodeError(null);
      setBox(null);
      codeRef.current?.focus();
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

  if (!initial) return null;

  const codeMessage =
    codeError === 'invalid'
      ? T.invalidCode
      : codeError === 'expired'
        ? T.codeExpired
        : codeError === 'locked'
          ? T.codeLocked
          : null;
  const shownBox = box && (box.icon !== 'saat' || boxSeconds > 0) ? box : null;

  return (
    <AuthScreen
      testID="screen-new-password"
      header={<TopBar title={T.newPasswordTitle} onBack={() => router.back()} />}
    >
      <MessageBox kind="info" icon="eposta" text={T.resetSent} testID="reset-sent" />
      <Text style={[styles.small, styles.meta, { color: colors.textMuted }]}>
        {`${email} · ${T.resetValidity}`}
      </Text>
      <View style={styles.field}>
        <Text style={[styles.label, { color: colors.text }]}>{T.resetCodeLabel}</Text>
        <CodeInput
          ref={codeRef}
          testID="reset-code-input"
          value={code}
          onChange={(digits) => {
            setCode(digits);
            if (codeError === 'invalid') setCodeError(null);
          }}
          accessibilityLabel={T.codeGroupLabel}
          error={codeError !== null}
          editable={!busy}
          autoFocus
          returnKeyType="next"
          onSubmitEditing={() => passwordRef.current?.focus()}
        />
        {codeMessage ? <FieldMessage text={codeMessage} error /> : null}
      </View>
      <View style={styles.center}>
        {resendSeconds > 0 ? (
          <Text style={[styles.help, { color: colors.textMuted }]}>
            {T.resendCountdown(formatCountdown(resendSeconds))}
          </Text>
        ) : (
          <Button
            label={T.resendLink}
            variant={blocked ? 'secondary' : 'text'}
            small={blocked}
            icon={blocked ? 'yenile' : undefined}
            busy={resending}
            busyLabel={T.sending}
            onPress={() => void resend()}
          />
        )}
      </View>
      <TextField
        ref={passwordRef}
        label={T.newPasswordLabel}
        value={password}
        onChangeText={(value) => {
          setPassword(value);
          setPasswordInvalid(false);
        }}
        password
        help={T.passwordHelp}
        helpIsError={passwordInvalid}
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="newPassword"
        autoComplete="new-password"
        returnKeyType="go"
        onSubmitEditing={() => void submit()}
        editable={!busy}
      />
      <FormBoxView box={shownBox} onRetry={() => void submit()} />
      <Button
        label={T.changePassword}
        busy={busy}
        busyLabel={T.sending}
        disabled={blocked || rateLocked || code.length !== 6 || password === ''}
        onPress={() => void submit()}
      />
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  small: { ...typography.small },
  meta: { marginTop: -spacing.xs },
  field: { gap: sizes.fieldGap },
  label: { ...typography.small, fontWeight: '600' },
  help: { ...typography.caption, textAlign: 'center' },
  center: { alignItems: 'center' },
});

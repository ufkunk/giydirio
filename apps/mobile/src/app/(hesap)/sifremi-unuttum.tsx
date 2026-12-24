// H-05 Şifremi unuttum (g2-hesap-6; sözleşme 5.6; KOMBIN-HESAP-03). Yalnız e-posta (kullanıcı
// adıyla sıfırlama yok). Gönderince her durumda H-06; orada "Bu adres kayıtlıysa sıfırlama kodu
// gönderdik." yazar. Giriş alanında yazılan e-posta buraya taşınır (kullanıcı adı taşınmaz).
// Sıfırlama challenge'ı yalnız bellekte tutulur.
import { emailSchema } from '@kombin/contract';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { requestPasswordReset } from '../../auth/api.ts';
import { getResetEmailDraft, setResetChallenge } from '../../auth/authMemory.ts';
import { FormBoxView } from '../../auth/FormBoxView.tsx';
import { genericSubmitError, isAbort, type FormBox } from '../../auth/submitErrors.ts';
import { T } from '../../auth/texts.ts';
import { useRemainingSeconds } from '../../auth/useRemaining.ts';
import { AuthScreen } from '../../components/AuthScreen.tsx';
import { Button } from '../../components/Button.tsx';
import { TextField } from '../../components/TextField.tsx';
import { TopBar } from '../../components/TopBar.tsx';
import { useTheme } from '../../theme/theme.ts';
import { typography } from '../../theme/tokens.ts';

export default function ForgotPasswordScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const [email, setEmail] = useState(() => getResetEmailDraft());
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [box, setBox] = useState<FormBox | null>(null);
  const [lockUntil, setLockUntil] = useState<number | null>(null);
  const locked = useRemainingSeconds(lockUntil) > 0;

  const submit = async () => {
    if (busy || locked) return;
    setBox(null);
    const parsed = emailSchema.safeParse(email);
    if (!parsed.success) {
      setInvalid(true);
      return;
    }
    setBusy(true);
    try {
      const challenge = await requestPasswordReset(parsed.data);
      setResetChallenge({
        email: parsed.data,
        challengeId: challenge.challengeId,
        resendAvailableAt: challenge.resendAvailableAt,
      });
      router.push('/yeni-sifre');
    } catch (error) {
      if (isAbort(error)) return;
      const { box: next, lockFor } = genericSubmitError(error);
      setBox(next);
      if (lockFor !== undefined) setLockUntil(Date.now() + lockFor * 1000);
    } finally {
      setBusy(false);
    }
  };

  const shownBox = box && (box.icon !== 'saat' || locked) ? box : null;

  return (
    <AuthScreen
      testID="screen-forgot"
      header={<TopBar title={T.forgotTitle} onBack={() => router.back()} />}
    >
      <Text style={[styles.body, { color: colors.textMuted }]}>{T.forgotIntro}</Text>
      <TextField
        label={T.emailLabel}
        value={email}
        onChangeText={(value) => {
          setEmail(value);
          setInvalid(false);
        }}
        placeholder={T.identifierPlaceholder}
        error={invalid ? T.emailInvalid : null}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="emailAddress"
        autoComplete="email"
        autoFocus={email === ''}
        returnKeyType="send"
        onSubmitEditing={() => void submit()}
        editable={!busy}
      />
      <FormBoxView box={shownBox} onRetry={() => void submit()} />
      <Button
        label={T.sendResetCode}
        busy={busy}
        busyLabel={T.sending}
        disabled={locked || email.trim() === ''}
        onPress={() => void submit()}
      />
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  body: { ...typography.body },
});

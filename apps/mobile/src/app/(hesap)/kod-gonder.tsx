// H-04 Kodu yeniden gönder (g2-hesap-6; sözleşme 5.3 "Giriş ekranından kullanım").
// Telefonda bekleyen doğrulama varsa e-posta ondan dolu gelir (ve `previousChallengeId` gönderilir),
// yoksa boş. Gönderince sonuç ne olursa olsun H-03 nötr cümleyle açılır. Hata yalnız bağlantı yok ve
// IP sınırı. Girişte yazılan şifre H-03'e yalnız bellekte taşınır (hâl (c); H-01'de ayarlanır).
import { emailSchema } from '@kombin/contract';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { resendVerification } from '../../auth/api.ts';
import { FormBoxView } from '../../auth/FormBoxView.tsx';
import { getPendingVerification, savePendingVerification } from '../../auth/pendingVerification.ts';
import { genericSubmitError, isAbort, type FormBox } from '../../auth/submitErrors.ts';
import { T } from '../../auth/texts.ts';
import { useRemainingSeconds } from '../../auth/useRemaining.ts';
import { AuthScreen } from '../../components/AuthScreen.tsx';
import { Button } from '../../components/Button.tsx';
import { TextField } from '../../components/TextField.tsx';
import { TopBar } from '../../components/TopBar.tsx';
import { useTheme } from '../../theme/theme.ts';
import { typography } from '../../theme/tokens.ts';

export default function ResendCodeScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const [pending] = useState(() => getPendingVerification());
  const [email, setEmail] = useState(pending?.email ?? '');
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
    const normalized = parsed.data;
    setBusy(true);
    try {
      const previousChallengeId =
        pending && pending.email === normalized ? pending.challengeId : undefined;
      const challenge = await resendVerification(
        previousChallengeId ? { email: normalized, previousChallengeId } : { email: normalized },
      );
      await savePendingVerification({
        email: normalized,
        challengeId: challenge.challengeId,
        resendAvailableAt: challenge.resendAvailableAt,
      });
      router.push({ pathname: '/dogrulama', params: { yol: 'yeniden' } });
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
      testID="screen-resend"
      header={<TopBar title={T.resendTitle} onBack={() => router.back()} />}
    >
      <Text style={[styles.body, { color: colors.textMuted }]}>{T.resendIntro}</Text>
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
        returnKeyType="send"
        onSubmitEditing={() => void submit()}
        editable={!busy}
      />
      <FormBoxView box={shownBox} onRetry={() => void submit()} />
      <Button
        label={T.sendCode}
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

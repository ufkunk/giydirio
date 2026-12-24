// Y-03 Şifre değiştir (g6-ayarlar-2; KOMBIN-HESAP-04 rev. 16; sözleşme 6.3).
// - İki alan, ikisi de göster/gizle düğmeli. Yeni şifre en az 8 karakter: kısaysa yardım metni hata
//   hâline döner ve istek gitmez.
// - `400 WRONG_PASSWORD`: "Şifren hatalı." mevcut şifre alanının altında; alan boşalır ve odaklanır,
//   yeni şifre korunur.
// - `429 RATE_LIMITED` (saatte 10 yanlış): saat simgeli kutu, "Değiştir" `Retry-After` dolana kadar
//   pasif. Bağlantı yok: kutu + "Tekrar dene".
// - Başarı (`204`): ekran kapanır, Y-01'de "Şifren değişti. Diğer cihazlardaki oturumların kapandı.";
//   bu telefon açık kalır.
// Şifreler yalnız bu ekranın durumunda; ekran kapanınca bellekten gider, hiçbir yere yazılmaz.
import { FIELD_LIMITS, codePointLength } from '@kombin/contract';
import { useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { StyleSheet, Text, type TextInputInstance } from 'react-native';
import { FormBoxView } from '../auth/FormBoxView.tsx';
import { genericSubmitError, isAbort, isCode, type FormBox } from '../auth/submitErrors.ts';
import { useRemainingSeconds } from '../auth/useRemaining.ts';
import { AuthScreen } from '../components/AuthScreen.tsx';
import { Button } from '../components/Button.tsx';
import { TextField } from '../components/TextField.tsx';
import { TopBar } from '../components/TopBar.tsx';
import { useFocusedRef } from '../outfit/useFocusedRef.ts';
import { changePassword } from '../settings/api.ts';
import { setSettingsFlash } from '../settings/flash.ts';
import { SETTINGS_TEXTS as T } from '../settings/texts.ts';
import { useTheme } from '../theme/theme.ts';
import { typography } from '../theme/tokens.ts';

const MIN = FIELD_LIMITS.password.min;
const MAX = FIELD_LIMITS.password.max;

export default function ChangePasswordScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const focused = useFocusedRef();
  const currentRef = useRef<TextInputInstance>(null);
  const nextRef = useRef<TextInputInstance>(null);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [currentError, setCurrentError] = useState<string | null>(null);
  const [nextShort, setNextShort] = useState(false);
  const [box, setBox] = useState<FormBox | null>(null);
  const [busy, setBusyState] = useState(false);
  // Çift gönderim koruması (Kugisaki M6a Ö-2): durum bir sonraki çizime kadar eski kalır, ref kalmaz.
  const busyRef = useRef(false);
  const setBusy = useCallback((value: boolean) => {
    busyRef.current = value;
    setBusyState(value);
  }, []);
  const [lockUntil, setLockUntil] = useState<number | null>(null);
  const [lockText, setLockText] = useState<string | null>(null);
  const locked = useRemainingSeconds(lockUntil) > 0;
  // 429 kutusu kilitten türer: süre dolunca kalkar (Kugisaki M6a K-2).
  const shownBox: FormBox | null =
    locked && lockText !== null ? { kind: 'err', icon: 'saat', text: lockText } : box;

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/ayarlar');
  }, [router]);

  const submit = useCallback(async () => {
    if (busyRef.current || locked || current === '' || next === '') return;
    setBox(null);
    setCurrentError(null);
    const nextLength = codePointLength(next);
    if (nextLength < MIN || nextLength > MAX) {
      setNextShort(true);
      nextRef.current?.focus();
      return;
    }
    // Mevcut şifre kuraldan kısaysa doğru olamaz: sunucuya gitmeden aynı metin.
    const currentLength = codePointLength(current);
    if (currentLength < MIN || currentLength > MAX) {
      setCurrentError(T.wrongPassword);
      setCurrent('');
      currentRef.current?.focus();
      return;
    }
    setBusy(true);
    try {
      await changePassword(current, next);
    } catch (error) {
      setBusy(false);
      if (isAbort(error)) return;
      if (isCode(error, 'WRONG_PASSWORD')) {
        setCurrentError(T.wrongPassword);
        setCurrent('');
        currentRef.current?.focus();
      } else if (isCode(error, 'VALIDATION_ERROR')) {
        setNextShort(true);
      } else {
        const result = genericSubmitError(error);
        if (result.lockFor !== undefined) {
          setLockUntil(Date.now() + result.lockFor * 1000);
          setLockText(result.box.text);
        } else {
          setBox(result.box);
        }
      }
      return;
    }
    setBusy(false);
    setCurrent('');
    setNext('');
    if (!focused.current) return;
    setSettingsFlash(T.passwordChanged);
    leave();
  }, [locked, current, next, focused, leave, setBusy]);

  return (
    <AuthScreen
      testID="screen-change-password"
      header={<TopBar title={T.changePassword} onBack={leave} />}
    >
      <FormBoxView box={shownBox} onRetry={() => void submit()} testID="password-box" />
      <TextField
        ref={currentRef}
        label={T.currentPassword}
        value={current}
        onChangeText={(text) => {
          setCurrent(text);
          setCurrentError(null);
        }}
        error={currentError}
        password
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="password"
        autoComplete="current-password"
        returnKeyType="next"
        onSubmitEditing={() => nextRef.current?.focus()}
        editable={!busy}
      />
      <TextField
        ref={nextRef}
        label={T.newPassword}
        value={next}
        onChangeText={(text) => {
          setNext(text);
          setNextShort(false);
        }}
        help={T.passwordHelp}
        helpIsError={nextShort}
        password
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="newPassword"
        autoComplete="new-password"
        returnKeyType="go"
        onSubmitEditing={() => void submit()}
        editable={!busy}
      />
      <Button
        label={T.change}
        busy={busy}
        busyLabel={T.changing}
        disabled={locked || current === '' || next === ''}
        onPress={() => void submit()}
        testID="password-submit"
      />
      <Text style={[styles.note, { color: colors.textMuted }]}>{T.passwordNote}</Text>
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  note: { ...typography.caption },
});

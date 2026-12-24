// Y-02 Görünen adı değiştir (g6-ayarlar-2; KOMBIN-HESAP-04, MODERASYON-04; sözleşme 6.2).
// - Alan mevcut adla dolu ve odakta açılır; temizle (×) düğmesi, sayaç "n / 40" (Unicode harf sayısı).
// - "Kaydet" ad değişmemişse veya boşsa pasif; boşsa alanın altında "Görünen ad boş olamaz.".
// - `422 BANNED_CONTENT`: sözleşme metni alanın altında (eşleşen kelime gösterilmez).
// - Kaydedilirken düğmede gösterge, alan salt okunur. Bağlantı yok: kutu + "Tekrar dene", yazılan ad
//   korunur. Başarı: ekran kapanır, Y-01'de "Görünen adın değişti." (me önbelleği yanıtla güncellenir;
//   profil ve kendi kartlarım yeni adı gösterir).
import { FIELD_LIMITS, codePointLength, displayNameSchema, normalizeText } from '@kombin/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useMe } from '../api/me.ts';
import { FormBoxView } from '../auth/FormBoxView.tsx';
import { genericSubmitError, isAbort, isCode, type FormBox } from '../auth/submitErrors.ts';
import { useRemainingSeconds } from '../auth/useRemaining.ts';
import { AuthScreen } from '../components/AuthScreen.tsx';
import { Button } from '../components/Button.tsx';
import { Icon } from '../components/Icon.tsx';
import { FieldMessage, TextField } from '../components/TextField.tsx';
import { TopBar } from '../components/TopBar.tsx';
import { useFocusedRef } from '../outfit/useFocusedRef.ts';
import { updateDisplayName } from '../settings/api.ts';
import { setSettingsFlash } from '../settings/flash.ts';
import { SETTINGS_TEXTS as T } from '../settings/texts.ts';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';

const MAX = FIELD_LIMITS.displayName.max;

export default function DisplayNameScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const client = useQueryClient();
  const me = useMe(true);
  const focused = useFocusedRef();
  const current = me.data?.displayName ?? '';
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? current;
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [box, setBox] = useState<FormBox | null>(null);
  const [busy, setBusyState] = useState(false);
  // Çift gönderim koruması (Kugisaki M6a Ö-2): durum bir sonraki çizime kadar eski kalır, ref kalmaz.
  const busyRef = useRef(false);
  const setBusy = useCallback((value: boolean) => {
    busyRef.current = value;
    setBusyState(value);
  }, []);
  const [lockUntil, setLockUntil] = useState<number | null>(null);
  const locked = useRemainingSeconds(lockUntil) > 0;

  const normalized = normalizeText(value);
  const empty = normalized === '';
  const unchanged = normalized === normalizeText(current);
  const length = codePointLength(value);

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/ayarlar');
  }, [router]);

  const submit = useCallback(async () => {
    if (busyRef.current || empty || unchanged || locked) return;
    setBox(null);
    setFieldError(null);
    if (!displayNameSchema.safeParse(value).success) {
      setFieldError(T.displayNameInvalid);
      return;
    }
    setBusy(true);
    try {
      await updateDisplayName(client, normalized);
    } catch (error) {
      setBusy(false);
      if (isAbort(error)) return;
      if (isCode(error, 'BANNED_CONTENT')) {
        setFieldError(error.message);
      } else if (isCode(error, 'VALIDATION_ERROR')) {
        setFieldError(T.displayNameInvalid);
      } else {
        const result = genericSubmitError(error);
        setBox(result.box);
        if (result.lockFor !== undefined) setLockUntil(Date.now() + result.lockFor * 1000);
      }
      return;
    }
    setBusy(false);
    if (!focused.current) return;
    setSettingsFlash(T.displayNameChanged);
    leave();
  }, [empty, unchanged, locked, value, normalized, client, focused, leave, setBusy]);

  const clearButton =
    value !== '' && !busy ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={T.clear}
        onPress={() => {
          setDraft('');
          setFieldError(null);
        }}
        style={styles.iconButton}
        testID="display-name-clear"
      >
        <Icon name="kapat" color={colors.text} size={sizes.iconSmall} />
      </Pressable>
    ) : null;

  // 429 kutusu kilitten türer: süre dolunca kalkar.
  const shownBox = box?.icon === 'saat' && !locked ? null : box;
  const message = fieldError ?? (empty ? T.displayNameEmpty : null);

  return (
    <AuthScreen
      testID="screen-display-name"
      header={<TopBar title={T.displayNameTitle} onBack={leave} />}
    >
      <View style={styles.field}>
        <TextField
          label={T.displayName}
          value={value}
          onChangeText={(text) => {
            setDraft(text);
            setFieldError(null);
            setBox(null);
          }}
          helpIsError={message !== null}
          autoFocus
          autoCapitalize="words"
          autoCorrect={false}
          maxLength={MAX * 2}
          returnKeyType="done"
          onSubmitEditing={() => void submit()}
          editable={!busy}
          accessory={clearButton}
          testID="display-name-input"
        />
        <View style={styles.helpRow}>
          <View style={styles.grow}>
            {message ? (
              <FieldMessage text={message} error />
            ) : (
              <FieldMessage text={T.displayNameHelp} error={false} />
            )}
          </View>
          <Text
            style={[styles.counter, { color: length > MAX ? colors.danger : colors.textMuted }]}
            testID="display-name-counter"
          >
            {T.counter(length, MAX)}
          </Text>
        </View>
      </View>
      <FormBoxView box={shownBox} onRetry={() => void submit()} testID="display-name-box" />
      <Button
        label={T.save}
        busy={busy}
        busyLabel={T.saving}
        disabled={empty || unchanged || locked}
        onPress={() => void submit()}
        testID="display-name-save"
      />
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  field: { gap: sizes.fieldGap },
  helpRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  grow: { flex: 1 },
  counter: { ...typography.caption, flexShrink: 0 },
  iconButton: {
    width: sizes.iconButton,
    height: sizes.iconButton,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

// Y-08 Hesabımı sil formu (g6-ayarlar-7, -8, -360; akis.md Y-08, 6/17; KOMBIN-HESAP-05).
// İki kip:
// - `session` (Y-01, oturumlu S-02 / S-05): şifre + onay kutusu → 6.7 `POST /me/account-deletion`.
//   `400 WRONG_PASSWORD`: "Şifren hatalı." alanın altında, alan boşalır, onay kutusu korunur.
//   `429 RATE_LIMITED`: saat simgeli kutu, düğme `Retry-After` dolana kadar pasif.
// - `identifier` (S-06 askı, oturumsuz S-02): e-posta/kullanıcı adı + şifre + onay kutusu → 5.8.
//   Hatalar girişle aynı: `401 INVALID_CREDENTIALS` kutuda (hangi alan söylenmez), `429
//   LOGIN_LOCKED` / `RATE_LIMITED` giriş ekranıyla ortak kilit (loginLocks; sözleşme 1.9 ortak sayaç).
//   Askıdaki hesapta 1 yıl e-posta engeli uyarısı.
// Ortak: geri alınamaz kutusu, SİLİNECEKLER listesi, dört istisna cümlesi; bekleyen yükleme/paylaşım
// varsa onay kutusunun üstünde uyarı: `session` kipinde Y-07 cümlesi, `identifier` kipinde karar 78
// metni (kuyruk başka hesabın olabilir). Eksikken düğme pasif + nedeni. Siliniyor: form kilitli, geri yok sayılır (`onBusyChange`). Bağlantı yok: kutu + "Tekrar dene", hiçbir şey
// silinmez. Başarı (`204`): bütün yerel veri silinir, H-01 başarı kutusuyla açılır (deletion.ts).
// Şifre yalnız bu bileşenin durumundadır; hiçbir depoya, log'a, gezinme parametresine yazılmaz.
import { identifierSchema, passwordSchema } from '@kombin/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/errors.ts';
import { Pressable, StyleSheet, Text, View, type TextInputInstance } from 'react-native';
import { FormBoxView } from '../auth/FormBoxView.tsx';
import { activeLock, lockAll, lockIdentifier } from '../auth/loginLocks.ts';
import {
  genericSubmitError,
  isAbort,
  isCode,
  retryAfterOf,
  type FormBox,
} from '../auth/submitErrors.ts';
import { useRemainingSeconds } from '../auth/useRemaining.ts';
import { AuthScreen } from '../components/AuthScreen.tsx';
import { Button } from '../components/Button.tsx';
import { Icon } from '../components/Icon.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { TextField } from '../components/TextField.tsx';
import { TopBar } from '../components/TopBar.tsx';
import { readQueueOwner } from '../session/userData.ts';
import { deleteAccountWithPassword, deleteMyAccount } from '../settings/api.ts';
import { SETTINGS_TEXTS as T } from '../settings/texts.ts';
import { useTheme } from '../theme/theme.ts';
import { sizes, spacing, typography } from '../theme/tokens.ts';
import {
  deleteAccountInSession,
  finishAccountDeletion,
  registerDeletionForm,
  type DeletionMode,
} from './deletion.ts';
import { usePendingWork } from './pendingWork.ts';

export interface AccountDeletionViewProps {
  mode: DeletionMode;
  /** Oturumlu kipte istisna cümlesindeki kullanıcı adı (`me.username`). */
  username?: string | null;
  /** Oturumsuz kipte giriş ekranında yazılan değer (yalnız bellekten). */
  initialIdentifier?: string;
  /** Askıdaki hesap (S-06): 1 yıl e-posta engeli uyarısı. */
  suspended?: boolean;
  onBack: () => void;
  /** Siliniyor hâli: çağıran geri hareketini kilitler. */
  onBusyChange?: (busy: boolean) => void;
  testID?: string;
}

export function AccountDeletionView({
  mode,
  username = null,
  initialIdentifier = '',
  suspended = false,
  onBack,
  onBusyChange,
  testID = 'screen-delete-account',
}: AccountDeletionViewProps) {
  const { colors } = useTheme();
  const client = useQueryClient();
  const pending = usePendingWork();
  const passwordRef = useRef<TextInputInstance>(null);
  const withIdentifier = mode === 'identifier';

  const [identifier, setIdentifier] = useState(initialIdentifier);
  const [password, setPassword] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [box, setBox] = useState<FormBox | null>(null);
  const [busy, setBusyState] = useState(false);
  const [lockUntil, setLockUntil] = useState<number | null>(null);
  const [, setLockVersion] = useState(0);
  const busyRef = useRef(false);
  const mounted = useRef(true);

  const setBusy = useCallback(
    (value: boolean) => {
      busyRef.current = value;
      setBusyState(value);
      onBusyChange?.(value);
    },
    [onBusyChange],
  );

  // Oturumsuz kipte kilit giriş ekranıyla ortaktır (tanımlayıcıya bağlı veya IP genel).
  const loginLock = withIdentifier ? activeLock(identifier) : null;
  const until = loginLock?.until ?? lockUntil;
  const lockSeconds = useRemainingSeconds(until);
  const locked = until !== null && lockSeconds > 0;
  const lockBox: FormBox | null = locked
    ? {
        kind: 'err',
        icon: 'saat',
        text: loginLock?.kind === 'identifier' ? T.loginLocked : T.rateLimited,
      }
    : null;

  const complete = password !== '' && confirmed && (!withIdentifier || identifier.trim() !== '');
  const sessionWarning = T.pendingWarning(pending.uploads, pending.shares);
  const warning =
    withIdentifier && sessionWarning !== null ? T.deletePendingSignedOut : sessionWarning;

  const submit = useCallback(async () => {
    if (busyRef.current || !complete || locked) return;
    setBox(null);
    setPasswordError(null);
    const id = identifier.trim();
    const pw = password;
    // Biçimi geçersiz şifre sunucuya gitmez (doğru olamaz); hata metni sunucununkiyle aynı.
    if (!passwordSchema.safeParse(pw).success) {
      if (withIdentifier) setBox({ kind: 'err', icon: 'uyari', text: T.invalidCredentials });
      else setPasswordError(T.wrongPassword);
      setPassword('');
      passwordRef.current?.focus();
      return;
    }
    if (withIdentifier && !identifierSchema.safeParse(id).success) {
      setBox({ kind: 'err', icon: 'uyari', text: T.invalidCredentials });
      setPassword('');
      return;
    }
    setBusy(true);
    let failure: unknown;
    if (withIdentifier) {
      const owner = readQueueOwner();
      try {
        await deleteAccountWithPassword(id, pw);
      } catch (error) {
        failure = error;
      }
      if (failure === undefined) {
        await finishAccountDeletion(client, null, owner);
        return;
      }
    } else {
      // Oturumlu silme: karar deletion.ts'te (401 / belirsiz sonuç; form kapansa da temizlik yapılır).
      const result = await deleteAccountInSession(client, () => deleteMyAccount(pw));
      if (result.kind === 'deleted') return;
      failure = result.error;
      // Oturum düştü (olağan 401): giriş ekranı açılır, form kapanır.
      if (failure instanceof ApiError && failure.status === 401) return;
    }
    if (!mounted.current) return;
    setBusy(false);
    const error = failure;
    if (isAbort(error)) return;
    if (isCode(error, 'WRONG_PASSWORD')) {
      setPasswordError(T.wrongPassword);
      setPassword('');
      passwordRef.current?.focus();
    } else if (isCode(error, 'INVALID_CREDENTIALS')) {
      setBox({ kind: 'err', icon: 'uyari', text: T.invalidCredentials });
      setPassword('');
      passwordRef.current?.focus();
    } else if (withIdentifier && isCode(error, 'LOGIN_LOCKED')) {
      lockIdentifier(id, retryAfterOf(error));
      setLockVersion((value) => value + 1);
    } else if (withIdentifier && isCode(error, 'RATE_LIMITED')) {
      lockAll(retryAfterOf(error));
      setLockVersion((value) => value + 1);
    } else {
      const { box: next, lockFor } = genericSubmitError(error);
      if (lockFor !== undefined) setLockUntil(Date.now() + lockFor * 1000);
      else setBox(next);
    }
  }, [complete, locked, identifier, password, withIdentifier, setBusy, client]);

  // Açık form: sonucu belirsiz denemede kuyruklar duraklı kalır; kapanınca sürer.
  useEffect(() => {
    mounted.current = true;
    const unregister = registerDeletionForm();
    return () => {
      mounted.current = false;
      unregister();
    };
  }, []);

  const shownBox = lockBox ?? box;

  return (
    <AuthScreen
      testID={testID}
      header={<TopBar title={T.deleteTitle} onBack={busy ? () => undefined : onBack} />}
    >
      <MessageBox
        kind="err"
        icon="uyari"
        boldLead={T.deleteWarningStrong}
        text={T.deleteWarningRest}
        testID="delete-irreversible"
      />
      <View>
        <Text style={[styles.label, { color: colors.textMuted }]}>{T.deleteListLabel}</Text>
        <View style={styles.list} testID="delete-list">
          {T.deleteList.map((item) => (
            <View key={item} style={styles.listItem}>
              <View style={[styles.bullet, { backgroundColor: colors.textMuted }]} />
              <Text style={[styles.listText, { color: colors.text }]}>{item}</Text>
            </View>
          ))}
        </View>
        <Text style={[styles.small, styles.kept, { color: colors.textMuted }]}>
          {T.deleteKept(withIdentifier ? null : username)}
        </Text>
      </View>
      {withIdentifier ? (
        <TextField
          label={T.identifierLabel}
          value={identifier}
          onChangeText={(value) => {
            setIdentifier(value);
            setBox(null);
          }}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="email-address"
          textContentType="username"
          autoComplete="username"
          returnKeyType="next"
          onSubmitEditing={() => passwordRef.current?.focus()}
          editable={!busy}
        />
      ) : null}
      <TextField
        ref={passwordRef}
        label={T.passwordLabel}
        value={password}
        onChangeText={(value) => {
          setPassword(value);
          setPasswordError(null);
        }}
        error={passwordError}
        password
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="password"
        autoComplete="current-password"
        editable={!busy}
      />
      {withIdentifier && suspended ? (
        <MessageBox
          kind="warn"
          icon="uyari"
          text={T.suspendedWarning}
          testID="delete-suspended-warning"
        />
      ) : null}
      {warning ? (
        <MessageBox kind="warn" icon="uyari" text={warning} testID="delete-pending-warning" />
      ) : null}
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel={T.deleteConfirm}
        accessibilityState={{ checked: confirmed, disabled: busy }}
        disabled={busy}
        onPress={() => setConfirmed((value) => !value)}
        style={styles.checkRow}
        testID="delete-confirm"
      >
        <View
          style={[
            styles.check,
            confirmed
              ? { backgroundColor: colors.primary, borderColor: colors.primary }
              : { backgroundColor: colors.surface, borderColor: colors.borderStrong },
          ]}
        >
          {confirmed ? <Icon name="onay" color={colors.onPrimary} size={sizes.iconInline} /> : null}
        </View>
        <Text style={[styles.small, styles.checkText, { color: colors.text }]}>
          {T.deleteConfirm}
        </Text>
      </Pressable>
      <FormBoxView box={shownBox} onRetry={() => void submit()} testID="delete-box" />
      <View style={styles.actions}>
        <Button
          label={T.deleteButton}
          icon="sil"
          variant="danger"
          busy={busy}
          busyLabel={T.deleteBusy}
          disabled={!complete || locked}
          onPress={() => void submit()}
          testID="delete-submit"
        />
        {!complete && !busy ? (
          <Text style={[styles.caption, styles.center, { color: colors.textMuted }]}>
            {withIdentifier ? T.deleteReasonIdentifier : T.deleteReason}
          </Text>
        ) : null}
      </View>
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  label: { ...typography.label, marginTop: spacing.xs, marginBottom: spacing.sm },
  list: { gap: 6 },
  listItem: { flexDirection: 'row', gap: 10 },
  bullet: { width: 6, height: 6, borderRadius: 3, marginTop: 8 },
  listText: { fontSize: 15, lineHeight: 21, flex: 1 },
  small: { ...typography.small },
  caption: { ...typography.caption },
  kept: { marginTop: spacing.lg },
  center: { textAlign: 'center' },
  checkRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md, minHeight: 44 },
  check: {
    width: sizes.checkbox,
    height: sizes.checkbox,
    borderRadius: sizes.checkboxRadius,
    borderWidth: sizes.borderStrongWidth,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 10,
  },
  checkText: { flex: 1, paddingTop: 10 },
  actions: { gap: spacing.sm },
});

// H-02 Kayıt (g2-hesap-2, -3, -4 klavye, -360). Alan sırası KOMBIN-HESAP-01'deki sırayla.
// - Doğum tarihi tarih seçiciyle (elle yazılmaz); saklanmaz (NFR-01), ekranda ayrıca yazmaz.
// - Sözleşme kutusu işaretlenmeden "Kayıt ol" pasif, nedeni kutunun altında. Bağlantı olmayan
//   metne dokunmak kutuyu işaretler; bağlantılar yalnız belgeyi açar (uygulama içi tarayıcı).
// - Kayıt kapalı (`meta.registrationOpen = false` / `503`): sarı kutu en üstte, düğme pasif, alanlar
//   doldurulabilir.
// - İstemci denetimi yeni metin üretmez: yardım metni aynı yazıyla hata hâline döner. Sunucu hatası
//   ilgili alanın altına yazılır, en üstteki hatalı alana odaklanılır.
// - Gönderince her durumda (nötr) H-03 (a): şifre yalnız bellekte (authMemory) taşınır; bekleyen
//   doğrulama güvenli depoya ŞİFRESİZ yazılır.
// - Yanıtı kaybolan kayıt aynı `Idempotency-Key` ile yeniden gönderilir; form değişince yeni anahtar
//   (sözleşme 5.1 "Yeniden deneme").
import {
  ACCEPTANCE_DOCUMENTS,
  displayNameSchema,
  emailSchema,
  passwordSchema,
  USERNAME_PATTERN,
  type RegisterRequest,
} from '@kombin/contract';
import { useQueryClient } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View, type TextInputInstance } from 'react-native';
import { META_QUERY_KEY, useMeta } from '../../api/meta.ts';
import { register } from '../../auth/api.ts';
import { getRegisterAttempt, rememberPassword, setRegisterAttempt } from '../../auth/authMemory.ts';
import { FormBoxView } from '../../auth/FormBoxView.tsx';
import { getMeta, openLegal } from '../../auth/legalLinks.ts';
import { savePendingVerification } from '../../auth/pendingVerification.ts';
import {
  genericSubmitError,
  isAbort,
  isCode,
  retryAfterOf,
  type FormBox,
} from '../../auth/submitErrors.ts';
import { T } from '../../auth/texts.ts';
import { useRemainingSeconds } from '../../auth/useRemaining.ts';
import type { ApiError } from '../../api/errors.ts';
import { AuthScreen } from '../../components/AuthScreen.tsx';
import { Button } from '../../components/Button.tsx';
import {
  DatePickerSheet,
  formatApiDate,
  formatDisplayDate,
  type CalendarDate,
} from '../../components/DatePickerSheet.tsx';
import { Icon } from '../../components/Icon.tsx';
import { LegalConsentCheckbox } from '../../components/LegalConsentCheckbox.tsx';
import { MessageBox } from '../../components/MessageBox.tsx';
import { FieldMessage, TextField } from '../../components/TextField.tsx';
import { TopBar } from '../../components/TopBar.tsx';
import { useTheme } from '../../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../../theme/tokens.ts';

type Field = 'email' | 'username' | 'displayName' | 'password' | 'birthDate';
const FIELD_ORDER: readonly Field[] = ['email', 'username', 'displayName', 'password', 'birthDate'];

function deviceTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof zone === 'string' && zone !== '') return zone;
  } catch {
    // Intl yoksa varsayılan.
  }
  return 'Europe/Istanbul';
}

function clientInvalidFields(values: {
  email: string;
  username: string;
  displayName: string;
  password: string;
  birth: CalendarDate | null;
}): Set<Field> {
  const invalid = new Set<Field>();
  if (!emailSchema.safeParse(values.email).success) invalid.add('email');
  if (!USERNAME_PATTERN.test(values.username.trim())) invalid.add('username');
  if (!displayNameSchema.safeParse(values.displayName).success) invalid.add('displayName');
  if (!passwordSchema.safeParse(values.password).success) invalid.add('password');
  if (values.birth === null) invalid.add('birthDate');
  return invalid;
}

export default function RegisterScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const queryClient = useQueryClient();
  const meta = useMeta();

  const refs = {
    email: useRef<TextInputInstance>(null),
    username: useRef<TextInputInstance>(null),
    displayName: useRef<TextInputInstance>(null),
    password: useRef<TextInputInstance>(null),
  };

  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [birth, setBirth] = useState<CalendarDate | null>(null);
  const [consent, setConsent] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState<Set<Field>>(new Set());
  const [serverErrors, setServerErrors] = useState<Partial<Record<Field, string>>>({});
  const [legalMismatch, setLegalMismatch] = useState(false);
  const [closed503, setClosed503] = useState(false);
  const [box, setBox] = useState<FormBox | null>(null);
  const [lockUntil, setLockUntil] = useState<number | null>(null);
  const lockSeconds = useRemainingSeconds(lockUntil);
  const locked = lockSeconds > 0;

  const registrationClosed = closed503 || meta.data?.registrationOpen === false;

  const clearField = (field: Field) => {
    setInvalid((current) => {
      if (!current.has(field)) return current;
      const next = new Set(current);
      next.delete(field);
      return next;
    });
    setServerErrors((current) => {
      if (!(field in current)) return current;
      const next = { ...current };
      delete next[field];
      return next;
    });
  };

  const focusField = (field: Field) => {
    if (field === 'birthDate') setPickerOpen(true);
    else refs[field].current?.focus();
  };

  const submit = async () => {
    if (busy || !consent || registrationClosed) return;
    setBox(null);
    const values = { email, username, displayName, password, birth };
    const bad = clientInvalidFields(values);
    if (bad.size > 0) {
      setInvalid(bad);
      const first = FIELD_ORDER.find((field) => bad.has(field));
      if (first) focusField(first);
      return;
    }
    setBusy(true);
    try {
      const currentMeta = await getMeta(queryClient);
      const body: RegisterRequest = {
        email: email.trim(),
        username: username.trim(),
        displayName: displayName.trim(),
        password,
        birthDate: formatApiDate(birth as CalendarDate),
        timeZone: deviceTimeZone(),
        acceptedLegal: {
          TERMS_OF_USE: currentMeta.legal.TERMS_OF_USE.version,
          COMMUNITY_GUIDELINES: currentMeta.legal.COMMUNITY_GUIDELINES.version,
        },
      };
      const bodyKey = JSON.stringify(body);
      const previous = getRegisterAttempt();
      const key = previous?.body === bodyKey ? previous.key : randomUUID().toLowerCase();
      setRegisterAttempt({ body: bodyKey, key });

      const challenge = await register(body, key);
      await savePendingVerification({
        email: email.trim().toLowerCase(),
        challengeId: challenge.challengeId,
        resendAvailableAt: challenge.resendAvailableAt,
      });
      rememberPassword(password, 'register');
      setRegisterAttempt(null);
      router.push({ pathname: '/dogrulama', params: { yol: 'kayit' } });
    } catch (error) {
      if (isAbort(error)) return;
      handleError(error);
    } finally {
      setBusy(false);
    }
  };

  function handleError(error: unknown) {
    if (isCode(error, 'USERNAME_TAKEN')) {
      setServerErrors({ username: T.usernameTaken });
      focusField('username');
    } else if (isCode(error, 'BANNED_CONTENT')) {
      const field = error.details?.field;
      if (field === 'username' || field === 'displayName') {
        setServerErrors({ [field]: T.bannedContent });
        focusField(field);
      } else {
        setBox({ kind: 'err', icon: 'uyari', text: T.bannedContent });
      }
    } else if (isCode(error, 'AGE_RESTRICTED')) {
      setServerErrors({ birthDate: T.ageRestricted });
    } else if (isCode(error, 'LEGAL_VERSION_MISMATCH')) {
      // Kişi yeni metni görmeden kabul kaydedilmez: kutu boşalır, meta yenilenir (sözleşme 6.4).
      setConsent(false);
      setLegalMismatch(true);
      void queryClient.invalidateQueries({ queryKey: META_QUERY_KEY });
    } else if (isCode(error, 'REGISTRATION_UNAVAILABLE')) {
      setClosed503(true);
    } else if (isCode(error, 'REGISTRATION_NETWORK_BLOCKED')) {
      setBox({ kind: 'err', icon: 'baglantiyok', text: T.networkBlocked });
      setLockUntil(Date.now() + retryAfterOf(error) * 1000);
    } else if (isCode(error, 'VALIDATION_ERROR')) {
      const fields = (error as ApiError).details?.fields;
      const mapped = new Set<Field>();
      if (Array.isArray(fields)) {
        for (const item of fields as { path?: unknown }[]) {
          if (typeof item.path === 'string' && (FIELD_ORDER as string[]).includes(item.path)) {
            mapped.add(item.path as Field);
          }
        }
      }
      if (mapped.size > 0) setInvalid(mapped);
      else setBox({ kind: 'err', icon: 'uyari', text: T.validationError });
    } else {
      const { box: next, lockFor } = genericSubmitError(error);
      setBox(next);
      if (lockFor !== undefined) setLockUntil(Date.now() + lockFor * 1000);
    }
  }

  const disabled = !consent || registrationClosed || locked;
  const shownBox = box && (box.icon !== 'saat' || locked) ? box : null;

  return (
    <AuthScreen
      testID="screen-register"
      header={<TopBar title={T.registerTitle} onBack={() => router.back()} />}
      footer={
        <View style={styles.centerRow}>
          <Text style={[styles.body, { color: colors.textMuted }]}>{T.haveAccount}</Text>
          <Button label={T.loginLink} variant="text" onPress={() => router.dismissTo('/giris')} />
        </View>
      }
    >
      {registrationClosed ? (
        <MessageBox
          kind="warn"
          icon="bilgi"
          text={T.registrationClosed}
          testID="registration-closed"
        />
      ) : null}
      <TextField
        ref={refs.email}
        label={T.emailLabel}
        value={email}
        onChangeText={(value) => {
          setEmail(value);
          clearField('email');
        }}
        placeholder={T.identifierPlaceholder}
        help={T.emailHelp}
        helpIsError={invalid.has('email')}
        error={serverErrors.email}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="emailAddress"
        autoComplete="email"
        returnKeyType="next"
        onSubmitEditing={() => refs.username.current?.focus()}
        editable={!busy}
      />
      <TextField
        ref={refs.username}
        label={T.usernameLabel}
        value={username}
        onChangeText={(value) => {
          setUsername(value);
          clearField('username');
        }}
        help={T.usernameHelp}
        helpIsError={invalid.has('username')}
        error={serverErrors.username}
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="username"
        autoComplete="username-new"
        returnKeyType="next"
        onSubmitEditing={() => refs.displayName.current?.focus()}
        editable={!busy}
      />
      <TextField
        ref={refs.displayName}
        label={T.displayNameLabel}
        value={displayName}
        onChangeText={(value) => {
          setDisplayName(value);
          clearField('displayName');
        }}
        help={T.displayNameHelp}
        helpIsError={invalid.has('displayName')}
        error={serverErrors.displayName}
        textContentType="name"
        autoComplete="name"
        returnKeyType="next"
        onSubmitEditing={() => refs.password.current?.focus()}
        editable={!busy}
      />
      <TextField
        ref={refs.password}
        label={T.passwordLabel}
        value={password}
        onChangeText={(value) => {
          setPassword(value);
          clearField('password');
        }}
        password
        help={T.passwordHelp}
        helpIsError={invalid.has('password')}
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="newPassword"
        autoComplete="new-password"
        returnKeyType="done"
        editable={!busy}
      />
      <DateField
        value={birth}
        invalid={invalid.has('birthDate')}
        error={serverErrors.birthDate}
        disabled={busy}
        onPress={() => setPickerOpen(true)}
      />
      {legalMismatch ? (
        <MessageBox kind="err" icon="uyari" text={T.legalVersionMismatch} testID="legal-mismatch" />
      ) : null}
      <View>
        <LegalConsentCheckbox
          documents={ACCEPTANCE_DOCUMENTS}
          checked={consent}
          error={legalMismatch}
          onToggle={() => {
            setConsent((value) => !value);
            setLegalMismatch(false);
          }}
          onOpenDocument={(doc) => void openLegal(queryClient, doc)}
          testID="legal-consent"
        />
        {!consent ? <FieldMessage text={T.consentRequired} error={false} /> : null}
      </View>
      <Text style={[styles.small, { color: colors.textMuted }]}>
        {T.privacyBefore}
        <Text
          accessibilityRole="link"
          style={[styles.link, { color: colors.primary }]}
          onPress={() => void openLegal(queryClient, 'KVKK_NOTICE')}
        >
          {T.kvkkLink}
        </Text>
        {T.privacyMiddle}
        <Text
          accessibilityRole="link"
          style={[styles.link, { color: colors.primary }]}
          onPress={() => void openLegal(queryClient, 'PRIVACY_POLICY')}
        >
          {T.privacyLink}
        </Text>
        {T.privacyAfter}
      </Text>
      <FormBoxView box={shownBox} onRetry={() => void submit()} />
      <Button
        label={T.registerTitle}
        busy={busy}
        busyLabel={T.registerBusy}
        disabled={disabled}
        onPress={() => void submit()}
      />
      <DatePickerSheet
        visible={pickerOpen}
        value={birth}
        onCancel={() => setPickerOpen(false)}
        onDone={(value) => {
          setBirth(value);
          clearField('birthDate');
          setPickerOpen(false);
        }}
      />
    </AuthScreen>
  );
}

function DateField({
  value,
  invalid,
  error,
  disabled,
  onPress,
}: {
  value: CalendarDate | null;
  invalid: boolean;
  error?: string;
  disabled: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const shown = value ? formatDisplayDate(value) : null;
  const bad = invalid || Boolean(error);
  return (
    <View style={styles.field}>
      <Text style={[styles.fieldLabel, { color: colors.text }]}>{T.birthDateLabel}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={T.birthDateLabel}
        accessibilityValue={{ text: shown ?? T.birthDatePlaceholder }}
        accessibilityHint={T.pickDate}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onPress}
        testID="birth-date"
        style={[
          styles.dateInput,
          {
            backgroundColor: colors.surface,
            borderColor: bad ? colors.danger : colors.borderStrong,
            borderWidth: bad ? sizes.borderFocusWidth : sizes.borderStrongWidth,
          },
        ]}
      >
        <Text style={[styles.body, styles.grow, { color: shown ? colors.text : colors.textFaint }]}>
          {shown ?? T.birthDatePlaceholder}
        </Text>
        <View style={styles.iconBox}>
          <Icon name="takvim" color={colors.text} size={sizes.iconSmall} />
        </View>
      </Pressable>
      {error ? <FieldMessage text={error} error /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { ...typography.body },
  small: { ...typography.small },
  grow: { flex: 1 },
  link: { fontWeight: '600' },
  centerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
  },
  field: { gap: sizes.fieldGap },
  fieldLabel: { ...typography.small, fontWeight: '600' },
  dateInput: {
    minHeight: sizes.input,
    borderRadius: radius.md,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: sizes.inputPadStart,
    paddingRight: sizes.inputPadEnd,
  },
  iconBox: {
    width: sizes.iconButton,
    height: sizes.iconButton,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

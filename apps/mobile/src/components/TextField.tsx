// Giriş alanı (README 6.2): etiket her zaman üstte (`small` 600); alan 52, köşe 12, `border-strong`
// 1,5. Odakta 2 px `primary` + 3 px `primary-soft` halka. Hatada 2 px `danger` kenar + altında uyarı
// simgesi + metin. Yardım metni `text-muted`; istemci denetimi yeni metin üretmez, yardım metni aynı
// yazıyla uyarı simgeli hata hâline döner (`helpIsError`). Şifre alanında göster/gizle simge düğmesi
// (44 × 44, "Şifreyi göster").
import { forwardRef, useState, type ReactNode } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputInstance,
  type TextInputProps,
} from 'react-native';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import { Icon } from './Icon.tsx';

export interface TextFieldProps extends Omit<
  TextInputProps,
  'style' | 'secureTextEntry' | 'placeholderTextColor'
> {
  label: string;
  /** Sunucu veya istemci hatası (API metni); kenar kırmızıya döner. */
  error?: string | null;
  help?: string;
  /** Yardım metni aynı yazıyla hata hâline döner (kenar kırmızı). */
  helpIsError?: boolean;
  /** Şifre alanı: göster/gizle düğmesi. */
  password?: boolean;
  /** Sağdaki ek öğe (ör. takvim düğmesi). */
  accessory?: ReactNode;
}

export const TextField = forwardRef<TextInputInstance, TextFieldProps>(function TextField(
  { label, error, help, helpIsError = false, password = false, accessory, ...inputProps },
  ref,
) {
  const { colors } = useTheme();
  const [focused, setFocused] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const invalid = Boolean(error) || helpIsError;
  const editable = inputProps.editable !== false;

  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: colors.text }]}>{label}</Text>
      <View
        style={[
          styles.ring,
          { borderColor: focused && !invalid ? colors.primarySoft : 'transparent' },
        ]}
      >
        <View
          style={[
            styles.input,
            {
              backgroundColor: colors.surface,
              borderColor: invalid ? colors.danger : focused ? colors.primary : colors.borderStrong,
              borderWidth: invalid || focused ? sizes.borderFocusWidth : sizes.borderStrongWidth,
            },
          ]}
        >
          <TextInput
            ref={ref}
            accessibilityLabel={label}
            accessibilityHint={inputProps.accessibilityHint ?? (invalid ? undefined : help)}
            {...inputProps}
            secureTextEntry={password && !revealed}
            placeholderTextColor={colors.textFaint}
            onFocus={(event) => {
              setFocused(true);
              inputProps.onFocus?.(event);
            }}
            onBlur={(event) => {
              setFocused(false);
              inputProps.onBlur?.(event);
            }}
            style={[styles.text, { color: editable ? colors.text : colors.textMuted }]}
          />
          {password ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={revealed ? 'Şifreyi gizle' : 'Şifreyi göster'}
              onPress={() => setRevealed((value) => !value)}
              style={styles.iconButton}
              hitSlop={0}
            >
              <Icon name={revealed ? 'gozyok' : 'goz'} color={colors.text} size={sizes.iconSmall} />
            </Pressable>
          ) : null}
          {accessory}
        </View>
      </View>
      {error ? <FieldMessage text={error} error /> : null}
      {help ? <FieldMessage text={help} error={helpIsError} /> : null}
    </View>
  );
});

export function FieldMessage({ text, error }: { text: string; error: boolean }) {
  const { colors } = useTheme();
  if (!error) {
    return <Text style={[styles.help, { color: colors.textMuted }]}>{text}</Text>;
  }
  return (
    <View style={styles.errorRow}>
      <Icon name="uyari" color={colors.danger} size={sizes.iconInline} />
      <Text
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        style={[styles.help, styles.errorText, { color: colors.danger }]}
      >
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: sizes.fieldGap },
  label: { ...typography.small, fontWeight: '600' },
  ring: {
    borderWidth: sizes.focusRing,
    borderRadius: radius.md + sizes.focusRing,
    margin: -sizes.focusRing,
  },
  input: {
    minHeight: sizes.input,
    borderRadius: radius.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: sizes.inputPadStart,
    paddingRight: sizes.inputPadEnd,
  },
  text: { ...typography.body, flex: 1, paddingVertical: spacing.md },
  iconButton: {
    width: sizes.iconButton,
    height: sizes.iconButton,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  help: { ...typography.caption },
  errorRow: { flexDirection: 'row', gap: sizes.fieldGap, alignItems: 'flex-start' },
  errorText: { flex: 1 },
});

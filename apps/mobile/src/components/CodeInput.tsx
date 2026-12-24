// Doğrulama kodu (README 6.2, g2-hesap-4): 6 kutu (48 × 56; 360'tan dar ekranda genişlik küçülür,
// yükseklik 56 kalır), sayı klavyesi, yapıştırma ve e-postadan gelen kodu otomatik doldurma.
// Tek bir görünmez `TextInput` bütün rakamları alır; kutular yalnız görünümdür. Ekran okuyucu adı
// "6 haneli kod". Hata hâlinde kutular kırmızı kenarlıdır (süresi doldu / kilitlendi).
import { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View, type TextInputInstance } from 'react-native';
import { CODES } from '@kombin/contract';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';

export interface CodeInputHandle {
  focus(): void;
}

export interface CodeInputProps {
  value: string;
  onChange: (digits: string) => void;
  accessibilityLabel: string;
  error?: boolean;
  editable?: boolean;
  autoFocus?: boolean;
  returnKeyType?: 'next' | 'done';
  onSubmitEditing?: () => void;
  testID?: string;
}

/** Yapıştırılan metinden yalnız rakamlar, en çok 6. */
export function sanitizeCode(text: string): string {
  return text.replace(/\D/g, '').slice(0, CODES.digits);
}

export const CodeInput = forwardRef<CodeInputHandle, CodeInputProps>(function CodeInput(
  {
    value,
    onChange,
    accessibilityLabel,
    error = false,
    editable = true,
    autoFocus = false,
    returnKeyType,
    onSubmitEditing,
    testID,
  },
  ref,
) {
  const { colors } = useTheme();
  const input = useRef<TextInputInstance>(null);
  const [focused, setFocused] = useState(false);
  useImperativeHandle(ref, () => ({ focus: () => input.current?.focus() }), []);

  const activeIndex = Math.min(value.length, CODES.digits - 1);

  return (
    <Pressable
      accessible={false}
      onPress={() => input.current?.focus()}
      style={styles.row}
      testID={testID ? `${testID}-boxes` : undefined}
    >
      {Array.from({ length: CODES.digits }, (_, index) => {
        const isActive = focused && index === activeIndex;
        return (
          <View
            key={index}
            style={[
              styles.ring,
              { borderColor: isActive && !error ? colors.primarySoft : 'transparent' },
            ]}
          >
            <View
              style={[
                styles.box,
                {
                  backgroundColor: colors.surface,
                  borderColor: error
                    ? colors.danger
                    : isActive
                      ? colors.primary
                      : colors.borderStrong,
                  borderWidth: error || isActive ? sizes.borderFocusWidth : sizes.borderStrongWidth,
                },
              ]}
            >
              <Text style={[styles.digit, { color: colors.text }]}>{value[index] ?? ''}</Text>
            </View>
          </View>
        );
      })}
      <TextInput
        ref={input}
        testID={testID}
        value={value}
        onChangeText={(text) => onChange(sanitizeCode(text))}
        accessibilityLabel={accessibilityLabel}
        keyboardType="number-pad"
        inputMode="numeric"
        textContentType="oneTimeCode"
        autoComplete="one-time-code"
        maxLength={CODES.digits}
        editable={editable}
        autoFocus={autoFocus}
        returnKeyType={returnKeyType}
        onSubmitEditing={onSubmitEditing}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        caretHidden
        style={styles.hiddenInput}
      />
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    gap: spacing.sm,
    alignSelf: 'stretch',
  },
  ring: {
    flex: 1,
    maxWidth: sizes.codeBoxWidth + sizes.focusRing * 2,
    borderWidth: sizes.focusRing,
    borderRadius: radius.md + sizes.focusRing,
    margin: -sizes.focusRing,
  },
  box: {
    height: sizes.codeBoxHeight,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  digit: { ...typography.codeDigit },
  hiddenInput: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    opacity: 0.011,
    color: 'transparent',
  },
});

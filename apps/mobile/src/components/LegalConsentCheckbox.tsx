// Sözleşme onay kutusu (H-02 ve S-05; maket `onayKutusu`, g2-hesap-2/-10). Kutu 24 çizilir, dokunma
// alanı 44 × 44. Metnin bağlantı olmayan kısmına dokunmak kutuyu işaretler; bağlantılar yalnız
// belgeyi açar (uygulama içi tarayıcı). Metin listedeki belgelere göre kurulur: iki belgede
// "Kullanıcı sözleşmesini ve Topluluk kurallarını okudum, kabul ediyorum.", tek belgede yalnız o
// belge (S-05 "tek belge" hâli; Y1j onaylı).
import type { AcceptanceDocument } from '@kombin/contract';
import { Fragment } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme/theme.ts';
import { sizes, spacing, typography } from '../theme/tokens.ts';
import { Icon } from './Icon.tsx';

/** Belge adının onay cümlesindeki hâli (belirtme durumu). */
export const CONSENT_DOC_NAMES: Record<AcceptanceDocument, string> = {
  TERMS_OF_USE: 'Kullanıcı sözleşmesini',
  COMMUNITY_GUIDELINES: 'Topluluk kurallarını',
};
const CONSENT_SUFFIX = ' okudum, kabul ediyorum.';

export function consentSentence(documents: readonly AcceptanceDocument[]): string {
  return `${documents.map((doc) => CONSENT_DOC_NAMES[doc]).join(' ve ')}${CONSENT_SUFFIX}`;
}

export interface LegalConsentCheckboxProps {
  documents: readonly AcceptanceDocument[];
  checked: boolean;
  onToggle: () => void;
  onOpenDocument: (doc: AcceptanceDocument) => void;
  /** Sürüm değişti (409): boş kutu kırmızı 2 px çerçeveli. */
  error?: boolean;
  testID?: string;
}

export function LegalConsentCheckbox({
  documents,
  checked,
  onToggle,
  onOpenDocument,
  error = false,
  testID,
}: LegalConsentCheckboxProps) {
  const { colors } = useTheme();
  return (
    <View style={styles.row}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel={consentSentence(documents)}
        accessibilityState={{ checked }}
        onPress={onToggle}
        style={styles.touch}
        testID={testID}
      >
        <View
          style={[
            styles.check,
            checked
              ? { backgroundColor: colors.primary, borderColor: colors.primary }
              : {
                  backgroundColor: colors.surface,
                  borderColor: error ? colors.danger : colors.borderStrong,
                  borderWidth: error ? sizes.borderFocusWidth : sizes.borderStrongWidth,
                },
          ]}
        >
          {checked ? <Icon name="onay" color={colors.onPrimary} size={sizes.iconInline} /> : null}
        </View>
      </Pressable>
      <Text style={[styles.text, { color: colors.text }]} onPress={onToggle} accessible={false}>
        {documents.map((doc, index) => (
          <Fragment key={doc}>
            {index > 0 ? ' ve ' : null}
            <Text
              accessibilityRole="link"
              style={[styles.link, { color: colors.primary }]}
              onPress={() => onOpenDocument(doc)}
            >
              {CONSENT_DOC_NAMES[doc]}
            </Text>
          </Fragment>
        ))}
        {CONSENT_SUFFIX}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.xs },
  touch: {
    width: sizes.minTouch,
    height: sizes.minTouch,
    marginLeft: -((sizes.minTouch - sizes.checkbox) / 2),
    alignItems: 'center',
    justifyContent: 'center',
  },
  check: {
    width: sizes.checkbox,
    height: sizes.checkbox,
    borderRadius: sizes.checkboxRadius,
    borderWidth: sizes.borderStrongWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: { ...typography.small, flex: 1, paddingTop: (sizes.minTouch - sizes.checkbox) / 2 },
  link: { fontWeight: '600' },
});

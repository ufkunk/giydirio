// S-05 Yasal kabul (g2-hesap-10; akis.md S-05; KOMBIN-YASAL-01, -03, HESAP-03; sözleşme 1.4, 6.1, 6.4).
// Ana sekmelerden önce açılır, geri yok (kök yığında tek ekran; Android geri tuşu uygulamayı kapatır).
// - Hâl sunucudan gelir (`me.legal.firstAcceptance`, istemci tahmin etmez): "Güncelleme" ya da
//   devralınan hesabın "İlk kabul"ü (KVKK/Gizlilik bilgilendirme cümlesi; doğum tarihi sorulmaz).
// - Yalnız bekleyen belgeler listelenir; satıra dokununca metin uygulama içi tarayıcıda açılır.
// - Tek onay kutusu; işaretlenene kadar "Kabul et ve devam et" pasif. Kabul, kişinin gördüğü sürüme
//   (`GET /meta`) verilir. `409 LEGAL_VERSION_MISMATCH`: meta ve `me` yeniden çekilir, kutu boşalır,
//   "Sözleşme güncellendi, yeniden oku." yazar; istek sessizce yinelenmez (sözleşme 6.4 rev. 1.6.5).
// - İkincil "Çıkış yap" (Y-07) ve "Hesabımı sil" (Y-08, 6.7; accountActions.ts).
import type { AcceptanceDocument } from '@kombin/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useAccountActions } from '../account/accountActions.ts';
import { A, LEGAL_DOC_TITLES } from '../account/texts.ts';
import { META_QUERY_KEY, useMeta } from '../api/meta.ts';
import { acceptLegal, isFirstAcceptance, pendingDocumentsOf, useMe } from '../api/me.ts';
import { FormBoxView } from '../auth/FormBoxView.tsx';
import { getMeta, openLegal } from '../auth/legalLinks.ts';
import { genericSubmitError, isAbort, isCode, type FormBox } from '../auth/submitErrors.ts';
import { T } from '../auth/texts.ts';
import { AuthScreen } from '../components/AuthScreen.tsx';
import { Logo } from '../components/Brand.tsx';
import { Button } from '../components/Button.tsx';
import { Icon } from '../components/Icon.tsx';
import { LegalConsentCheckbox } from '../components/LegalConsentCheckbox.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { ME_QUERY_KEY } from '../session/userData.ts';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';

const LOGO_HEIGHT = 24;

export default function LegalAcceptanceScreen() {
  const { colors } = useTheme();
  const queryClient = useQueryClient();
  const me = useMe(true);
  const meta = useMeta();
  const actions = useAccountActions();

  const [checked, setChecked] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  const [box, setBox] = useState<FormBox | null>(null);
  const [busy, setBusy] = useState(false);

  const documents = pendingDocumentsOf(me.data);
  const first = isFirstAcceptance(me.data);

  const open = (doc: AcceptanceDocument | 'KVKK_NOTICE' | 'PRIVACY_POLICY') =>
    void openLegal(queryClient, doc);

  const submit = async () => {
    if (busy || !checked || documents.length === 0) return;
    setBox(null);
    setBusy(true);
    try {
      const current = await getMeta(queryClient);
      const accepted: Partial<Record<AcceptanceDocument, number>> = {};
      for (const doc of documents) accepted[doc] = current.legal[doc].version;
      const next = await acceptLegal(accepted);
      // Süren eski `GET /me` yanıtı yeni `me`'nin üstüne yazmasın (Kugisaki M2b K-2).
      await queryClient.cancelQueries({ queryKey: ME_QUERY_KEY });
      queryClient.setQueryData(ME_QUERY_KEY, next);
      // Dönen `me`'de hâlâ bekleyen varsa (başka belge değişti) kişi yeniden onaylar.
      if (pendingDocumentsOf(next).length > 0) setChecked(false);
    } catch (error) {
      if (isAbort(error)) return;
      if (isCode(error, 'LEGAL_VERSION_MISMATCH')) {
        setChecked(false);
        setMismatch(true);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: META_QUERY_KEY }),
          queryClient.invalidateQueries({ queryKey: ME_QUERY_KEY }),
        ]).catch(() => undefined);
      } else {
        setBox(genericSubmitError(error).box);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthScreen
      testID="screen-legal"
      footer={
        <View style={styles.footer}>
          <Button
            label={A.signOut}
            icon="cikis"
            variant="text"
            onPress={actions.confirmSignOut}
            testID="legal-sign-out"
          />
          <Button
            label={A.deleteAccount}
            icon="sil"
            variant="textDanger"
            onPress={actions.deleteAccount}
            testID="legal-delete-account"
          />
        </View>
      }
    >
      <View style={styles.brand}>
        <Logo height={LOGO_HEIGHT} color={colors.text} />
      </View>
      <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
        {first ? A.legalFirstTitle : A.legalUpdateTitle}
      </Text>
      <Text style={[styles.body, styles.intro, { color: colors.textMuted }]}>
        {first ? A.legalFirstBody : A.legalUpdateBody}
      </Text>
      <View
        style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
        testID="legal-documents"
      >
        {documents.map((doc, index) => (
          <DocumentRow
            key={doc}
            title={LEGAL_DOC_TITLES[doc]}
            version={meta.data?.legal[doc]?.version ?? null}
            divider={index > 0}
            onPress={() => open(doc)}
          />
        ))}
      </View>
      {mismatch ? (
        <MessageBox kind="err" icon="uyari" text={A.legalVersionMismatch} testID="legal-mismatch" />
      ) : null}
      <LegalConsentCheckbox
        documents={documents}
        checked={checked}
        onToggle={() => {
          setChecked((value) => !value);
          setMismatch(false);
        }}
        onOpenDocument={open}
        testID="legal-acceptance-consent"
      />
      {first ? (
        <Text style={[styles.small, styles.privacy, { color: colors.textMuted }]}>
          {T.privacyBefore}
          <Text
            accessibilityRole="link"
            style={[styles.link, { color: colors.primary }]}
            onPress={() => open('KVKK_NOTICE')}
          >
            {T.kvkkLink}
          </Text>
          {T.privacyMiddle}
          <Text
            accessibilityRole="link"
            style={[styles.link, { color: colors.primary }]}
            onPress={() => open('PRIVACY_POLICY')}
          >
            {T.privacyLink}
          </Text>
          {T.privacyAfter}
        </Text>
      ) : null}
      <FormBoxView box={box} onRetry={() => void submit()} />
      <Button
        label={A.acceptButton}
        busy={busy}
        busyLabel={A.acceptBusy}
        disabled={!checked || documents.length === 0}
        onPress={() => void submit()}
        testID="legal-accept"
      />
    </AuthScreen>
  );
}

function DocumentRow({
  title,
  version,
  divider,
  onPress,
}: {
  title: string;
  version: number | null;
  divider: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const subtitle = version === null ? A.docOpen : A.docVersion(version);
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={title}
      accessibilityHint={subtitle}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        divider && { borderTopWidth: 1, borderTopColor: colors.border },
        pressed && { backgroundColor: colors.surface2 },
      ]}
    >
      <Icon name="belge" color={colors.textMuted} size={sizes.icon} />
      <View style={styles.grow}>
        <Text style={[styles.strong, { color: colors.text }]}>{title}</Text>
        <Text style={[styles.small, { color: colors.textMuted }]}>{subtitle}</Text>
      </View>
      <Icon name="ileri" color={colors.textMuted} size={sizes.iconSmall} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  brand: { paddingTop: spacing.md },
  title: { ...typography.h2, marginTop: spacing.xs },
  body: { ...typography.body },
  intro: { marginTop: -spacing.sm },
  small: { ...typography.small },
  strong: { ...typography.bodyStrong },
  link: { fontWeight: '600' },
  privacy: { marginTop: -spacing.xs },
  grow: { flex: 1 },
  card: { borderWidth: 1, borderRadius: radius.lg, overflow: 'hidden' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: sizes.listRowTwoLine,
    paddingVertical: spacing.sm,
    paddingLeft: spacing.lg,
    paddingRight: spacing.md,
  },
  footer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
  },
});

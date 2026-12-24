// G-10 Avatarını seç (g3-gardirop-13/16; KOMBIN-AVATAR-01, karar 42). İki kip:
// - `mod=ilk` (K-03 "Kombin öner"den, avatar seçilmemişken): "Devam" → 6.5 PATCH `avatarId` →
//   "Kaydediliyor" → "Kombinler hazırlanıyor…" → 11.1 INITIAL → K-04 (bu ekran yığından çıkar).
//   Öneri isteği başarısızsa ekran kapanır, K-03'te "Bağlantı yok, öneri alınamadı" kutusu çıkar.
// - `mod=ayar` (Ayarlar > Avatar, M6'da bağlanır): "Kaydet" → PATCH → ekran kapanır.
// Hiçbir avatar varsayılan seçili gelmez (ilk kip); kayıt başarısızsa ekran açık kalır, seçim durur,
// "Avatar kaydedilemedi. Tekrar dene." yazar. Avatar kimliği hiçbir log'a yazılmaz.
import {
  AVATAR_GROUPS,
  AVATAR_GROUP_LABELS_TR,
  avatarIdsOfGroup,
  avatarInfo,
  isAvatarId,
  type AvatarId,
} from '@kombin/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMe } from '../api/me.ts';
import { AvatarFull, AvatarPlaceholder } from '../avatar/AvatarFigure.tsx';
import { avatarArt, avatarLabel } from '../avatar/avatars.ts';
import { Button } from '../components/Button.tsx';
import { Icon } from '../components/Icon.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { TopBar } from '../components/TopBar.tsx';
import { updatePreferences } from '../outfit/api.ts';
import { getOutfitFlow } from '../outfit/flow.ts';
import { runSuggestions } from '../outfit/suggest.ts';
import { AVATAR_TEXTS as T } from '../outfit/texts.ts';
import { useFocusedRef } from '../outfit/useFocusedRef.ts';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';

const COLUMNS = 5;
const GAP = spacing.sm;
const PREVIEW_HEIGHT = 262;
const PREVIEW_AVATAR = 112;

type Phase = 'idle' | 'saving' | 'suggesting';

export default function AvatarPickerScreen() {
  const params = useLocalSearchParams<{ mod?: string }>();
  const firstChoice = params.mod !== 'ayar';
  const router = useRouter();
  const client = useQueryClient();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const me = useMe(true);
  const current = me.data?.preferences.avatarId;
  // Dokunulana kadar mevcut avatar seçili görünür (`me` sonradan gelse de).
  const [choice, setSelected] = useState<AvatarId | null>(null);
  const selected = choice ?? (isAvatarId(current) ? current : null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [failed, setFailed] = useState(false);
  const busy = phase !== 'idle';
  const focused = useFocusedRef();

  const cellWidth = Math.floor((width - spacing.lg * 2 - GAP * (COLUMNS - 1)) / COLUMNS);

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/kombin');
  }, [router]);

  const submit = useCallback(async () => {
    if (selected === null || busy) return;
    setFailed(false);
    setPhase('saving');
    try {
      await updatePreferences(client, { avatarId: selected });
    } catch {
      setPhase('idle');
      setFailed(true);
      return;
    }
    const request = getOutfitFlow().request;
    if (!firstChoice || request === null) {
      setPhase('idle');
      // Kişi kayıt sürerken geri döndüyse başka ekranı kapatma.
      if (focused.current) leave();
      return;
    }
    setPhase('suggesting');
    const outcome = await runSuggestions(client, request);
    if (!focused.current) return;
    if (outcome === 'ok') router.replace('/oneriler');
    else leave();
  }, [selected, busy, client, firstChoice, leave, router, focused]);

  const art = avatarArt(selected);
  const label = firstChoice ? T.continue : T.save;

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <TopBar title={T.title} onBack={busy ? undefined : leave} />
      <View style={styles.previewWrap}>
        {art && selected !== null ? (
          <View
            accessible
            accessibilityRole="image"
            accessibilityLabel={T.preview(avatarLabel(selected))}
            testID="avatar-preview"
            style={[styles.preview, { backgroundColor: colors.surface2 }]}
          >
            <AvatarFull art={art} width={PREVIEW_AVATAR} />
            <Text
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={[styles.previewName, { color: colors.text }]}
            >
              {avatarLabel(selected)}
            </Text>
          </View>
        ) : (
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.preview, { backgroundColor: colors.surface2 }]}
          >
            <AvatarPlaceholder width={PREVIEW_AVATAR} />
          </View>
        )}
      </View>
      <ScrollView contentContainerStyle={styles.list}>
        <Text style={[styles.body, { color: colors.textMuted }]}>{T.description}</Text>
        {AVATAR_GROUPS.map((group) => (
          <View key={group}>
            <Text accessibilityRole="header" style={[styles.group, { color: colors.text }]}>
              {AVATAR_GROUP_LABELS_TR[group]}
            </Text>
            <View
              accessibilityRole="radiogroup"
              accessibilityLabel={AVATAR_GROUP_LABELS_TR[group]}
              style={styles.grid}
            >
              {avatarIdsOfGroup(group).map((id) => (
                <AvatarCell
                  key={id}
                  id={id}
                  width={cellWidth}
                  selected={id === selected}
                  disabled={busy}
                  onPress={() => {
                    setSelected(id);
                    setFailed(false);
                  }}
                />
              ))}
            </View>
          </View>
        ))}
        <View style={styles.listEnd} />
      </ScrollView>
      <View
        style={[
          styles.bar,
          {
            backgroundColor: colors.surface,
            borderTopColor: colors.border,
            paddingBottom: insets.bottom + spacing.md,
          },
        ]}
      >
        {failed ? (
          <MessageBox kind="err" icon="uyari" text={T.saveFailed} testID="avatar-save-failed" />
        ) : null}
        <Button
          label={label}
          onPress={() => void submit()}
          disabled={selected === null}
          busy={busy}
          busyLabel={phase === 'suggesting' ? T.preparing : T.saving}
          testID="avatar-submit"
        />
        {selected === null ? (
          <Text style={[styles.help, { color: colors.textMuted }]} testID="avatar-reason">
            {firstChoice ? T.continueReason : T.saveReason}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function AvatarCell({
  id,
  width,
  selected,
  disabled,
  onPress,
}: {
  id: AvatarId;
  width: number;
  selected: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const art = avatarArt(id);
  if (!art) return null;
  const border = selected ? 3 : sizes.borderStrongWidth;
  return (
    <Pressable
      testID={`avatar-${id}`}
      accessibilityRole="radio"
      accessibilityLabel={art.description}
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.cell,
        {
          width,
          borderWidth: border,
          borderColor: selected ? colors.primary : colors.border,
          backgroundColor: selected ? colors.primarySoft : colors.surface,
          paddingTop: 6 - (border - sizes.borderStrongWidth),
          paddingBottom: 4 - (border - sizes.borderStrongWidth),
        },
      ]}
    >
      {selected ? (
        <View
          style={[styles.check, { backgroundColor: colors.primary, borderColor: colors.surface }]}
        >
          <Icon name="onay" color={colors.onPrimary} size={14} strokeWidth={2.2} />
        </View>
      ) : null}
      <AvatarFull art={art} width={width - 4 - border * 2} />
      <Text
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[
          styles.number,
          { color: selected ? colors.primaryStrong : colors.textMuted },
          selected && styles.numberSelected,
        ]}
      >
        {avatarInfo(id).order}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  previewWrap: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xs },
  preview: {
    height: PREVIEW_HEIGHT,
    borderRadius: radius.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.lg,
    paddingHorizontal: spacing.md,
  },
  previewName: { ...typography.h3, flexShrink: 1 },
  list: { paddingHorizontal: spacing.lg },
  body: { ...typography.body, marginTop: spacing.sm },
  group: { ...typography.h3, marginTop: 18, marginBottom: 10 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: GAP },
  cell: {
    alignItems: 'center',
    borderRadius: radius.md,
    paddingHorizontal: 2,
  },
  check: {
    position: 'absolute',
    right: 2,
    top: 2,
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1,
  },
  number: { ...typography.caption, fontWeight: '600' },
  numberSelected: { fontWeight: '800' },
  listEnd: { height: spacing.lg },
  bar: {
    borderTopWidth: 1,
    paddingTop: spacing.md,
    paddingHorizontal: spacing.lg,
    gap: spacing.md,
  },
  help: { ...typography.small, textAlign: 'center', marginTop: -spacing.xs },
});

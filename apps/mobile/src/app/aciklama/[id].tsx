// P-05 Açıklamayı düzenle (g5-paylasim-7; sözleşme 12.5). Üst bar: solda "Vazgeç", ortada başlık,
// sağda kalın "Kaydet" (yalnız metin değişince açık; boş bırakmak açıklamayı siler). Üstte 48'lik
// küçük resim + "11 °C, İş/Okul · 2 sa önce"; alan dolu ve odaklı.
// Hatalar: `BANNED_CONTENT` alanın altında; `SHARE_HIDDEN` kutusu ve "Kaydet" pasif; bağlantı yoksa
// alanın üstünde "Bağlantı yok."; diğerleri (404 dahil) API metniyle kutuda.
import {
  FIELD_LIMITS,
  codePointLength,
  normalizeMultilineText,
  type Share,
} from '@kombin/contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputInstance,
} from 'react-native';
import { ApiError } from '../../api/errors.ts';
import { MessageBox } from '../../components/MessageBox.tsx';
import { FieldMessage } from '../../components/TextField.tsx';
import { ShareImage } from '../../media/ShareImage.tsx';
import { StateBlock } from '../../outfit/StateBlock.tsx';
import { SHARE_KEYS, fetchShare, patchShareCaption } from '../../share/api.ts';
import { findShare, restartShareRefreshes, updateShareEverywhere } from '../../share/hooks.ts';
import { COMPOSE_TEXTS, EDIT_TEXTS as T, FEED_TEXTS, relativeTime } from '../../share/texts.ts';
import { useTheme } from '../../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../../theme/tokens.ts';
import { conditionsLabel } from '../../wear/texts.ts';

type SaveProblem =
  | { readonly kind: 'banned'; readonly text: string }
  | { readonly kind: 'hidden' }
  | { readonly kind: 'offline' }
  | { readonly kind: 'api'; readonly text: string };

const CAPTION_MAX = FIELD_LIMITS.caption.max;

export default function EditCaptionScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const id = typeof params.id === 'string' ? params.id : '';
  const client = useQueryClient();
  const router = useRouter();
  const { colors } = useTheme();
  const query = useQuery({
    queryKey: SHARE_KEYS.share(id),
    queryFn: ({ signal }) => fetchShare(id, signal),
  });
  const share = query.data ?? findShare(client, id);

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, [router]);

  if (!share) {
    return (
      <View style={[styles.screen, { backgroundColor: colors.bg }]}>
        <Bar title={T.title} onCancel={leave} onSave={null} saving={false} />
        {query.isError ? (
          <StateBlock icon="gozyok" title={FEED_TEXTS.notFound} testID="edit-missing" />
        ) : (
          <ActivityIndicator style={styles.loading} color={colors.textMuted} />
        )}
      </View>
    );
  }
  return <EditForm share={share} onDone={leave} />;
}

function Bar({
  title,
  onCancel,
  onSave,
  saving,
}: {
  title: string;
  onCancel: () => void;
  onSave: (() => void) | null;
  saving: boolean;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.bar}>
      <Pressable
        testID="edit-cancel"
        accessibilityRole="button"
        onPress={onCancel}
        style={styles.barButton}
      >
        <Text style={[styles.barText, { color: colors.primary }]}>{T.cancel}</Text>
      </Pressable>
      <Text
        accessibilityRole="header"
        numberOfLines={1}
        style={[styles.barTitle, { color: colors.text }]}
      >
        {title}
      </Text>
      <Pressable
        testID="edit-save"
        accessibilityRole="button"
        accessibilityLabel={saving ? T.saving : T.save}
        accessibilityState={{ disabled: onSave === null, busy: saving }}
        disabled={onSave === null || saving}
        onPress={onSave ?? undefined}
        style={[styles.barButton, styles.barRight]}
      >
        {saving ? (
          <ActivityIndicator color={colors.primary} />
        ) : (
          <Text
            style={[
              styles.barText,
              styles.bold,
              { color: onSave === null ? colors.textFaint : colors.primary },
            ]}
          >
            {T.save}
          </Text>
        )}
      </Pressable>
    </View>
  );
}

function EditForm({ share, onDone }: { share: Share; onDone: () => void }) {
  const client = useQueryClient();
  const { colors } = useTheme();
  const [text, setText] = useState(share.caption);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<SaveProblem | null>(null);
  const inputRef = useRef<TextInputInstance>(null);
  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, []);

  const normalized = normalizeMultilineText(text);
  const changed = normalized !== normalizeMultilineText(share.caption);
  const tooLong = codePointLength(normalized) > CAPTION_MAX;
  const hidden = problem?.kind === 'hidden';
  const canSave = changed && !tooLong && !hidden;

  const save = async () => {
    if (!canSave || saving) return;
    setSaving(true);
    setProblem(null);
    try {
      const updated = await patchShareCaption(share.id, normalized);
      updateShareEverywhere(client, share.id, (item) => ({ ...item, caption: updated.caption }));
      client.setQueryData(SHARE_KEYS.share(share.id), updated);
      restartShareRefreshes(client, share.id);
      setSaving(false);
      onDone();
    } catch (error) {
      setSaving(false);
      if (error instanceof ApiError) {
        if (error.code === 'BANNED_CONTENT') {
          setProblem({ kind: 'banned', text: error.message });
          inputRef.current?.focus();
        } else if (error.code === 'SHARE_HIDDEN') {
          setProblem({ kind: 'hidden' });
        } else {
          setProblem({ kind: 'api', text: error.message });
        }
      } else {
        setProblem({ kind: 'offline' });
      }
    }
  };

  const invalid = problem?.kind === 'banned' || tooLong;
  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <Bar
        title={T.title}
        onCancel={onDone}
        onSave={canSave ? () => void save() : null}
        saving={saving}
      />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.summary}>
          <View style={[styles.thumb, { backgroundColor: colors.surface2 }]}>
            {share.photo ? <ShareImage media={share.photo} size="small" own /> : null}
          </View>
          <Text style={[styles.small, styles.grow, { color: colors.textMuted }]}>
            {`${conditionsLabel(share.conditions, share.activity)} · ${relativeTime(share.createdAt)}`}
          </Text>
        </View>
        {problem?.kind === 'offline' ? (
          <View style={styles.box}>
            <MessageBox kind="err" icon="baglantiyok" text={T.offline} testID="edit-offline" />
          </View>
        ) : null}
        {problem?.kind === 'hidden' ? (
          <View style={styles.box}>
            <MessageBox kind="err" icon="uyari" text={T.hidden} testID="edit-hidden" />
          </View>
        ) : null}
        {problem?.kind === 'api' ? (
          <View style={styles.box}>
            <MessageBox kind="err" icon="uyari" text={problem.text} testID="edit-error" />
          </View>
        ) : null}
        <View style={styles.field}>
          <Text style={[styles.label, { color: colors.text }]}>{T.label}</Text>
          <View
            style={[
              styles.textArea,
              {
                backgroundColor: colors.surface,
                borderColor: invalid ? colors.danger : colors.primary,
                borderWidth: sizes.borderFocusWidth,
              },
            ]}
          >
            <TextInput
              ref={inputRef}
              testID="edit-caption"
              accessibilityLabel={T.label}
              value={text}
              onChangeText={(value) => {
                setText(value);
                if (problem?.kind === 'banned' || problem?.kind === 'offline') setProblem(null);
              }}
              editable={!saving}
              multiline
              placeholder={COMPOSE_TEXTS.captionPlaceholder}
              placeholderTextColor={colors.textFaint}
              textAlignVertical="top"
              style={[styles.input, { color: colors.text }]}
            />
          </View>
          <View style={styles.counterRow}>
            <View style={styles.grow}>
              {problem?.kind === 'banned' ? <FieldMessage text={problem.text} error /> : null}
              {problem?.kind !== 'banned' && tooLong ? (
                <FieldMessage text={COMPOSE_TEXTS.captionTooLong} error />
              ) : null}
            </View>
            <Text style={[styles.counter, { color: colors.textMuted }]} testID="edit-counter">
              {COMPOSE_TEXTS.counter(codePointLength(text), CAPTION_MAX)}
            </Text>
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  loading: { marginTop: spacing.xxl },
  bar: {
    minHeight: sizes.topBar,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: sizes.topBarPad,
  },
  barButton: {
    minWidth: 72,
    minHeight: sizes.minTouch,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
  },
  barRight: { alignItems: 'flex-end' },
  barText: { ...typography.body },
  bold: { fontWeight: '700' },
  barTitle: { ...typography.h3, flex: 1, textAlign: 'center' },
  content: { padding: spacing.lg },
  summary: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  thumb: { width: 48, height: 60, borderRadius: radius.sm, overflow: 'hidden' },
  small: { ...typography.small },
  grow: { flex: 1 },
  box: { marginTop: spacing.lg },
  field: { marginTop: spacing.lg, gap: sizes.fieldGap },
  label: { ...typography.small, fontWeight: '600' },
  textArea: { minHeight: 120, borderRadius: radius.md, paddingHorizontal: sizes.inputPadStart },
  input: { ...typography.body, flex: 1, paddingVertical: spacing.md },
  counterRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  counter: { ...typography.caption },
});

// G-06 Hızlı etiketleme (g3-gardirop-9/10; KOMBIN-GARDIROP-02, -05; sözleşme 8.3, 8.5).
// - Sıra modu (`/etiketleme`, G-01 kutusundan veya G-04 "Etiketlemeye başla"): etiket bekleyen ve
//   sunucuya ulaşmış parçalar (işleniyor dahil) yükleme sırasıyla; "3 / 30", "Kaydet ve sonraki",
//   "Atla", × yapılanlar kayıtlı kalarak çıkar. Sıra bitince özet; yükleme sürüyorsa yeni parçalar
//   geldikçe sıra uzar.
// - Tek parça (`/etiketleme?id=…`, G-08 "Düzenle"/"Etiketle"): başlık "Etiketleri düzenle", geri,
//   sayaç ve "Atla" yok, tek düğme "Kaydet" → G-08.
import type { UpdateWardrobeItemRequest, WardrobeItem } from '@kombin/contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { Button } from '../components/Button.tsx';
import { Icon } from '../components/Icon.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { TopBar } from '../components/TopBar.tsx';
import { useTheme } from '../theme/theme.ts';
import { radius, spacing, typography } from '../theme/tokens.ts';
import { useUploadQueue } from '../upload/queue.ts';
import { summarize } from '../upload/selectors.ts';
import { TagForm } from '../wardrobe/TagForm.tsx';
import { WARDROBE_KEYS, fetchUntaggedItems, updateItem } from '../wardrobe/api.ts';
import { errorText, isNotFound } from '../wardrobe/errorText.ts';
import { applyItemUpdate, useWardrobeItem } from '../wardrobe/hooks.ts';
import {
  EMPTY_SESSION,
  afterGone,
  afterSave,
  afterSkip,
  currentId,
  isFinished,
  mergeIncoming,
  restartSkipped,
} from '../wardrobe/taggingSession.ts';
import { DETAIL_TEXTS, TAGGING_TEXTS as T, WARDROBE_TEXTS } from '../wardrobe/texts.ts';

const POLL_MS = 5_000;

export default function TaggingScreen() {
  const params = useLocalSearchParams<{ id?: string }>();
  const id = typeof params.id === 'string' && params.id.length > 0 ? params.id : null;
  return id ? <SingleTagging id={id} /> : <QueueTagging />;
}

function useLeave() {
  const router = useRouter();
  return useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/gardirop');
  }, [router]);
}

/** Kaydetme: 8.5 PATCH; önbellek güncellenir. `404` = parça artık yok. */
function useSave() {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = useCallback(
    async (
      itemId: string,
      changes: UpdateWardrobeItemRequest,
    ): Promise<'saved' | 'gone' | 'failed'> => {
      setBusy(true);
      setError(null);
      try {
        const item = await updateItem(itemId, changes);
        applyItemUpdate(client, item);
        return 'saved';
      } catch (err) {
        if (isNotFound(err)) return 'gone';
        setError(errorText(err));
        return 'failed';
      } finally {
        setBusy(false);
      }
    },
    [client],
  );
  return { busy, error, setError, save };
}

// ---------- Sıra modu ----------

function QueueTagging() {
  const { colors } = useTheme();
  const leave = useLeave();
  const queue = useUploadQueue();
  const summary = summarize(queue);
  const uploading = summary.active || queue.entries.some((entry) => entry.state === 'sent');

  const [session, setSession] = useState(EMPTY_SESSION);
  const [items, setItems] = useState<ReadonlyMap<string, WardrobeItem>>(() => new Map());
  const { busy, error, setError, save } = useSave();

  const finished = isFinished(session);
  const current = currentId(session);
  const currentItem = current ? items.get(current) : undefined;
  const waitingMore = finished && uploading;
  const list = useQuery({
    queryKey: WARDROBE_KEYS.untagged,
    queryFn: ({ signal }) => fetchUntaggedItems(signal),
    refetchInterval: waitingMore || currentItem?.status === 'PROCESSING' ? POLL_MS : false,
  });

  useEffect(() => {
    const data = list.data;
    if (!data) return;
    setItems((previous) => {
      const next = new Map(previous);
      for (const item of data) next.set(item.id, item);
      return next;
    });
    setSession((previous) =>
      mergeIncoming(
        previous,
        data.map((item) => item.id),
      ),
    );
  }, [list.data]);

  const progress =
    !finished && session.order.length > 0
      ? T.progress(session.index + 1, session.order.length)
      : null;

  let body;
  if (list.isPending) {
    body = (
      <View style={styles.center} testID="tagging-loading">
        <ActivityIndicator color={colors.textMuted} />
      </View>
    );
  } else if (list.isError && session.order.length === 0) {
    body = (
      <View style={styles.padded}>
        <MessageBox kind="err" icon="uyari" text={errorText(list.error)} testID="tagging-error">
          <Button label={WARDROBE_TEXTS.retry} variant="text" onPress={() => void list.refetch()} />
        </MessageBox>
      </View>
    );
  } else if (currentItem) {
    body = (
      <TagForm
        key={currentItem.id}
        item={currentItem}
        mode="queue"
        busy={busy}
        error={error}
        onSkip={() => {
          setError(null);
          setSession(afterSkip);
        }}
        onSave={(changes) => {
          void save(currentItem.id, changes).then((result) => {
            if (result === 'saved') setSession(afterSave);
            else if (result === 'gone') setSession(afterGone);
          });
        }}
      />
    );
  } else if (waitingMore) {
    body = (
      <View style={styles.center} testID="tagging-waiting">
        <ActivityIndicator color={colors.primary} />
        <Text style={[styles.body, { color: colors.textMuted }]}>{T.waitingMore}</Text>
      </View>
    );
  } else if (session.tagged === 0 && session.skipped.length === 0) {
    body = (
      <View style={styles.center} testID="tagging-nothing">
        <View style={[styles.circle, { backgroundColor: colors.surface2 }]}>
          <Icon name="etiket" color={colors.textMuted} size={40} />
        </View>
        <Text style={[styles.title, { color: colors.text }]}>{T.nothingToTag}</Text>
        <Button label={T.backToWardrobe} variant="secondary" onPress={leave} />
      </View>
    );
  } else {
    body = (
      <View style={styles.center} testID="tagging-done">
        <View style={[styles.circle, { backgroundColor: colors.successSoft }]}>
          <Icon name="onay" color={colors.successStrong} size={40} />
        </View>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
          {T.doneTitle}
        </Text>
        <Text style={[styles.body, { color: colors.textMuted }]}>
          {session.skipped.length > 0
            ? `${T.doneTagged(session.tagged)} ${T.doneSkipped(session.skipped.length)}`
            : T.doneTagged(session.tagged)}
        </Text>
        <View style={styles.actions}>
          <Button label={T.backToWardrobe} variant="secondary" small onPress={leave} />
          {session.skipped.length > 0 ? (
            <Button
              label={T.tagSkipped}
              small
              onPress={() => setSession(restartSkipped)}
              testID="tag-skipped"
            />
          ) : null}
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <TopBar
        title={T.title}
        onBack={leave}
        closeIcon
        right={
          <View style={styles.progressSlot}>
            {progress ? (
              <Text style={[styles.progress, { color: colors.textMuted }]} testID="tag-progress">
                {progress}
              </Text>
            ) : null}
          </View>
        }
      />
      {body}
    </View>
  );
}

// ---------- Tek parça ----------

function SingleTagging({ id }: { id: string }) {
  const { colors } = useTheme();
  const leave = useLeave();
  const query = useWardrobeItem(id);
  const item = query.data;
  const { busy, error, save } = useSave();
  const [gone, setGone] = useState(false);
  const notFound = gone || (query.isError && isNotFound(query.error)) || item?.status === 'FAILED';

  const content = useMemo(() => {
    if (notFound) {
      return (
        <View style={styles.center} testID="tagging-not-found">
          <Text style={[styles.body, { color: colors.textMuted }]}>{DETAIL_TEXTS.notFound}</Text>
          <Button label={DETAIL_TEXTS.backToWardrobe} variant="secondary" onPress={leave} />
        </View>
      );
    }
    if (!item) {
      return query.isError ? (
        <View style={styles.padded}>
          <MessageBox kind="err" icon="uyari" text={errorText(query.error)}>
            <Button
              label={WARDROBE_TEXTS.retry}
              variant="text"
              onPress={() => void query.refetch()}
            />
          </MessageBox>
        </View>
      ) : (
        <View style={styles.center}>
          <ActivityIndicator color={colors.textMuted} />
        </View>
      );
    }
    return (
      <TagForm
        key={item.id}
        item={item}
        mode="single"
        busy={busy}
        error={error}
        onSave={(changes) => {
          void save(item.id, changes).then((result) => {
            if (result === 'saved') leave();
            else if (result === 'gone') setGone(true);
          });
        }}
      />
    );
  }, [notFound, item, query, busy, error, save, leave, colors]);

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <TopBar title={T.editTitle} onBack={leave} />
      {content}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  padded: { padding: spacing.lg },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.xxl,
  },
  circle: {
    width: 88,
    height: 88,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { ...typography.h2, textAlign: 'center' },
  body: { ...typography.body, textAlign: 'center' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: spacing.sm },
  progressSlot: { minWidth: 44, alignItems: 'flex-end', paddingRight: spacing.sm },
  progress: { ...typography.small, fontWeight: '600' },
});

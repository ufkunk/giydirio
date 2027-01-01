// G-04 Yükleme ve G-05 Galeri izni (g3-gardirop-6/7/8; requirements KOMBIN-GARDIROP-01, sözleşme
// 8.1/8.2/8.8). Üç hâl:
// - Galeri izni yok (G-05): açıklama + "Ayarları aç" (uygulamaya dönünce seçici yeniden açılır).
// - Ön denetim (G-04): 50 sınırı, "Gardırobunda zaten var" (Ekleme / Yine de ekle), eklenmeyenler,
//   kota yetmezse "Gardırobun dolu" ile ayrılanlar; "N fotoğrafı yükle". × hiçbirini yüklemez.
// - Kuyruk (G-04): "12 / 30 yüklendi", çekim ipucu, kuyruğu durduran kutular, Sürüyor / Yüklenemedi /
//   Eklenmedi bölümleri, "Etiketlemeye başla". Geri: kuyruk arka planda sürer, şerit görünür.
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AppState, Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '../components/Button.tsx';
import { Icon } from '../components/Icon.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { TopBar } from '../components/TopBar.tsx';
import { useIsOnline } from '../network/online.ts';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import { Intake, intake, useIntake, type IntakeState } from '../upload/intake.ts';
import { uploadQueue, useUploadQueue } from '../upload/queue.ts';
import { DuplicateChoice, QueueRow, RetryIconButton } from '../upload/QueueRow.tsx';
import { reopenText, summarize } from '../upload/selectors.ts';
import type { QueueData, QueueEntry, RejectedEntry } from '../upload/types.ts';
import { UPLOAD_TEXTS as T, WARDROBE_TEXTS } from '../wardrobe/texts.ts';

/** Uzun listelerde ilk birkaç satır gösterilir, kalanı "⋯ n fotoğraf daha" (maket). */
const COLLAPSED_ROWS = 2;
/** "Sürüyor" bölümünde gösterilen sıradaki satır sayısı; kalanı "n fotoğraf sırada". */
const SHOWN_QUEUED = 1;

export default function UploadScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const state = useIntake();

  // Ekrandan herhangi bir yolla çıkılırsa (geri hareketi, Android geri tuşu) ön denetim iptal olur.
  useEffect(() => () => intake.cancel(), []);

  const leave = useCallback(() => {
    intake.cancel();
    if (router.canGoBack()) router.back();
    else router.replace('/gardirop');
  }, [router]);

  const queueMode = state.kind === 'idle';
  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <TopBar
        title={queueMode ? T.title : T.addTitle}
        onBack={leave}
        closeIcon={state.kind === 'precheck'}
      />
      {state.kind === 'denied' ? <PermissionView onCancel={leave} /> : null}
      {state.kind === 'preparing' ? <PreparingView /> : null}
      {state.kind === 'precheck' ? <PrecheckView state={state} /> : null}
      {queueMode ? <QueueView /> : null}
    </View>
  );
}

// ---------- G-05 ----------

function PermissionView({ onCancel }: { onCancel: () => void }) {
  const { colors } = useTheme();
  const [waitingReturn, setWaitingReturn] = useState(false);

  useEffect(() => {
    if (!waitingReturn) return;
    // Ayarlardan dönünce izin yeniden denetlenir: seçici yeniden açılır (izin yine yoksa G-05 kalır).
    const subscription = AppState.addEventListener('change', (status) => {
      if (status !== 'active') return;
      setWaitingReturn(false);
      void intake.start();
    });
    return () => subscription.remove();
  }, [waitingReturn]);

  return (
    <View style={styles.center} testID="upload-permission">
      <View style={[styles.emptyCircle, { backgroundColor: colors.surface2 }]}>
        <Icon name="galeri" color={colors.textMuted} size={40} />
      </View>
      <Text accessibilityRole="header" style={[styles.emptyTitle, { color: colors.text }]}>
        {T.permissionTitle}
      </Text>
      <Text style={[styles.emptyBody, { color: colors.textMuted }]}>{T.permissionBody}</Text>
      <Button
        label={T.openSettings}
        onPress={() => {
          setWaitingReturn(true);
          void Linking.openSettings().catch(() => setWaitingReturn(false));
        }}
        testID="open-settings"
      />
      <Button label={T.cancel} variant="text" onPress={onCancel} />
    </View>
  );
}

function PreparingView() {
  const { colors } = useTheme();
  return (
    <View style={styles.center} testID="upload-preparing">
      <Icon name="yukle" color={colors.primary} size={40} />
      <Text style={[styles.emptyBody, { color: colors.textMuted }]}>{T.preparing}</Text>
    </View>
  );
}

// ---------- Ön denetim ----------

function PrecheckView({ state }: { state: Extract<IntakeState, { kind: 'precheck' }> }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [added, setAdded] = useState<ReadonlySet<string>>(() => new Set());
  const plan = useMemo(() => Intake.plan(state, added), [state, added]);
  const duplicates = state.photos.filter((photo) => state.duplicateIds.includes(photo.id));

  return (
    <>
      <ScrollView contentContainerStyle={styles.content} testID="upload-precheck">
        {state.batchLimit ? <MessageBox kind="info" icon="bilgi" text={T.batchLimit} /> : null}
        {plan.full.length > 0 ? (
          <MessageBox
            kind="warn"
            icon="uyari"
            text={`${T.wardrobeFull}\n${T.notAdded(plan.full.length)}`}
            testID="precheck-full"
          />
        ) : null}
        {duplicates.length > 0 ? (
          <Section title={T.sectionDuplicates(duplicates.length)}>
            {duplicates.map((photo) => (
              <QueueRow
                key={photo.id}
                fileName={photo.fileName}
                fileUri={photo.fileUri}
                status={T.duplicate}
                footer={
                  <DuplicateChoice
                    value={added.has(photo.id) ? 'add' : 'skip'}
                    testID={`dup-${photo.id}`}
                    onChange={(value) =>
                      setAdded((current) => {
                        const next = new Set(current);
                        if (value === 'add') next.add(photo.id);
                        else next.delete(photo.id);
                        return next;
                      })
                    }
                  />
                }
              />
            ))}
          </Section>
        ) : null}
        <RejectedSection entries={state.rejected} />
        {plan.full.length > 0 ? (
          <Section title={T.sectionFull(plan.full.length)}>
            <Collapsed
              items={plan.full}
              render={(photo) => (
                <QueueRow
                  key={photo.id}
                  fileName={photo.fileName}
                  fileUri={photo.fileUri}
                  status={T.full}
                  tone="muted"
                />
              )}
            />
          </Section>
        ) : null}
      </ScrollView>
      <View
        style={[
          styles.footer,
          { borderTopColor: colors.border, paddingBottom: insets.bottom + spacing.md },
        ]}
      >
        <Text style={[styles.footerText, { color: colors.textMuted }]} testID="precheck-count">
          {T.willUpload(plan.upload.length, state.selected)}
        </Text>
        <Button
          label={T.uploadN(plan.upload.length)}
          disabled={plan.upload.length === 0}
          onPress={() => intake.confirm(added)}
          testID="precheck-confirm"
        />
      </View>
    </>
  );
}

// ---------- Kuyruk ----------

function QueueView() {
  const router = useRouter();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const online = useIsOnline();
  const data = useUploadQueue();
  const summary = summarize(data);
  const availability = uploadQueue.retryAvailability();
  const [removeErrors, setRemoveErrors] = useState<ReadonlyMap<string, string>>(() => new Map());

  // Ekran açıldı: "Yükleme bitti · n yüklenemedi" şeridi kalkar. Çıkınca 50 sınırı kutusu kapanır.
  useFocusEffect(
    useCallback(() => {
      uploadQueue.markSeen();
      return () => uploadQueue.dismissBatchNotice();
    }, []),
  );
  useEffect(() => {
    if (data.unseenFailures) uploadQueue.markSeen();
  }, [data.unseenFailures]);

  const remove = useCallback(async (entry: QueueEntry) => {
    const result = await uploadQueue.remove(entry.id);
    setRemoveErrors((current) => {
      const next = new Map(current);
      if (result === 'removed') next.delete(entry.id);
      // Bağlantı yoksa "Bağlantı yok.", sunucu hatasında genel metin (Kugisaki M3a K-3).
      else next.set(entry.id, result === 'offline' ? T.offline : WARDROBE_TEXTS.error);
      return next;
    });
  }, []);

  const empty =
    data.entries.length === 0 &&
    data.rejected.length === 0 &&
    data.fullRejected.length === 0 &&
    data.progress.total === 0;
  if (empty) {
    return (
      <View style={styles.center} testID="upload-empty">
        <Icon name="yukle" color={colors.textMuted} size={40} />
        <Text style={[styles.emptyBody, { color: colors.textMuted }]}>{T.emptyQueue}</Text>
      </View>
    );
  }

  const fullFailed = summary.failed.filter((entry) => entry.failure === 'full').length;
  const queuedShown = summary.queued.slice(0, SHOWN_QUEUED);
  const queuedHidden = summary.queued.length - queuedShown.length;
  const done = !summary.active && summary.duplicates.length === 0;

  return (
    <>
      <ScrollView contentContainerStyle={styles.content} testID="upload-queue">
        {data.batchLimitNotice ? (
          <MessageBox kind="info" icon="bilgi" text={T.batchLimit} testID="batch-limit" />
        ) : null}
        <SummaryCard data={data} done={done} />
        <View style={styles.hint}>
          <Icon name="kamera" color={colors.textMuted} size={sizes.iconInline} />
          <Text style={[styles.hintText, { color: colors.textMuted }]}>{T.hint}</Text>
        </View>
        <StopBox
          data={data}
          fullFailed={fullFailed}
          limitActive={availability.reason === 'limit'}
        />
        {!online && summary.active ? (
          <MessageBox
            kind="info"
            icon="baglantiyok"
            text={T.waitingConnection}
            testID="waiting-connection"
          />
        ) : null}

        {summary.duplicates.length > 0 ? <QueueDuplicates entries={summary.duplicates} /> : null}

        <RejectedSection entries={data.rejected} />

        {summary.running.length + summary.queued.length > 0 ? (
          <Section title={T.sectionRunning}>
            {summary.running.map((entry) => (
              <QueueRow
                key={entry.id}
                testID={`row-${entry.id}`}
                fileName={entry.fileName}
                fileUri={entry.fileUri}
                {...runningStatus(entry)}
              />
            ))}
            {queuedShown.map((entry) => (
              <QueueRow
                key={entry.id}
                testID={`row-${entry.id}`}
                fileName={entry.fileName}
                fileUri={entry.fileUri}
                status={
                  online || entry.duplicateChecked ? T.queued : `${T.duplicatePending} ${T.queued}`
                }
                tone="muted"
              />
            ))}
            {queuedHidden > 0 ? (
              <Text style={[styles.more, { color: colors.textMuted }]}>
                {T.moreQueued(queuedHidden)}
              </Text>
            ) : null}
          </Section>
        ) : null}

        {summary.failed.length > 0 ? (
          <Section
            title={T.sectionFailed(summary.failed.length)}
            action={
              <Button
                label={T.retryAll}
                variant="text"
                disabled={!availability.enabled}
                onPress={() => void uploadQueue.retryAll()}
                testID="retry-all"
              />
            }
          >
            {!availability.enabled ? (
              <View style={styles.reason} testID="retry-reason">
                <Icon name="saat" color={colors.textMuted} size={sizes.iconInline} />
                <Text style={[styles.hintText, { color: colors.textMuted }]}>
                  {availability.reason === 'limit' && availability.reopenAt !== null
                    ? reopenText(availability.reopenAt, Date.now())
                    : T.fullReason}
                </Text>
              </View>
            ) : null}
            {summary.failed.map((entry) => {
              const hasFile = uploadQueue.hasLocalFile(entry);
              return (
                <QueueRow
                  key={entry.id}
                  testID={`row-${entry.id}`}
                  fileName={entry.fileName}
                  fileUri={hasFile ? entry.fileUri : null}
                  status={
                    !hasFile ? T.failedNoFile : entry.failure === 'full' ? T.full : T.failedRetry
                  }
                  tone="danger"
                  actions={
                    <>
                      {hasFile ? (
                        <RetryIconButton
                          disabled={!availability.enabled}
                          onPress={() => void uploadQueue.retry(entry.id)}
                          testID={`retry-${entry.id}`}
                        />
                      ) : null}
                      <Button
                        label={T.remove}
                        variant="text"
                        onPress={() => void remove(entry)}
                        testID={`remove-${entry.id}`}
                      />
                    </>
                  }
                  footer={
                    removeErrors.has(entry.id) ? (
                      <MessageBox
                        kind="err"
                        icon={removeErrors.get(entry.id) === T.offline ? 'baglantiyok' : 'uyari'}
                        text={removeErrors.get(entry.id) ?? WARDROBE_TEXTS.error}
                        testID={`remove-error-${entry.id}`}
                      >
                        <Button label={T.retry} variant="text" onPress={() => void remove(entry)} />
                      </MessageBox>
                    ) : undefined
                  }
                />
              );
            })}
          </Section>
        ) : null}

        {data.fullRejected.length > 0 ? (
          <Section title={T.sectionFull(data.fullRejected.length)}>
            <Collapsed
              items={data.fullRejected}
              render={(entry) => (
                <QueueRow
                  key={entry.id}
                  fileName={entry.fileName}
                  fileUri={null}
                  status={T.full}
                  tone="muted"
                />
              )}
            />
          </Section>
        ) : null}
      </ScrollView>
      {data.progress.uploaded > 0 ? (
        <View
          style={[
            styles.footer,
            { borderTopColor: colors.border, paddingBottom: insets.bottom + spacing.md },
          ]}
        >
          <Button
            label={T.startTagging}
            onPress={() => router.push('/etiketleme?kaynak=yukleme')}
            testID="start-tagging"
          />
        </View>
      ) : null}
    </>
  );
}

function runningStatus(entry: QueueEntry): {
  status: string;
  tone: 'normal' | 'info';
  statusIcon?: 'saat';
  progress?: boolean;
} {
  if (entry.state === 'waiting') {
    return {
      status: entry.waitReason === 'rate' ? T.rateLimited : T.processingLimit,
      tone: 'info',
      statusIcon: 'saat',
    };
  }
  return { status: T.uploading, tone: 'normal', progress: true };
}

function SummaryCard({ data, done }: { data: QueueData; done: boolean }) {
  const { colors } = useTheme();
  const summary = summarize(data);
  const ratio = summary.total > 0 ? Math.min(1, summary.uploaded / summary.total) : 0;
  return (
    <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <View style={styles.cardRow}>
        {done && summary.failed.length === 0 ? (
          <Icon name="onay" color={colors.success} size={sizes.iconSmall} />
        ) : null}
        <Text style={[styles.cardTitle, { color: colors.text }]} testID="upload-progress">
          {T.uploaded(summary.uploaded, summary.total)}
        </Text>
        {summary.failed.length > 0 ? (
          <View style={[styles.badge, { backgroundColor: colors.dangerSoft }]}>
            <Icon name="uyari" color={colors.dangerStrong} size={14} />
            <Text style={[styles.badgeText, { color: colors.dangerStrong }]}>
              {T.failedCount(summary.failed.length)}
            </Text>
          </View>
        ) : null}
        {data.rejected.length > 0 ? (
          <View style={[styles.badge, { backgroundColor: colors.surface2 }]}>
            <Icon name="bilgi" color={colors.textMuted} size={14} />
            <Text style={[styles.badgeText, { color: colors.textMuted }]}>
              {T.rejectedCount(data.rejected.length)}
            </Text>
          </View>
        ) : null}
      </View>
      <View style={[styles.track, { backgroundColor: colors.surface3 }]}>
        <View style={[styles.bar, { width: `${ratio * 100}%`, backgroundColor: colors.primary }]} />
      </View>
    </View>
  );
}

function StopBox({
  data,
  fullFailed,
  limitActive,
}: {
  data: QueueData;
  fullFailed: number;
  limitActive: boolean;
}) {
  const stop = data.stop;
  if (stop?.code === 'UPLOAD_FAILURE_LIMIT' && limitActive) {
    return <MessageBox kind="err" icon="uyari" text={T.failureLimit} testID="stop-failure-limit" />;
  }
  if (stop?.code === 'UPLOADS_PAUSED') {
    return <MessageBox kind="warn" icon="uyari" text={T.paused} testID="stop-paused" />;
  }
  if (stop?.code === 'WARDROBE_FULL') {
    return (
      <MessageBox
        kind="warn"
        icon="uyari"
        text={`${T.wardrobeFull}\n${T.notAdded(fullFailed)}`}
        testID="stop-full"
      />
    );
  }
  return null;
}

/** Bağlantısız seçimin kopya denetimi eşleşti: kararlar "Devam et" ile uygulanır. */
function QueueDuplicates({ entries }: { entries: readonly QueueEntry[] }) {
  const [added, setAdded] = useState<ReadonlySet<string>>(() => new Set());
  return (
    <Section title={T.sectionDuplicates(entries.length)}>
      {entries.map((entry) => (
        <QueueRow
          key={entry.id}
          fileName={entry.fileName}
          fileUri={entry.fileUri}
          status={T.duplicate}
          footer={
            <DuplicateChoice
              value={added.has(entry.id) ? 'add' : 'skip'}
              testID={`dup-${entry.id}`}
              onChange={(value) =>
                setAdded((current) => {
                  const next = new Set(current);
                  if (value === 'add') next.add(entry.id);
                  else next.delete(entry.id);
                  return next;
                })
              }
            />
          }
        />
      ))}
      <Button
        label={T.continue}
        variant="secondary"
        onPress={() =>
          uploadQueue.resolveDuplicates(
            Object.fromEntries(
              entries.map((entry) => [entry.id, added.has(entry.id) ? 'add' : 'skip'] as const),
            ),
          )
        }
        testID="duplicates-continue"
      />
    </Section>
  );
}

function RejectedSection({ entries }: { entries: readonly RejectedEntry[] }) {
  if (entries.length === 0) return null;
  return (
    <Section title={T.sectionRejected(entries.length)}>
      {entries.map((entry) => (
        <QueueRow
          key={entry.id}
          testID={`rejected-${entry.id}`}
          fileName={entry.fileName}
          fileUri={null}
          status={entry.reason}
          tone="muted"
        />
      ))}
    </Section>
  );
}

function Collapsed<Item>({
  items,
  render,
}: {
  items: readonly Item[];
  render: (item: Item) => ReactNode;
}) {
  const { colors } = useTheme();
  const shown = items.slice(0, COLLAPSED_ROWS);
  const hidden = items.length - shown.length;
  return (
    <>
      {shown.map(render)}
      {hidden > 0 ? (
        <Text style={[styles.more, { color: colors.textMuted }]}>{T.moreFiles(hidden)}</Text>
      ) : null}
    </>
  );
}

function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Text accessibilityRole="header" style={[styles.sectionTitle, { color: colors.textMuted }]}>
          {title.toLocaleUpperCase('tr')}
        </Text>
        {action}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { padding: spacing.lg, gap: spacing.lg },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.xxl,
  },
  emptyCircle: {
    width: 88,
    height: 88,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyTitle: { ...typography.h2, textAlign: 'center' },
  emptyBody: { ...typography.body, textAlign: 'center' },
  footer: {
    borderTopWidth: 1,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    gap: spacing.sm,
  },
  footerText: { ...typography.small, textAlign: 'center' },
  card: { borderWidth: 1, borderRadius: radius.md, padding: spacing.lg, gap: spacing.md },
  cardRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.sm },
  cardTitle: { ...typography.h3 },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderRadius: radius.sm,
    paddingHorizontal: 6,
    minHeight: 24,
  },
  badgeText: { ...typography.caption, fontWeight: '600' },
  track: { height: 6, borderRadius: radius.full, overflow: 'hidden' },
  bar: { height: 6 },
  hint: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  hintText: { ...typography.caption, flex: 1 },
  reason: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  section: { gap: spacing.xs },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: sizes.minTouch,
  },
  sectionTitle: { ...typography.label },
  more: { ...typography.caption, paddingVertical: spacing.sm },
});

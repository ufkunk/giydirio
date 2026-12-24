// G-08 Parça ayrıntısı (g3-gardirop-11/14; KOMBIN-GARDIROP-02..05; sözleşme 8.4, 8.5, 8.8).
// - Büyük görüntü = kullanılan görünüm; kirli parçada soluk + "Kirli" rozeti, temizlenirken yazılı rozet.
// - "Orijinal fotoğrafı kullan" / "Temizlenmiş hâlini kullan": M3a'da yalnız parça hazır ve kesik
//   görüntü varken (itemState.viewChoice); onaysız, iyimser, başarısızsa geri döner + "Bağlantı yok."
// - Kirli anahtarı: tek dokunuş, hemen kaydedilir (8.5 `isDirty`); başarısızsa geri döner + kutu.
// - Etiketler salt okunur; "Düzenle"/"Etiketle" → G-06 tek parça.
// - ⋯ Sil (hazır ve işleniyor parçada) + onay; işleniyor parçada paylaşım cümlesiz kısa onay.
// - Yüklenemedi: anahtar, etiketler ve ⋯ gizli; "Tekrar dene" (fotoğraf telefondaysa) + onaysız
//   "Kaldır" (204/404 başarı). Parça yoksa "Bulunamadı." + "Gardıroba dön".
import type { ItemView, UpdateWardrobeItemRequest, WardrobeItem } from '@kombin/contract';
import {
  ACTIVITY_LABELS_TR,
  ITEM_CATEGORY_LABELS_TR,
  ITEM_COLOR_LABELS_TR,
  SEASON_LABELS_TR,
} from '@kombin/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomSheet } from '../../components/BottomSheet.tsx';
import { Button } from '../../components/Button.tsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { Icon } from '../../components/Icon.tsx';
import { MessageBox } from '../../components/MessageBox.tsx';
import { IconButton, TopBar } from '../../components/TopBar.tsx';
import { useTheme } from '../../theme/theme.ts';
import { sizes, spacing, typography } from '../../theme/tokens.ts';
import { uploadQueue, useUploadQueue } from '../../upload/queue.ts';
import { reopenText } from '../../upload/selectors.ts';
import { ItemPhoto } from '../../wardrobe/ItemPhoto.tsx';
import { deleteItem, updateItem } from '../../wardrobe/api.ts';
import { errorText, isNotFound } from '../../wardrobe/errorText.ts';
import { failedModeOf, removeFailed, retryFailed } from '../../wardrobe/failedItem.ts';
import { setFlash } from '../../wardrobe/flash.ts';
import { applyItemUpdate, removeItemFromCache, useWardrobeItem } from '../../wardrobe/hooks.ts';
import { cleanupFailed, viewChoice } from '../../wardrobe/itemState.ts';
import { DETAIL_TEXTS as T } from '../../wardrobe/texts.ts';

type PendingWrite = { kind: 'dirty'; value: boolean } | { kind: 'view'; value: ItemView };

/** İyimser görünüm: seçilen görünüm hemen gösterilir (sözleşme 8.5 "İstemci"). */
function withView(item: WardrobeItem, view: ItemView | null): WardrobeItem {
  if (view === null) return item;
  return {
    ...item,
    preferredView: view,
    activeView: view === 'CUTOUT' && item.cutout ? 'CUTOUT' : 'ORIGINAL',
  };
}

export default function ItemDetailScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const id = typeof params.id === 'string' ? params.id : '';
  const router = useRouter();
  const client = useQueryClient();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const query = useWardrobeItem(id);
  useUploadQueue(); // Kuyruk değişince (yeniden deneme açıldı, satır kalktı) düğmeler yenilenir.

  const [gone, setGone] = useState(false);
  const [dirtyOverride, setDirtyOverride] = useState<boolean | null>(null);
  const [viewOverride, setViewOverride] = useState<ItemView | null>(null);
  const [writeError, setWriteError] = useState<{ write: PendingWrite; text: string } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/gardirop');
  }, [router]);

  const write = useCallback(
    async (pending: PendingWrite) => {
      const changes: UpdateWardrobeItemRequest =
        pending.kind === 'dirty' ? { isDirty: pending.value } : { preferredView: pending.value };
      if (pending.kind === 'dirty') setDirtyOverride(pending.value);
      else setViewOverride(pending.value);
      setWriteError(null);
      try {
        const item = await updateItem(id, changes);
        applyItemUpdate(client, item);
      } catch (error) {
        if (isNotFound(error)) setGone(true);
        else setWriteError({ write: pending, text: errorText(error) });
      } finally {
        // Başarıda sunucu yanıtı, başarısızlıkta eski hâl gösterilir.
        if (pending.kind === 'dirty') setDirtyOverride(null);
        else setViewOverride(null);
      }
    },
    [client, id],
  );

  const confirmDelete = useCallback(async () => {
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteItem(id);
    } catch (error) {
      if (!isNotFound(error)) {
        setDeleteError(errorText(error));
        setDeleting(false);
        return;
      }
    }
    setDeleting(false);
    setConfirmOpen(false);
    removeItemFromCache(client, id);
    setFlash(T.deleted);
    leave();
  }, [client, id, leave]);

  const raw = query.data;
  const notFound = gone || (query.isError && isNotFound(query.error));
  const item = raw ? withView(raw, viewOverride) : undefined;
  const canDelete = item !== undefined && item.status !== 'FAILED' && !notFound;

  let content;
  if (notFound) {
    content = (
      <View style={styles.center} testID="detail-not-found">
        <Text style={[styles.body, { color: colors.textMuted }]}>{T.notFound}</Text>
        <Button label={T.backToWardrobe} variant="secondary" onPress={leave} />
      </View>
    );
  } else if (!item) {
    content = query.isError ? (
      <View style={styles.padded}>
        <MessageBox kind="err" icon="uyari" text={errorText(query.error)} testID="detail-error">
          <Button label={T.retry} variant="text" onPress={() => void query.refetch()} />
        </MessageBox>
      </View>
    ) : (
      <View style={styles.center} testID="detail-loading">
        <ActivityIndicator color={colors.textMuted} />
      </View>
    );
  } else if (item.status === 'FAILED') {
    content = (
      <ScrollView contentContainerStyle={styles.content}>
        <FailedPanel
          item={item}
          error={removeError}
          onRetry={() => {
            if (retryFailed(uploadQueue, item)) leave();
          }}
          onRemove={() => {
            setRemoveError(null);
            void removeFailed(uploadQueue, item).then((result) => {
              if (result === 'removed') {
                removeItemFromCache(client, item.id);
                leave();
              } else {
                setRemoveError(result === 'offline' ? T.offline : errorText(null));
              }
            });
          }}
        />
      </ScrollView>
    );
  } else {
    const isDirty = dirtyOverride ?? item.isDirty;
    const shownItem = { ...item, isDirty };
    const choice = viewChoice(item);
    const viewError = writeError?.write.kind === 'view' ? writeError : null;
    const dirtyError = writeError?.write.kind === 'dirty' ? writeError : null;
    content = (
      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xl }]}
        testID="detail"
      >
        <ItemPhoto item={shownItem} showDirty />

        {choice ? (
          <View style={styles.block}>
            <Button
              label={choice.action === 'ORIGINAL' ? T.useOriginal : T.useCutout}
              variant="secondary"
              small
              icon="galeri"
              disabled={choice.action === 'CUTOUT' && !choice.enabled}
              onPress={() => void write({ kind: 'view', value: choice.action })}
              testID="view-choice"
            />
            {choice.action === 'CUTOUT' ? (
              <Text style={[styles.note, { color: colors.textMuted }]}>{T.avatarCard}</Text>
            ) : null}
            {viewError ? (
              <MessageBox kind="err" icon="baglantiyok" text={viewError.text} testID="view-error">
                <Button
                  label={T.retry}
                  variant="text"
                  onPress={() => void write(viewError.write)}
                />
              </MessageBox>
            ) : null}
          </View>
        ) : null}

        {cleanupFailed(item) ? (
          <MessageBox kind="info" icon="bilgi" text={T.cleanupFailed} testID="cleanup-failed" />
        ) : null}

        <View style={styles.block}>
          <View style={styles.switchRow}>
            <View style={styles.fill}>
              <Text style={[styles.switchLabel, { color: colors.text }]}>{T.dirtyLabel}</Text>
              <Text style={[styles.note, { color: colors.textMuted }]} testID="dirty-state">
                {isDirty ? T.nowDirty : T.nowClean}
              </Text>
            </View>
            <Switch
              testID="dirty-switch"
              accessibilityLabel={T.dirtyLabel}
              value={isDirty}
              onValueChange={(value) => void write({ kind: 'dirty', value })}
              trackColor={{ false: colors.surface3, true: colors.primary }}
              thumbColor={colors.surface}
              ios_backgroundColor={colors.surface3}
            />
          </View>
          {dirtyError ? (
            <MessageBox kind="err" icon="baglantiyok" text={dirtyError.text} testID="dirty-error">
              <Button label={T.retry} variant="text" onPress={() => void write(dirtyError.write)} />
            </MessageBox>
          ) : null}
        </View>

        {!item.isTagged ? (
          <MessageBox
            kind="warn"
            icon="etiket"
            text={`${T.untaggedBoxTitle}${T.untaggedBoxBody}`}
            testID="untagged-box"
          />
        ) : null}

        <TagList item={item} onEdit={() => router.push(`/etiketleme?id=${item.id}`)} />
      </ScrollView>
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <TopBar
        title={T.title}
        onBack={leave}
        right={
          canDelete ? (
            <IconButton
              icon="daha"
              label={T.more}
              onPress={() => setMenuOpen(true)}
              testID="detail-more"
            />
          ) : undefined
        }
      />
      {content}

      <BottomSheet visible={menuOpen} onClose={() => setMenuOpen(false)} testID="detail-menu">
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            setMenuOpen(false);
            setDeleteError(null);
            setConfirmOpen(true);
          }}
          style={styles.menuRow}
          testID="menu-delete"
        >
          <Icon name="sil" color={colors.danger} size={sizes.icon} />
          <Text style={[styles.menuText, { color: colors.danger }]}>{T.delete}</Text>
        </Pressable>
        <Button label={T.cancel} variant="secondary" onPress={() => setMenuOpen(false)} />
      </BottomSheet>

      <ConfirmDialog
        visible={confirmOpen}
        title={T.deleteTitle}
        body={item?.status === 'PROCESSING' ? T.deleteBodyProcessing : T.deleteBody}
        confirmLabel={T.delete}
        cancelLabel={T.cancel}
        danger
        busy={deleting}
        error={deleteError}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setConfirmOpen(false)}
        testID="delete-dialog"
      />
    </View>
  );
}

function FailedPanel({
  item,
  error,
  onRetry,
  onRemove,
}: {
  item: WardrobeItem;
  error: string | null;
  onRetry: () => void;
  onRemove: () => void;
}) {
  const { colors } = useTheme();
  const mode = failedModeOf(uploadQueue, item);
  const availability = uploadQueue.retryAvailability();
  return (
    <View
      style={[styles.failed, { backgroundColor: colors.dangerSoft, borderColor: colors.danger }]}
      testID="detail-failed"
    >
      <Icon name="uyari" color={colors.dangerStrong} size={sizes.icon} />
      <Text style={[styles.failedText, { color: colors.dangerStrong }]}>
        {mode === 'noFile' ? T.failedNoFile : T.failed}
      </Text>
      <View style={styles.failedActions}>
        {mode !== 'noFile' ? (
          <Button
            label={T.retry}
            variant="secondary"
            small
            icon="yenile"
            disabled={mode === 'retryDisabled'}
            onPress={onRetry}
            testID="detail-retry"
          />
        ) : null}
        <Button
          label={T.remove}
          variant="secondary"
          small
          icon="sil"
          onPress={onRemove}
          testID="detail-remove"
        />
      </View>
      {mode === 'retryDisabled' ? (
        <View style={styles.reason} testID="detail-retry-reason">
          <Icon name="saat" color={colors.textMuted} size={sizes.iconInline} />
          <Text style={[styles.note, { color: colors.textMuted }]}>
            {availability.reason === 'limit' && availability.reopenAt !== null
              ? reopenText(availability.reopenAt, Date.now())
              : T.fullReason}
          </Text>
        </View>
      ) : null}
      {error ? (
        <MessageBox
          kind="err"
          icon={error === T.offline ? 'baglantiyok' : 'uyari'}
          text={error}
          testID="remove-error"
        >
          <Button label={T.retry} variant="text" onPress={onRemove} />
        </MessageBox>
      ) : null}
    </View>
  );
}

function TagList({ item, onEdit }: { item: WardrobeItem; onEdit: () => void }) {
  const { colors } = useTheme();
  const rows: [string, string][] = [
    [T.category, item.category ? ITEM_CATEGORY_LABELS_TR[item.category] : T.notSelected],
    [
      T.color,
      item.colors.length > 0
        ? item.colors.map((color) => ITEM_COLOR_LABELS_TR[color]).join(', ')
        : T.notSelected,
    ],
    [
      T.season,
      item.seasons.length > 0
        ? item.seasons.map((season) => SEASON_LABELS_TR[season]).join(', ')
        : T.notSelected,
    ],
    [
      T.activity,
      item.activities.length > 0
        ? item.activities.map((activity) => ACTIVITY_LABELS_TR[activity]).join(', ')
        : T.anyActivity,
    ],
  ];
  return (
    <View style={styles.block}>
      <View style={styles.tagsHeader}>
        <Text accessibilityRole="header" style={[styles.tagsTitle, { color: colors.text }]}>
          {T.tags}
        </Text>
        <Button
          label={item.isTagged ? T.edit : T.tag}
          variant="text"
          onPress={onEdit}
          testID="edit-tags"
        />
      </View>
      {rows.map(([label, value]) => (
        <View key={label} style={[styles.tagRow, { borderBottomColor: colors.border }]}>
          <Text style={[styles.tagLabel, { color: colors.textMuted }]}>{label}</Text>
          <Text style={[styles.tagValue, { color: colors.text }]}>{value}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  fill: { flex: 1 },
  padded: { padding: spacing.lg },
  content: { padding: spacing.lg, gap: spacing.lg },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.xxl,
  },
  body: { ...typography.body, textAlign: 'center' },
  block: { gap: spacing.sm },
  note: { ...typography.caption },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: sizes.listRowTwoLine,
  },
  switchLabel: { ...typography.bodyStrong },
  tagsHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  tagsTitle: { ...typography.h3 },
  tagRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: spacing.md,
    minHeight: sizes.minTouch,
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tagLabel: { ...typography.small },
  tagValue: { ...typography.small, fontWeight: '600', flexShrink: 1, textAlign: 'right' },
  failed: {
    borderWidth: sizes.borderStrongWidth,
    borderStyle: 'dashed',
    borderRadius: 12,
    padding: spacing.lg,
    alignItems: 'center',
    gap: spacing.md,
  },
  failedText: { ...typography.bodyStrong, textAlign: 'center' },
  failedActions: {
    flexDirection: 'row',
    gap: spacing.sm,
    flexWrap: 'wrap',
    justifyContent: 'center',
  },
  reason: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.xs },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: sizes.listRow,
    marginBottom: spacing.md,
  },
  menuText: { ...typography.bodyStrong },
});

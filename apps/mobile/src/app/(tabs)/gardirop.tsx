// G-01 Gardırop (g3-gardirop-1/2/3/4/10, README 6.7). Başlık + kota (8.9), "Kıyafet ekle" (ikincil)
// ve ⋯ (Tümünü temiz yap, Beğendiğim kombinler → G-09); yatay çipler (Süzgeç → G-02, Tümü, Kirliler, Etiket bekliyor; sayılar stats'tan); etiket
// kutusu (untagged > 0 → G-06); 3 sütun kare ızgara (8 aralık, en yeniden eskiye, 60'lık sayfa,
// aşağı çekince yenilenir). Uzun basış G-03 çoklu seçim (Kirli yap / Temiz yap / Etiketle → G-07).
// Boş, iskelet, hata ve süzgeç boş hâlleri ayrı. Yükleme şeridi sekme çubuğunun üstündedir.
import type { BulkUpdateRequest, WardrobeItem } from '@kombin/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { BottomSheet } from '../../components/BottomSheet.tsx';
import { Button } from '../../components/Button.tsx';
import { Chip } from '../../components/Chip.tsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { Icon } from '../../components/Icon.tsx';
import { MessageBox } from '../../components/MessageBox.tsx';
import { Toast, useToast } from '../../components/Toast.tsx';
import { IconButton } from '../../components/TopBar.tsx';
import { useNextPage } from '../../query/useNextPage.ts';
import { useTheme } from '../../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../../theme/tokens.ts';
import { intake } from '../../upload/intake.ts';
import { uploadQueue, useUploadQueue } from '../../upload/queue.ts';
import { BulkTagSheet } from '../../wardrobe/BulkTagSheet.tsx';
import { FilterSheet } from '../../wardrobe/FilterSheet.tsx';
import { WardrobeCard } from '../../wardrobe/WardrobeCard.tsx';
import {
  EMPTY_FILTER,
  WARDROBE_KEYS,
  bulkUpdate,
  isFilterEmpty,
  markAllClean,
  type WardrobeFilter,
} from '../../wardrobe/api.ts';
import { errorText, isNotFound } from '../../wardrobe/errorText.ts';
import { failedModeOf, removeFailed, retryFailed } from '../../wardrobe/failedItem.ts';
import { takeFlash } from '../../wardrobe/flash.ts';
import { takePendingWardrobeFilter } from '../../wardrobe/pendingFilter.ts';
import { refreshWardrobe, useWardrobeList, useWardrobeStats } from '../../wardrobe/hooks.ts';
import { TAGGING_TEXTS, WARDROBE_TEXTS as T } from '../../wardrobe/texts.ts';
import { PageFooter } from '../../wear/components.tsx';

const COLUMNS = 3;
const GRID_GAP = spacing.sm;
const DIRTY_FILTER: WardrobeFilter = { ...EMPTY_FILTER, dirty: true };
const UNTAGGED_FILTER: WardrobeFilter = { ...EMPTY_FILTER, tagged: false };

type Preset = 'all' | 'dirty' | 'untagged' | 'custom';

function presetOf(filter: WardrobeFilter): Preset {
  if (isFilterEmpty(filter)) return 'all';
  const rest = { ...filter, dirty: null, tagged: null };
  if (!isFilterEmpty(rest)) return 'custom';
  if (filter.dirty === true && filter.tagged === null) return 'dirty';
  if (filter.tagged === false && filter.dirty === null) return 'untagged';
  return 'custom';
}

function activeFilterCount(filter: WardrobeFilter): number {
  return (
    filter.categories.length +
    (filter.color ? 1 : 0) +
    (filter.season ? 1 : 0) +
    (filter.dirty !== null ? 1 : 0) +
    (filter.tagged !== null ? 1 : 0)
  );
}

export default function WardrobeScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const client = useQueryClient();
  const { width } = useWindowDimensions();
  const cardSize = Math.floor((width - spacing.lg * 2 - GRID_GAP * (COLUMNS - 1)) / COLUMNS);

  const [filter, setFilter] = useState<WardrobeFilter>(EMPTY_FILTER);
  const [filterOpen, setFilterOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [cleanAllOpen, setCleanAllOpen] = useState(false);
  const [cleanAllBusy, setCleanAllBusy] = useState(false);
  const [cleanAllError, setCleanAllError] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const toast = useToast();

  const list = useWardrobeList(filter);
  const more = useNextPage(WARDROBE_KEYS.list(filter), list);
  const stats = useWardrobeStats();
  const queue = useUploadQueue();
  const items = useMemo(() => list.data?.pages.flatMap((page) => page.items) ?? [], [list.data]);
  const preset = presetOf(filter);

  const showToast = toast.show;
  useFocusEffect(
    useCallback(() => {
      const message = takeFlash();
      if (message) showToast(message);
      if (takePendingWardrobeFilter() === 'dirty') setFilter(DIRTY_FILTER);
    }, [showToast]),
  );

  // Gardırop doluyken "Kıyafet ekle" galeriyi açmaz; kota kutusu zaten görünür (g3-gardirop-3).
  const isFull = stats.data !== undefined && stats.data.total >= stats.data.limit;
  const startUpload = useCallback(() => {
    if (isFull) return;
    void intake.start(() => router.push('/yukleme'));
  }, [router, isFull]);

  const exitSelection = useCallback(() => {
    setSelecting(false);
    setSelected(new Set());
    setActionError(null);
  }, []);

  const toggleSelected = useCallback((id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const runBulk = useCallback(
    async (
      changes: BulkUpdateRequest['changes'],
      done: (updated: number) => string,
    ): Promise<{ ok: true } | { ok: false; gone: boolean; error: string }> => {
      const itemIds = [...selected];
      if (itemIds.length === 0) return { ok: false, gone: false, error: T.error };
      setActionError(null);
      try {
        const { updated } = await bulkUpdate({ itemIds, changes });
        toast.show(done(updated));
        exitSelection();
        void refreshWardrobe(client);
        return { ok: true };
      } catch (error) {
        if (isNotFound(error)) {
          // Atomik: hiçbiri değişmedi; liste yenilenir, seçim baştan yapılır.
          setSelected(new Set());
          void refreshWardrobe(client);
          setActionError(T.selectionGone);
          return { ok: false, gone: true, error: T.selectionGone };
        }
        return { ok: false, gone: false, error: errorText(error) };
      }
    },
    [selected, client, toast, exitSelection],
  );

  const runBulkInline = useCallback(
    async (changes: BulkUpdateRequest['changes'], done: (updated: number) => string) => {
      const result = await runBulk(changes, done);
      if (!result.ok && !result.gone) setActionError(result.error);
    },
    [runBulk],
  );

  const confirmCleanAll = useCallback(async () => {
    setCleanAllBusy(true);
    setCleanAllError(null);
    try {
      const { updated } = await markAllClean();
      setCleanAllOpen(false);
      toast.show(T.cleaned(updated));
      void refreshWardrobe(client);
    } catch (error) {
      setCleanAllError(errorText(error));
    } finally {
      setCleanAllBusy(false);
    }
  }, [client, toast]);

  const onRemoveFailed = useCallback(
    async (item: WardrobeItem) => {
      const result = await removeFailed(uploadQueue, item);
      if (result === 'offline') toast.show(T.offline);
      else if (result === 'error') toast.show(T.error);
    },
    [toast],
  );

  const total = stats.data?.total ?? 0;
  const limit = stats.data?.limit ?? 300;
  const dirtyCount = stats.data?.dirty ?? 0;
  const untagged = stats.data?.untagged ?? 0;
  const hasQueue = queue.entries.length > 0;
  const loadedEmpty = list.isSuccess && items.length === 0;
  const wardrobeEmpty =
    preset === 'all' && loadedEmpty && (stats.data ? stats.data.total === 0 : true) && !hasQueue;
  const selectedItems = items.filter((item) => selected.has(item.id));

  const header = (
    <View style={styles.headerBlock}>
      {!wardrobeEmpty ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chips}
        >
          <Chip
            label={T.filter}
            icon="filtre"
            selected={preset === 'custom'}
            badge={preset === 'custom' ? String(activeFilterCount(filter)) : undefined}
            onPress={() => setFilterOpen(true)}
            testID="chip-filter"
          />
          <Chip
            label={stats.data ? `${T.all} ${total}` : T.all}
            selected={preset === 'all'}
            onPress={() => setFilter(EMPTY_FILTER)}
            testID="chip-all"
          />
          <Chip
            label={stats.data ? `${T.dirtyChip} ${dirtyCount}` : T.dirtyChip}
            selected={preset === 'dirty'}
            onPress={() => setFilter(DIRTY_FILTER)}
            testID="chip-dirty"
          />
          <Chip
            label={stats.data ? `${T.untaggedChip} ${untagged}` : T.untaggedChip}
            selected={preset === 'untagged'}
            onPress={() => setFilter(UNTAGGED_FILTER)}
            testID="chip-untagged"
          />
        </ScrollView>
      ) : null}
      {stats.data && total >= limit ? (
        <MessageBox kind="warn" icon="uyari" text={T.full} testID="wardrobe-full" />
      ) : null}
      {!selecting && untagged > 0 && preset !== 'untagged' ? (
        <View style={[styles.tagBox, { backgroundColor: colors.accentSoft }]}>
          <Icon name="etiket" color={colors.accentStrong} size={sizes.iconSmall} />
          <Text style={[styles.tagBoxText, { color: colors.accentStrong }]}>
            {T.untaggedBanner(untagged)}
          </Text>
          <Button
            label={T.tagAction}
            variant="text"
            onPress={() => router.push('/etiketleme')}
            testID="tag-banner"
          />
        </View>
      ) : null}
      {preset === 'dirty' && dirtyCount > 0 && !selecting ? (
        <View style={styles.dirtyRow}>
          <Text style={[styles.dirtyText, { color: colors.textMuted }]}>
            {T.dirtyCount(dirtyCount)}
          </Text>
          <Button label={T.markAllClean} variant="text" onPress={() => setCleanAllOpen(true)} />
        </View>
      ) : null}
    </View>
  );

  let body: ReactNode;
  if (list.isPending && !list.data) {
    body = <Skeleton size={cardSize} />;
  } else if (list.isError && !list.data) {
    body = (
      <View style={styles.padded}>
        <MessageBox kind="err" icon="uyari" text={errorText(list.error)} testID="wardrobe-error">
          <Button label={T.retry} variant="text" onPress={() => void list.refetch()} />
        </MessageBox>
      </View>
    );
  } else if (wardrobeEmpty) {
    body = (
      <View style={styles.empty} testID="wardrobe-empty">
        <Icon name="gardirop" color={colors.textMuted} size={48} />
        <Text style={[styles.emptyTitle, { color: colors.text }]}>{T.emptyTitle}</Text>
        <Text style={[styles.emptyBody, { color: colors.textMuted }]}>{T.emptyBody}</Text>
        <Button label={T.emptyAction} icon="galeri" onPress={startUpload} testID="empty-upload" />
      </View>
    );
  } else {
    body = (
      <FlatList
        data={items}
        keyExtractor={(item) => item.id}
        numColumns={COLUMNS}
        columnWrapperStyle={styles.row}
        contentContainerStyle={styles.grid}
        ItemSeparatorComponent={RowGap}
        ListHeaderComponent={header}
        ListEmptyComponent={<FilterEmpty preset={preset} onClear={() => setFilter(EMPTY_FILTER)} />}
        ListFooterComponent={
          <PageFooter
            loading={more.loading}
            error={more.error}
            onRetry={more.retry}
            testID="wardrobe-next"
          />
        }
        onEndReachedThreshold={0.5}
        onEndReached={more.onEndReached}
        refreshControl={
          <RefreshControl
            refreshing={list.isRefetching && !more.loading}
            onRefresh={() => void refreshWardrobe(client)}
          />
        }
        renderItem={({ item }) => (
          <WardrobeCard
            item={item}
            size={cardSize}
            selecting={selecting}
            selected={selected.has(item.id)}
            failedMode={item.status === 'FAILED' ? failedModeOf(uploadQueue, item) : 'noFile'}
            onPress={() => {
              if (selecting) toggleSelected(item.id);
              else router.push(`/parca/${item.id}`);
            }}
            onLongPress={() => {
              if (item.status === 'FAILED') return;
              setSelecting(true);
              toggleSelected(item.id);
            }}
            onRetry={() => void retryFailed(uploadQueue, item)}
            onRemove={() => void onRemoveFailed(item)}
          />
        )}
      />
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      {selecting ? (
        <View style={styles.topBar}>
          <Button
            label={T.cancel}
            variant="text"
            onPress={exitSelection}
            testID="selection-cancel"
          />
          <Text accessibilityRole="header" style={[styles.selectionTitle, { color: colors.text }]}>
            {T.selectedCount(selected.size)}
          </Text>
        </View>
      ) : (
        <View style={styles.topBar}>
          <View style={styles.titleBlock}>
            <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
              {T.title}
            </Text>
            <Text style={[styles.quota, { color: colors.textMuted }]} testID="wardrobe-quota">
              {T.quota(total, limit)}
            </Text>
          </View>
          {!wardrobeEmpty ? (
            <>
              <Button
                label={T.addClothes}
                variant="secondary"
                small
                icon="arti"
                onPress={startUpload}
                testID="add-clothes"
              />
              <IconButton
                icon="daha"
                label={T.more}
                onPress={() => setMenuOpen(true)}
                testID="wardrobe-more"
              />
            </>
          ) : null}
        </View>
      )}

      <View style={styles.fill}>{body}</View>

      {selecting ? (
        <View
          style={[
            styles.actionBar,
            { borderTopColor: colors.border, backgroundColor: colors.surface },
          ]}
        >
          {actionError ? <MessageBox kind="err" icon="uyari" text={actionError} /> : null}
          <View style={styles.actions}>
            <Button
              label={T.makeDirty}
              variant="secondary"
              small
              icon="kirli"
              disabled={selected.size === 0}
              onPress={() => void runBulkInline({ isDirty: true }, T.dirtied)}
              testID="bulk-dirty"
            />
            <Button
              label={T.makeClean}
              variant="secondary"
              small
              icon="temiz"
              disabled={selected.size === 0}
              onPress={() => void runBulkInline({ isDirty: false }, T.cleaned)}
              testID="bulk-clean"
            />
            <Button
              label={T.tagAction}
              variant="secondary"
              small
              icon="etiket"
              disabled={selected.size === 0}
              onPress={() => {
                setBulkError(null);
                setBulkOpen(true);
              }}
              testID="bulk-tag"
            />
          </View>
        </View>
      ) : null}

      <FilterSheet
        visible={filterOpen}
        value={filter}
        onClose={() => setFilterOpen(false)}
        onApply={(next) => {
          setFilter(next);
          setFilterOpen(false);
        }}
      />

      <BottomSheet visible={menuOpen} onClose={() => setMenuOpen(false)} testID="wardrobe-menu">
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: dirtyCount === 0 }}
          disabled={dirtyCount === 0}
          onPress={() => {
            setMenuOpen(false);
            setCleanAllError(null);
            setCleanAllOpen(true);
          }}
          style={styles.menuRow}
          testID="menu-clean-all"
        >
          <Icon
            name="temiz"
            color={dirtyCount === 0 ? colors.textFaint : colors.text}
            size={sizes.icon}
          />
          <View style={styles.fill}>
            <Text
              style={[
                styles.menuTitle,
                { color: dirtyCount === 0 ? colors.textFaint : colors.text },
              ]}
            >
              {T.markAllClean}
            </Text>
            <Text style={[styles.menuSub, { color: colors.textMuted }]}>
              {dirtyCount === 0 ? T.noDirty : T.dirtyCount(dirtyCount)}
            </Text>
          </View>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            setMenuOpen(false);
            router.push('/begendiklerim');
          }}
          style={[styles.menuRow, styles.menuRowSingle]}
          testID="menu-liked"
        >
          <Icon name="begen" color={colors.text} size={sizes.icon} />
          <Text style={[styles.menuLabel, { color: colors.text }]}>{T.likedOutfits}</Text>
          <Icon name="ileri" color={colors.textMuted} size={sizes.iconSmall} />
        </Pressable>
        <Button label={T.cancel} variant="secondary" onPress={() => setMenuOpen(false)} />
      </BottomSheet>

      <ConfirmDialog
        visible={cleanAllOpen}
        title={T.markAllCleanTitle}
        body={T.markAllCleanBody(dirtyCount)}
        confirmLabel={T.markAllCleanConfirm}
        cancelLabel={T.cancel}
        busy={cleanAllBusy}
        error={cleanAllError}
        onConfirm={() => void confirmCleanAll()}
        onCancel={() => setCleanAllOpen(false)}
        testID="clean-all-dialog"
      />

      <BulkTagSheet
        visible={bulkOpen}
        items={selectedItems}
        busy={bulkBusy}
        error={bulkError}
        onClose={() => setBulkOpen(false)}
        onApply={(changes) => {
          setBulkBusy(true);
          setBulkError(null);
          void runBulk(changes, TAGGING_TEXTS.bulkUpdated).then((result) => {
            setBulkBusy(false);
            if (result.ok || result.gone) setBulkOpen(false);
            else setBulkError(result.error);
          });
        }}
      />

      <Toast message={toast.message} onHide={toast.hide} />
    </View>
  );
}

function RowGap() {
  return <View style={{ height: GRID_GAP }} />;
}

function Skeleton({ size }: { size: number }) {
  const { colors } = useTheme();
  return (
    <View style={styles.skeleton} testID="wardrobe-skeleton" accessibilityLabel="Yükleniyor">
      {Array.from({ length: 9 }, (_, index) => (
        <View
          key={index}
          style={{
            width: size,
            height: size,
            borderRadius: radius.md,
            backgroundColor: colors.surface2,
          }}
        />
      ))}
    </View>
  );
}

function FilterEmpty({ preset, onClear }: { preset: Preset; onClear: () => void }) {
  const { colors } = useTheme();
  const text =
    preset === 'dirty' ? T.noDirty : preset === 'untagged' ? T.noUntagged : T.filterEmpty;
  return (
    <View style={styles.filterEmpty} testID="filter-empty">
      <Text style={[styles.emptyBody, { color: colors.textMuted }]}>{text}</Text>
      {preset === 'custom' ? (
        <Button label={T.filterClear} variant="text" onPress={onClear} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  fill: { flex: 1 },
  topBar: {
    minHeight: sizes.topBar,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.lg,
    paddingRight: sizes.topBarPad,
  },
  titleBlock: { flex: 1 },
  title: { ...typography.title },
  quota: { ...typography.caption },
  selectionTitle: { ...typography.h3, flex: 1 },
  headerBlock: { gap: spacing.md, paddingBottom: spacing.md },
  chips: { gap: spacing.sm },
  tagBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sizes.boxGap,
    borderRadius: radius.md,
    paddingLeft: spacing.md,
  },
  tagBoxText: { ...typography.small, fontWeight: '600', flex: 1 },
  dirtyRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  dirtyText: { ...typography.small },
  grid: { padding: spacing.lg, paddingTop: spacing.sm },
  row: { gap: GRID_GAP },
  padded: { padding: spacing.lg },
  skeleton: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: GRID_GAP,
    padding: spacing.lg,
  },
  empty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.xxl,
  },
  emptyTitle: { ...typography.h2, textAlign: 'center' },
  emptyBody: { ...typography.body, textAlign: 'center' },
  filterEmpty: { alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.huge },
  actionBar: { borderTopWidth: 1, padding: spacing.md, gap: spacing.sm },
  actions: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: sizes.listRowTwoLine,
    marginBottom: spacing.md,
  },
  menuRowSingle: { minHeight: sizes.listRow },
  menuLabel: { ...typography.body, flex: 1 },
  menuTitle: { ...typography.bodyStrong },
  menuSub: { ...typography.caption },
});

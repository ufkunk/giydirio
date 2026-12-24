// P-11 Paylaşım oluştur (g5-paylasim-1, -2; requirements KOMBIN-PAYLASIM-01; sözleşme 12.3).
// Yalnız P-10 "Paylaş"tan (12.1 `201`'den hemen sonra; karar 28) açılır; kayıt bellekteki taslaktan
// okunur (share/draft.ts).
// - Fotoğraf: "Fotoğraf çek" / "Galeriden seç" (1 fotoğraf, 25 MB, EXIF/GPS'siz kopya). Seçilince
//   4:5 önizleme + "Değiştir" (iki seçenek alt sayfada). Kamera izni yalnız "Fotoğraf çek"te istenir;
//   reddedilirse fotoğraf alanının yerine ayarlara yönlendiren görünüm (× ile geri).
// - Açıklama (2.200, sayaçlı), "BUGÜNKÜ KOMBİN" özeti, gösterilecek parçalar (aç/kapat + "Tümünü
//   gizle/göster"; hiçbiri yoksa "Yalnız fotoğraf paylaşılacak."), hatırlatma + "Topluluk kuralları".
// - "Paylaş": kuyruğa yazılır ve gönderilir ("Gönderiliyor", form kilitli). `202` → Akış (en üstte
//   "Paylaşılıyor…"). Bağlantı yok → 2 sn "Bağlantı yok. Paylaşımın bağlantı gelince
//   gönderilecek." sonra Akış ("Bağlantı bekleniyor"). `UPLOAD_PROCESSING_LIMIT` hata değildir.
// - Hatalar: dosya hataları fotoğraf alanında (seçim temizlenir, açıklama ve parçalar korunur);
//   `BANNED_CONTENT` alanın altında (odak alana); `ALREADY_SHARED` / `SHARE_WINDOW_CLOSED` /
//   `404` düğmenin üstünde, "Paylaş" pasif ve çıkış onayı sorulmaz; diğerleri düğmenin üstünde,
//   "Paylaş" açık.
// - Paylaşmadan çıkma onayı (×, Android geri, iOS kaydırma) fotoğraf veya açıklama varsa.
import {
  ERROR_CODES,
  FIELD_LIMITS,
  ITEM_CATEGORY_LABELS_TR,
  ITEM_COLOR_LABELS_TR,
  codePointLength,
  normalizeMultilineText,
  type WardrobeItem,
  type WearLog,
} from '@kombin/contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { useNavigation, usePreventRemove, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  type TextInputInstance,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ApiError } from '../api/errors.ts';
import { openLegal } from '../auth/legalLinks.ts';
import { BottomSheet } from '../components/BottomSheet.tsx';
import { Button } from '../components/Button.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { Icon } from '../components/Icon.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { FieldMessage } from '../components/TextField.tsx';
import { IconButton, TopBar } from '../components/TopBar.tsx';
import { IconCircle, StateBlock } from '../outfit/StateBlock.tsx';
import { getShareDraft } from '../share/draft.ts';
import {
  deleteShareFile,
  pickPhoto,
  prepareSharePhoto,
  takePhoto,
  type PhotoPick,
} from '../share/photo.ts';
import { shareQueue } from '../share/queue.ts';
import { conditionsIconOf } from '../share/ShareCard.tsx';
import { COMPOSE_TEXTS as T, FEED_TEXTS } from '../share/texts.ts';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import { WARDROBE_KEYS, fetchItemsByIds } from '../wardrobe/api.ts';
import { Badge, PartThumb } from '../wear/components.tsx';
import { conditionsLabel } from '../wear/texts.ts';

const OFFLINE_NOTICE_MS = 2_000;
const CAPTION_MAX = FIELD_LIMITS.caption.max;

type Photo = { readonly id: string; readonly fileUri: string };
type Denied = 'camera' | 'gallery' | null;
type SubmitProblem = { readonly text: string; readonly blocking: boolean };

/** Dosya hataları (8.1 ile aynı kodlar): fotoğraf alanında gösterilir, seçim temizlenir. */
function photoErrorOf(error: ApiError): string | null {
  if (error.status === 413) return T.tooBig;
  if (error.code === 'IMAGE_TOO_LARGE') return T.tooLarge;
  if (error.status === 415 || error.code === 'UNSUPPORTED_IMAGE_TYPE') return T.unsupported;
  return null;
}

export default function ShareComposeScreen() {
  const [wearLog] = useState<WearLog | null>(() => getShareDraft());
  if (!wearLog) return <MissingDraft />;
  return <Compose wearLog={wearLog} />;
}

function MissingDraft() {
  const router = useRouter();
  const { colors } = useTheme();
  const leave = () => (router.canGoBack() ? router.back() : router.replace('/'));
  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <TopBar title={T.title} onBack={leave} closeIcon />
      <StateBlock icon="paylas" title={T.missing} testID="compose-missing" />
    </View>
  );
}

function Compose({ wearLog }: { wearLog: WearLog }) {
  const router = useRouter();
  const navigation = useNavigation();
  const client = useQueryClient();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();

  const [photo, setPhoto] = useState<Photo | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [denied, setDenied] = useState<Denied>(null);
  const [changeOpen, setChangeOpen] = useState(false);
  const [caption, setCaption] = useState('');
  const [captionError, setCaptionError] = useState<string | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<SubmitProblem | null>(null);
  const [offlineNotice, setOfflineNotice] = useState(false);
  const [confirmExit, setConfirmExit] = useState(false);
  const [leaving, setLeaving] = useState<'feed' | 'back' | null>(null);
  const pendingAction = useRef<Parameters<typeof navigation.dispatch>[0] | null>(null);
  const captionRef = useRef<TextInputInstance>(null);
  // Kuyruğa verilmemiş fotoğraf ekran kapanınca silinir.
  const ownedFile = useRef<string | null>(null);
  const run = useRef(0);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      run.current += 1;
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
      deleteShareFile(ownedFile.current);
      ownedFile.current = null;
    },
    [],
  );

  // Parçaların renkleri (8.3 `ids`): satırda "Üst / Mavi".
  const itemIds = useMemo(() => wearLog.items.map((item) => item.itemId).sort(), [wearLog]);
  const details = useQuery({
    queryKey: [...WARDROBE_KEYS.all, 'byIds', ...itemIds],
    queryFn: ({ signal }) => fetchItemsByIds(itemIds, signal),
    enabled: itemIds.length > 0,
  });
  const byId = useMemo(() => {
    const map = new Map<string, WardrobeItem>();
    for (const item of details.data ?? []) map.set(item.id, item);
    return map;
  }, [details.data]);

  const normalized = normalizeMultilineText(caption);
  const captionLength = codePointLength(caption);
  const captionTooLong = codePointLength(normalized) > CAPTION_MAX;
  const blocked = problem?.blocking === true;
  const dirty = (photo !== null || caption.trim().length > 0) && !blocked;
  const busy = sending || offlineNotice;

  // Çıkış onayı: ×, Android geri ve iOS kaydırma (yığının kaldırma olayı).
  usePreventRemove(dirty && leaving === null, ({ data }) => {
    if (busy) return;
    pendingAction.current = data.action;
    setConfirmExit(true);
  });

  useEffect(() => {
    if (leaving === null) return;
    if (leaving === 'feed') {
      if (router.canDismiss()) router.dismissAll();
      router.navigate('/');
      return;
    }
    const action = pendingAction.current;
    pendingAction.current = null;
    if (action) navigation.dispatch(action);
    else if (router.canGoBack()) router.back();
    else router.replace('/');
  }, [leaving, navigation, router]);

  const close = () => {
    if (busy) return;
    if (!dirty) {
      setLeaving('back');
      return;
    }
    setConfirmExit(true);
  };

  const applyPick = useCallback(async (pick: PhotoPick) => {
    if (pick.status === 'cancelled') return;
    if (pick.status === 'denied') return;
    const token = ++run.current;
    setPreparing(true);
    setPhotoError(null);
    const prepared = await prepareSharePhoto(pick.asset);
    if (token !== run.current) {
      if (prepared.status === 'ok') deleteShareFile(prepared.fileUri);
      return;
    }
    setPreparing(false);
    if (prepared.status !== 'ok') {
      setPhotoError(prepared.status === 'tooBig' ? T.tooBig : T.unsupported);
      return;
    }
    deleteShareFile(ownedFile.current);
    ownedFile.current = prepared.fileUri;
    setPhoto({ id: prepared.id, fileUri: prepared.fileUri });
    setProblem((current) => (current?.blocking ? current : null));
  }, []);

  const choose = useCallback(
    async (source: 'camera' | 'gallery') => {
      setChangeOpen(false);
      let pick: PhotoPick;
      try {
        pick = source === 'camera' ? await takePhoto() : await pickPhoto();
      } catch {
        setPhotoError(T.unsupported);
        return;
      }
      if (pick.status === 'denied') {
        setDenied(source);
        return;
      }
      setDenied(null);
      await applyPick(pick);
    },
    [applyPick],
  );

  const toggleItem = (itemId: string) =>
    setHidden((current) => {
      const next = new Set(current);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  const allHidden =
    wearLog.items.length > 0 && wearLog.items.every((item) => hidden.has(item.itemId));
  const anyShown = wearLog.items.some((item) => !hidden.has(item.itemId));

  const submit = async () => {
    if (!photo || busy || blocked || captionTooLong) return;
    setSending(true);
    setProblem(null);
    setCaptionError(null);
    const itemIdsToShow = wearLog.items
      .map((item) => item.itemId)
      .filter((id) => !hidden.has(id))
      .slice(0, FIELD_LIMITS.shareItemIds.max);
    const outcome = await shareQueue.submit({
      id: photo.id,
      wearLogId: wearLog.id,
      wearLogCreatedAt: wearLog.createdAt,
      conditions: wearLog.conditions,
      activity: wearLog.activity,
      caption: normalized,
      itemIds: itemIdsToShow,
      fileUri: photo.fileUri,
    });
    if (outcome.kind === 'accepted' || outcome.kind === 'queued') {
      // Fotoğraf artık kuyruğun: READY olunca orada silinir.
      ownedFile.current = null;
      if (outcome.kind === 'queued' && outcome.offline) {
        setSending(false);
        setOfflineNotice(true);
        noticeTimer.current = setTimeout(() => setLeaving('feed'), OFFLINE_NOTICE_MS);
        return;
      }
      setLeaving('feed');
      return;
    }
    setSending(false);
    const error = outcome.error;
    const fileError = photoErrorOf(error);
    if (fileError) {
      deleteShareFile(ownedFile.current);
      ownedFile.current = null;
      setPhoto(null);
      setPhotoError(fileError);
      return;
    }
    if (error.code === 'BANNED_CONTENT') {
      setCaptionError(error.message);
      captionRef.current?.focus();
      return;
    }
    if (error.code === 'ALREADY_SHARED' || error.code === 'SHARE_WINDOW_CLOSED') {
      setProblem({ text: error.message, blocking: true });
      return;
    }
    if (error.status === 404) {
      setProblem({ text: FEED_TEXTS.removedNotice, blocking: true });
      return;
    }
    setProblem({
      text: error.message || ERROR_CODES.INTERNAL_ERROR.message,
      blocking: false,
    });
  };

  const photoArea = denied ? (
    <DeniedView
      kind={denied}
      onClose={() => setDenied(null)}
      onRetry={() => void choose(denied)}
      onGallery={() => void choose('gallery')}
    />
  ) : photo ? (
    <View style={styles.preview} testID="compose-preview">
      <Image
        source={{ uri: photo.fileUri }}
        cachePolicy="none"
        contentFit="cover"
        accessible={false}
        style={styles.fill}
      />
      <Pressable
        testID="compose-change"
        accessibilityRole="button"
        disabled={busy}
        onPress={() => setChangeOpen(true)}
        style={[styles.changePill, { backgroundColor: colors.surface }]}
      >
        <Icon name="galeri" color={colors.text} size={sizes.iconSmall} />
        <Text style={[styles.pillText, { color: colors.text }]}>{T.change}</Text>
      </Pressable>
    </View>
  ) : (
    <View
      testID="compose-photo-empty"
      style={[
        styles.pickBox,
        { borderColor: colors.borderStrong, backgroundColor: colors.surface },
      ]}
    >
      <IconCircle icon="kamera" size={64} />
      <Text style={[styles.h3, styles.center, { color: colors.text }]}>{T.addPhoto}</Text>
      <Text style={[styles.small, styles.center, { color: colors.textMuted }]}>{T.onlyNow}</Text>
      {preparing ? (
        <View style={styles.preparing} testID="compose-preparing">
          <ActivityIndicator color={colors.primary} />
          <Text style={[styles.small, { color: colors.textMuted }]}>{T.preparing}</Text>
        </View>
      ) : (
        <View style={styles.pickRow}>
          <Button
            label={T.takePhoto}
            variant="secondary"
            small
            icon="kamera"
            onPress={() => void choose('camera')}
            style={styles.pickButton}
            testID="compose-camera"
          />
          <Button
            label={T.fromGallery}
            variant="secondary"
            small
            icon="galeri"
            onPress={() => void choose('gallery')}
            style={styles.pickButton}
            testID="compose-gallery"
          />
        </View>
      )}
      {photoError ? (
        <View style={styles.fullWidth}>
          <MessageBox kind="err" icon="uyari" text={photoError} testID="compose-photo-error" />
        </View>
      ) : null}
    </View>
  );

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <TopBar title={T.title} onBack={close} closeIcon />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        testID="compose-scroll"
      >
        {photoArea}

        <View style={styles.field}>
          <Text style={[styles.fieldLabel, { color: colors.text }]}>{T.captionLabel}</Text>
          <View
            style={[
              styles.textArea,
              {
                backgroundColor: colors.surface,
                borderColor: captionError || captionTooLong ? colors.danger : colors.borderStrong,
                borderWidth:
                  captionError || captionTooLong ? sizes.borderFocusWidth : sizes.borderStrongWidth,
              },
            ]}
          >
            <TextInput
              ref={captionRef}
              testID="compose-caption"
              accessibilityLabel={T.captionLabel}
              value={caption}
              onChangeText={(text) => {
                setCaption(text);
                setCaptionError(null);
              }}
              editable={!busy}
              multiline
              placeholder={T.captionPlaceholder}
              placeholderTextColor={colors.textFaint}
              style={[styles.textInput, { color: colors.text }]}
              textAlignVertical="top"
            />
          </View>
          <View style={styles.counterRow}>
            <View style={styles.grow}>
              {captionError ? <FieldMessage text={captionError} error /> : null}
              {!captionError && captionTooLong ? (
                <FieldMessage text={T.captionTooLong} error />
              ) : null}
            </View>
            <Text style={[styles.counter, { color: colors.textMuted }]} testID="compose-counter">
              {T.counter(captionLength, CAPTION_MAX)}
            </Text>
          </View>
        </View>

        <Text style={[styles.label, { color: colors.textMuted }]}>{T.summary}</Text>
        <View style={styles.badges}>
          <Badge
            tone="primary"
            icon={conditionsIconOf(wearLog.conditions)}
            text={conditionsLabel(wearLog.conditions, wearLog.activity)}
          />
        </View>

        {wearLog.items.length > 0 ? (
          <>
            <View style={styles.partsHeader}>
              <Text
                style={[styles.label, styles.grow, styles.noMargin, { color: colors.textMuted }]}
              >
                {T.partsLabel}
              </Text>
              <Button
                label={anyShown ? T.hideAll : T.showAll}
                variant="text"
                disabled={busy}
                onPress={() =>
                  setHidden(
                    anyShown ? new Set(wearLog.items.map((item) => item.itemId)) : new Set(),
                  )
                }
                testID="compose-toggle-all"
              />
            </View>
            <View
              style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
            >
              {wearLog.items.map((item, index) => {
                const off = hidden.has(item.itemId);
                const category = (ITEM_CATEGORY_LABELS_TR[item.slot] as string | undefined) ?? '';
                const color = (byId.get(item.itemId)?.colors ?? [])
                  .map((value) => ITEM_COLOR_LABELS_TR[value])
                  .join(', ');
                const sub = [color, off ? T.hidden : ''].filter(Boolean).join(' · ');
                return (
                  <View
                    key={item.itemId}
                    style={[
                      styles.partRow,
                      index > 0 && { borderTopWidth: 1, borderTopColor: colors.border },
                    ]}
                  >
                    <View style={off ? styles.dim : undefined}>
                      <PartThumb item={item} size={48} />
                    </View>
                    <View style={styles.grow}>
                      <Text style={[styles.bodyStrong, { color: colors.text }]}>{category}</Text>
                      {sub ? (
                        <Text style={[styles.small, { color: colors.textMuted }]}>{sub}</Text>
                      ) : null}
                    </View>
                    <Switch
                      testID={`compose-part-${item.itemId}`}
                      accessibilityLabel={category}
                      value={!off}
                      disabled={busy}
                      onValueChange={() => toggleItem(item.itemId)}
                      trackColor={{ false: colors.surface3, true: colors.primary }}
                      thumbColor={colors.surface}
                      ios_backgroundColor={colors.surface3}
                    />
                  </View>
                );
              })}
            </View>
            {allHidden ? (
              <View style={styles.gapTop}>
                <MessageBox
                  kind="info"
                  icon="bilgi"
                  text={T.photoOnly}
                  testID="compose-photo-only"
                />
              </View>
            ) : null}
          </>
        ) : null}

        <View style={styles.gapTop}>
          <MessageBox kind="info" icon="bilgi" text={T.reminder} testID="compose-reminder">
            <Button
              label={T.guidelines}
              variant="text"
              onPress={() => void openLegal(client, 'COMMUNITY_GUIDELINES')}
              testID="compose-guidelines"
            />
          </MessageBox>
        </View>
      </ScrollView>

      <View
        style={[
          styles.bottomBar,
          {
            backgroundColor: colors.surface,
            borderTopColor: colors.border,
            paddingBottom: insets.bottom + spacing.md,
          },
        ]}
      >
        {offlineNotice ? (
          <View>
            <MessageBox
              kind="info"
              icon="baglantiyok"
              text={T.offlineQueued}
              testID="compose-offline"
            />
          </View>
        ) : null}
        {problem ? (
          <View>
            <MessageBox kind="err" icon="uyari" text={problem.text} testID="compose-error" />
          </View>
        ) : null}
        {!photo && !problem ? (
          <Text style={[styles.small, styles.center, { color: colors.textMuted }]}>
            {T.needPhoto}
          </Text>
        ) : null}
        <Button
          label={T.share}
          icon="paylas"
          onPress={() => void submit()}
          disabled={!photo || blocked || captionTooLong || offlineNotice}
          busy={sending}
          busyLabel={T.sending}
          testID="compose-submit"
        />
      </View>

      <BottomSheet
        visible={changeOpen}
        onClose={() => setChangeOpen(false)}
        title={T.changeTitle}
        testID="compose-change-sheet"
        footer={
          <Button label={T.cancel} variant="secondary" onPress={() => setChangeOpen(false)} />
        }
      >
        <View style={styles.sheetRows}>
          <Button
            label={T.takePhoto}
            variant="secondary"
            icon="kamera"
            onPress={() => void choose('camera')}
            testID="compose-change-camera"
          />
          <Button
            label={T.fromGallery}
            variant="secondary"
            icon="galeri"
            onPress={() => void choose('gallery')}
            testID="compose-change-gallery"
          />
        </View>
      </BottomSheet>

      <ConfirmDialog
        visible={confirmExit}
        title={T.exitTitle}
        body={T.exitBody}
        confirmLabel={T.exitConfirm}
        cancelLabel={T.cancel}
        onConfirm={() => {
          setConfirmExit(false);
          setLeaving('back');
        }}
        onCancel={() => {
          pendingAction.current = null;
          setConfirmExit(false);
        }}
        testID="compose-exit"
      />
    </View>
  );
}

/** Kamera (veya eski Android'de galeri) izni reddi: ayarlara yönlendiren görünüm (g5-paylasim-2). */
function DeniedView({
  kind,
  onClose,
  onRetry,
  onGallery,
}: {
  kind: 'camera' | 'gallery';
  onClose: () => void;
  onRetry: () => void;
  onGallery: () => void;
}) {
  const { colors } = useTheme();
  const [waitingReturn, setWaitingReturn] = useState(false);
  useEffect(() => {
    if (!waitingReturn) return;
    // Ayarlardan dönünce izin yeniden denenir (izin yine yoksa bu görünüm kalır).
    const subscription = AppState.addEventListener('change', (status) => {
      if (status !== 'active') return;
      setWaitingReturn(false);
      onRetry();
    });
    return () => subscription.remove();
  }, [waitingReturn, onRetry]);
  const camera = kind === 'camera';
  return (
    <View
      testID={`compose-denied-${kind}`}
      style={[styles.deniedBox, { backgroundColor: colors.surface, borderColor: colors.border }]}
    >
      <View style={styles.deniedClose}>
        <IconButton icon="kapat" label={T.close} onPress={onClose} testID="compose-denied-close" />
      </View>
      <IconCircle icon={camera ? 'kamera' : 'galeri'} tone="warning" size={64} />
      <Text accessibilityRole="header" style={[styles.h3, styles.center, { color: colors.text }]}>
        {camera ? T.cameraDeniedTitle : T.galleryDeniedTitle}
      </Text>
      <Text style={[styles.body, styles.center, { color: colors.textMuted }]}>
        {camera ? T.cameraDeniedBody : T.galleryDenied}
      </Text>
      <View style={styles.deniedActions}>
        <Button
          label={T.openSettings}
          onPress={() => {
            setWaitingReturn(true);
            void Linking.openSettings().catch(() => setWaitingReturn(false));
          }}
          testID="compose-open-settings"
        />
        {camera ? (
          <Button
            label={T.fromGallery}
            variant="secondary"
            icon="galeri"
            onPress={onGallery}
            testID="compose-denied-gallery"
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { padding: spacing.lg, paddingBottom: spacing.xxl },
  fill: { width: '100%', height: '100%' },
  fullWidth: { alignSelf: 'stretch' },
  grow: { flex: 1 },
  center: { textAlign: 'center' },
  h3: { ...typography.h3 },
  body: { ...typography.body },
  bodyStrong: { ...typography.bodyStrong },
  small: { ...typography.small },
  label: { ...typography.label, marginTop: spacing.lg, marginBottom: spacing.sm },
  noMargin: { marginTop: 0, marginBottom: 0 },
  pickBox: {
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderRadius: radius.lg,
    paddingVertical: spacing.xl,
    paddingHorizontal: spacing.lg,
    alignItems: 'center',
    gap: spacing.md,
  },
  pickRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, alignSelf: 'stretch' },
  pickButton: { flexGrow: 1, flexBasis: 140 },
  preparing: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  preview: { borderRadius: radius.lg, overflow: 'hidden', aspectRatio: 4 / 5, width: '100%' },
  changePill: {
    position: 'absolute',
    right: 10,
    bottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderRadius: 22,
    paddingHorizontal: spacing.lg,
    height: sizes.minTouch,
  },
  pillText: { fontSize: 15, fontWeight: '600' },
  field: { marginTop: spacing.lg, gap: sizes.fieldGap },
  fieldLabel: { ...typography.small, fontWeight: '600' },
  textArea: { height: 96, borderRadius: radius.md, paddingHorizontal: sizes.inputPadStart },
  textInput: { ...typography.body, flex: 1, paddingVertical: spacing.md },
  counterRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  counter: { ...typography.caption },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  partsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: spacing.lg,
    marginBottom: spacing.xs,
  },
  card: { borderWidth: 1, borderRadius: radius.lg, overflow: 'hidden' },
  partRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: sizes.listRowTwoLine,
    paddingVertical: spacing.sm,
    paddingLeft: spacing.lg,
    paddingRight: spacing.md,
  },
  dim: { opacity: 0.45 },
  gapTop: { marginTop: spacing.lg },
  bottomBar: {
    borderTopWidth: 1,
    paddingTop: spacing.md,
    paddingHorizontal: spacing.lg,
    gap: spacing.sm,
  },
  sheetRows: { gap: spacing.sm },
  deniedBox: {
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: spacing.xl,
    alignItems: 'center',
    gap: spacing.md,
  },
  deniedClose: { position: 'absolute', top: spacing.xs, right: spacing.xs },
  deniedActions: { alignSelf: 'stretch', gap: spacing.sm },
});

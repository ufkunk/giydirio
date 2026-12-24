// Paylaşım kartı (README 6.10; g5-paylasim-3..6, 360) ve kendi işlenen paylaşımının kartı.
// - Baş: baş harf (40) + görünen ad + "@kul · zaman" + ⋯ (44; menü boşsa gösterilmez).
// - 4:5 fotoğraf: çift dokunuş beğenir (geri almaz), 96'lık kalp 0,6 sn görünür. Bağlantısızken
//   arkadaşın fotoğrafı yerine yer tutucu (diske yazılmaz, sözleşme 9.1); parça kopyaları gizlenir.
// - Hava + aktivite rozeti; parça kopyaları 44'lük, sarar.
// - Kalp (44; "Beğen" / "Beğeniyi geri al", seçili hâli), "N beğeni" metin düğmesi (0 iken yok).
// - Açıklama "**ad** metin"; 3 satırı geçerse "… devamı" ve paragrafın tamamı P-02'yi açar.
// - Kendi gizli paylaşımında üstte uyarı / hata kutusu (kart köşesiz).
import { ITEM_CATEGORY_LABELS_TR, type Share } from '@kombin/contract';
import { Image } from 'expo-image';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type TextLayoutEvent,
} from 'react-native';
import { Button } from '../components/Button.tsx';
import { Icon, type IconName } from '../components/Icon.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { IconButton } from '../components/TopBar.tsx';
import { ShareImage } from '../media/ShareImage.tsx';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import { Badge } from '../wear/components.tsx';
import { conditionsLabel, upperTr } from '../wear/texts.ts';
import type { LikeError } from './hooks.ts';
import { FEED_TEXTS as T, closedJobText, relativeTime } from './texts.ts';
import type { ShareJob } from './types.ts';

const PART = 44;
const FILL = { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 } as const;
const DOUBLE_TAP_MS = 300;
const BIG_HEART_MS = 600;
const CAPTION_LINES = 3;

export function conditionsIconOf(conditions: Share['conditions']): IconName {
  return conditions.type === 'WEATHER' && conditions.precipitation ? 'yagmur' : 'gunes';
}

/** Baş harf dairesi (`.ini`, 40). */
export function Initial({ name, size = 40 }: { name: string; size?: number }) {
  const { colors } = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.initial,
        { width: size, height: size, borderRadius: size / 2, backgroundColor: colors.primarySoft },
      ]}
    >
      <Text style={[styles.initialText, { color: colors.primaryStrong }]}>
        {upperTr(name.trim().charAt(0))}
      </Text>
    </View>
  );
}

function CardHeader({
  name,
  username,
  time,
  onMenu,
  onOpenAuthor,
  testID,
}: {
  name: string;
  username: string;
  time: string;
  onMenu: (() => void) | null;
  /** Ada dokununca kişi profili (P-22; M5b). Kendi paylaşımımda yok. */
  onOpenAuthor: (() => void) | null;
  testID: string;
}) {
  const { colors } = useTheme();
  const identity = (
    <>
      <Initial name={name} />
      <View style={styles.grow}>
        <Text style={[styles.name, { color: colors.text }]} numberOfLines={1}>
          {name}
        </Text>
        <Text style={[styles.caption, { color: colors.textMuted }]} numberOfLines={1}>
          @{username} · {time}
        </Text>
      </View>
    </>
  );
  return (
    <View style={[styles.header, onMenu ? styles.headerWithMenu : null]}>
      {onOpenAuthor ? (
        <Pressable
          testID={`${testID}-author`}
          accessibilityRole="button"
          accessibilityLabel={`${name}, @${username}, ${time}`}
          onPress={onOpenAuthor}
          style={styles.author}
        >
          {identity}
        </Pressable>
      ) : (
        identity
      )}
      {onMenu ? (
        <IconButton icon="daha" label={T.more} onPress={onMenu} testID={`${testID}-menu`} />
      ) : null}
    </View>
  );
}

/** Kendi gizli paylaşımının üst kutusu (g5-paylasim-5; karar 37). */
export function HiddenBox({ share }: { share: Share }) {
  const { colors } = useTheme();
  const visibility = share.own?.visibility;
  if (visibility !== 'AUTO_HIDDEN' && visibility !== 'SUSPENSION_HIDDEN') return null;
  const auto = visibility === 'AUTO_HIDDEN';
  const bg = auto ? colors.warningSoft : colors.dangerSoft;
  const fg = auto ? colors.warningStrong : colors.dangerStrong;
  return (
    <View testID={`share-hidden-${visibility}`} style={[styles.hiddenBox, { backgroundColor: bg }]}>
      <Icon name={auto ? 'gozyok' : 'uyari'} color={fg} size={sizes.iconSmall} />
      <Text style={[styles.hiddenText, { color: fg }]}>
        <Text style={styles.bold}>{auto ? T.hiddenAutoTitle : T.hiddenSuspension}</Text>
        {auto ? `\n${T.hiddenAutoBody}` : ''}
      </Text>
    </View>
  );
}

function OfflinePhoto() {
  const { colors } = useTheme();
  return (
    <View
      testID="share-photo-offline"
      style={[styles.placeholder, { backgroundColor: colors.surface2 }]}
    >
      <Icon name="galeri" color={colors.textMuted} />
      <Text style={[styles.small, styles.center, { color: colors.textMuted }]}>
        {T.photoOffline}
      </Text>
    </View>
  );
}

export interface ShareCardProps {
  share: Share;
  /** Kendi paylaşımım (disk önbelleği, bağlantısızken de fotoğraf). */
  own: boolean;
  online: boolean;
  likeError: LikeError | null;
  onToggleLike: () => void;
  onDoubleTapLike: () => void;
  onRetryLike: () => void;
  onOpenLikes: () => void;
  /** Açıklama kesildiyse P-02 (ayrıntıda `null`: açıklama tam görünür). */
  onOpenDetail: (() => void) | null;
  /** ⋯ menüsü; menüde satır yoksa `null` (⋯ gösterilmez). */
  onMenu: (() => void) | null;
  /** Kart içi ek kutu (ör. silme sırasında "Bağlantı yok."). */
  footer?: ReactNode;
  /** Yazarın adına dokununca kişi profili (P-22); kendi paylaşımımda verilmez. */
  onOpenAuthor?: (() => void) | null;
}

export function ShareCard({
  share,
  own,
  online,
  likeError,
  onToggleLike,
  onDoubleTapLike,
  onRetryLike,
  onOpenLikes,
  onOpenDetail,
  onMenu,
  footer,
  onOpenAuthor = null,
}: ShareCardProps) {
  const { colors } = useTheme();
  const testID = `share-${share.id}`;
  const [bigHeart, setBigHeart] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const lastTap = useRef(0);
  const heartTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (heartTimer.current) clearTimeout(heartTimer.current);
    },
    [],
  );

  const showPhoto = own || online;
  const onPhotoPress = () => {
    const now = Date.now();
    if (now - lastTap.current < DOUBLE_TAP_MS) {
      lastTap.current = 0;
      onDoubleTapLike();
      setBigHeart(true);
      if (heartTimer.current) clearTimeout(heartTimer.current);
      heartTimer.current = setTimeout(() => setBigHeart(false), BIG_HEART_MS);
    } else {
      lastTap.current = now;
    }
  };

  const onCaptionLayout = (event: TextLayoutEvent) => {
    if (!truncated && event.nativeEvent.lines.length > CAPTION_LINES) setTruncated(true);
  };

  const parts = [...share.items].sort((a, b) => a.position - b.position);
  const name = share.author.displayName;
  const collapsible = onOpenDetail !== null;
  const collapsed = collapsible && truncated;

  const captionText = (
    <Text
      testID={`${testID}-caption`}
      style={[styles.body, { color: colors.text }]}
      numberOfLines={collapsed ? CAPTION_LINES : undefined}
      onTextLayout={collapsible && !truncated ? onCaptionLayout : undefined}
    >
      <Text style={styles.bodyStrong}>{name}</Text> {share.caption}
    </Text>
  );

  return (
    <View
      testID={testID}
      style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
    >
      {own ? <HiddenBox share={share} /> : null}
      <CardHeader
        name={name}
        username={share.author.username}
        time={relativeTime(share.createdAt)}
        onMenu={onMenu}
        onOpenAuthor={own ? null : onOpenAuthor}
        testID={testID}
      />
      <Pressable
        testID={`${testID}-photo`}
        accessible={false}
        onPress={onPhotoPress}
        style={styles.photo}
      >
        {showPhoto && share.photo ? (
          <ShareImage media={share.photo} size="large" own={own} />
        ) : showPhoto ? (
          <View style={[styles.fill, { backgroundColor: colors.surface2 }]} />
        ) : (
          <OfflinePhoto />
        )}
        {bigHeart ? (
          <View style={styles.bigHeart} pointerEvents="none" testID={`${testID}-big-heart`}>
            <Icon name="kalp" color={colors.like} fill={colors.like} size={96} />
          </View>
        ) : null}
      </Pressable>
      <View style={styles.badgeRow}>
        <Badge
          tone="primary"
          icon={conditionsIconOf(share.conditions)}
          text={conditionsLabel(share.conditions, share.activity)}
        />
      </View>
      {parts.length > 0 && showPhoto ? (
        <View style={styles.parts} accessibilityRole="list" accessibilityLabel={T.partsLabel}>
          {parts.map((part) => (
            <View
              key={`${part.position}-${part.copy.mediaId}`}
              accessible
              accessibilityLabel={
                (ITEM_CATEGORY_LABELS_TR[part.category] as string | undefined) ?? ''
              }
              style={[styles.part, { backgroundColor: colors.surface2 }]}
            >
              <ShareImage media={part.copy} size="small" own={own} />
            </View>
          ))}
        </View>
      ) : null}
      <View style={styles.likeRow}>
        <Pressable
          testID={`${testID}-like`}
          accessibilityRole="button"
          accessibilityLabel={share.likedByMe ? T.unlike : T.like}
          accessibilityState={{ selected: share.likedByMe }}
          onPress={onToggleLike}
          style={({ pressed }) => [styles.heart, pressed && { backgroundColor: colors.surface2 }]}
        >
          <Icon
            name="kalp"
            color={share.likedByMe ? colors.like : colors.text}
            fill={share.likedByMe ? colors.like : undefined}
          />
        </Pressable>
        {share.likeCount > 0 ? (
          <Pressable
            testID={`${testID}-likes`}
            accessibilityRole="button"
            onPress={onOpenLikes}
            style={styles.likesButton}
          >
            <Text style={[styles.bodyStrong, { color: colors.text }]}>
              {T.likes(share.likeCount)}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {likeError ? (
        <View style={styles.boxPad}>
          {likeError.kind === 'offline' || likeError.kind === 'api' ? (
            <MessageBox
              kind="err"
              icon={likeError.kind === 'offline' ? 'baglantiyok' : 'uyari'}
              text={likeError.kind === 'offline' ? T.offline : likeError.text}
              testID={`${testID}-like-${likeError.kind === 'offline' ? 'offline' : 'error'}`}
            >
              <Button
                label={T.retry}
                variant="secondary"
                small
                icon="yenile"
                onPress={onRetryLike}
                testID={`${testID}-like-retry`}
              />
            </MessageBox>
          ) : (
            <MessageBox
              kind="err"
              icon="uyari"
              text={T.notFound}
              testID={`${testID}-like-missing`}
            />
          )}
        </View>
      ) : null}
      {share.caption.length > 0 ? (
        collapsed ? (
          <Pressable
            testID={`${testID}-more`}
            accessibilityRole="button"
            accessibilityLabel={T.readMoreLabel}
            onPress={onOpenDetail ?? undefined}
            style={styles.captionBlock}
          >
            {captionText}
            <Text style={[styles.body, { color: colors.primary }]}>… {T.readMore}</Text>
          </Pressable>
        ) : (
          <View style={styles.captionBlock}>{captionText}</View>
        )
      ) : (
        <View style={styles.captionSpacer} />
      )}
      {footer ? <View style={styles.boxPad}>{footer}</View> : null}
    </View>
  );
}

/** Kendi gönderilen / işlenen paylaşımının kartı (g5-paylasim-3; akışın en üstünde). */
export function PendingShareCard({
  job,
  name,
  username,
  online,
  retryable,
  onRetry,
}: {
  job: ShareJob;
  name: string;
  username: string;
  online: boolean;
  /** Yerel fotoğraf telefonda ve 24 saatlik pencere açık. */
  retryable: boolean;
  onRetry: () => void;
}) {
  const { colors } = useTheme();
  const testID = `pending-share-${job.wearLogId}`;
  const failed = job.state === 'failed' || job.state === 'closed';
  const waiting = !failed && job.state !== 'processing' && !online;
  let pill: ReactNode;
  if (failed) {
    pill = (
      <>
        <Icon name="uyari" color={colors.danger} size={sizes.iconSmall} />
        <Text style={[styles.pillText, { color: colors.danger }]}>{T.failedPill}</Text>
      </>
    );
  } else if (waiting) {
    pill = (
      <>
        <Icon name="baglantiyok" color={colors.text} size={sizes.iconSmall} />
        <Text style={[styles.pillText, { color: colors.text }]}>{T.waiting}</Text>
      </>
    );
  } else {
    pill = (
      <>
        <ActivityIndicator size="small" color={colors.primary} />
        <Text style={[styles.pillText, { color: colors.text }]}>{T.sharing}</Text>
      </>
    );
  }
  const closed = job.state === 'closed' || (job.state === 'failed' && !retryable);
  return (
    <View
      testID={testID}
      style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
    >
      <CardHeader
        name={name}
        username={username}
        time={T.now}
        onMenu={null}
        onOpenAuthor={null}
        testID={testID}
      />
      <View style={styles.pendingPhoto}>
        {job.fileUri ? (
          <Image
            source={{ uri: job.fileUri }}
            cachePolicy="none"
            contentFit="cover"
            accessible={false}
            style={[styles.fill, styles.dim]}
          />
        ) : (
          <View style={[styles.fill, { backgroundColor: colors.surface2 }]} />
        )}
        <View style={styles.pillWrap}>
          <View
            accessibilityRole="text"
            accessibilityLiveRegion="polite"
            testID={`${testID}-${failed ? 'failed' : waiting ? 'waiting' : 'sharing'}`}
            style={[styles.pill, { backgroundColor: colors.surface }]}
          >
            {pill}
          </View>
        </View>
      </View>
      <View style={[styles.badgeRow, styles.pendingBadge]}>
        <Badge
          tone="primary"
          icon={conditionsIconOf(job.conditions)}
          text={conditionsLabel(job.conditions, job.activity)}
        />
      </View>
      {waiting ? (
        <Text style={[styles.small, styles.boxPad, { color: colors.textMuted }]}>
          {T.waitingHelp}
        </Text>
      ) : null}
      {failed ? (
        <View style={styles.boxPad}>
          {closed ? (
            <MessageBox
              kind="err"
              icon="uyari"
              text={closedJobText(job)}
              testID={`${testID}-closed`}
            />
          ) : (
            <MessageBox kind="err" icon="uyari" text={T.failed}>
              <Button
                label={T.retry}
                variant="secondary"
                small
                icon="yenile"
                onPress={onRetry}
                testID={`${testID}-retry`}
              />
            </MessageBox>
          )}
        </View>
      ) : null}
    </View>
  );
}

/** Akış iskeleti (g5 `iskeletKart`). */
export function ShareCardSkeleton() {
  const { colors } = useTheme();
  const sk = { backgroundColor: colors.surface3 };
  return (
    <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <View style={styles.skHeader}>
        <View style={[styles.skCircle, sk]} />
        <View style={styles.skLines}>
          <View style={[styles.skLine, { width: 140, height: 16 }, sk]} />
          <View style={[styles.skLine, { width: 100, height: 12 }, sk]} />
        </View>
      </View>
      <View style={[styles.skPhoto, sk]} />
      <View style={styles.skFooter}>
        <View style={[styles.skLine, { width: 120, height: 20 }, sk]} />
        <View style={[styles.skLine, { width: 220, height: 14 }, sk]} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: radius.lg, overflow: 'hidden' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm,
    paddingLeft: spacing.md,
    paddingRight: spacing.md,
  },
  headerWithMenu: { paddingRight: spacing.xs },
  author: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: sizes.minTouch,
  },
  initial: { alignItems: 'center', justifyContent: 'center' },
  initialText: { fontSize: 16, fontWeight: '700' },
  grow: { flex: 1 },
  name: { ...typography.bodyStrong },
  caption: { ...typography.caption },
  small: { ...typography.small },
  center: { textAlign: 'center' },
  bold: { fontWeight: '700' },
  body: { ...typography.body },
  bodyStrong: { ...typography.bodyStrong },
  hiddenBox: { flexDirection: 'row', gap: sizes.boxGap, padding: spacing.md },
  hiddenText: { ...typography.small, flex: 1 },
  photo: { width: '100%', aspectRatio: 4 / 5 },
  fill: { width: '100%', height: '100%' },
  placeholder: {
    ...FILL,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    padding: spacing.xxl,
  },
  bigHeart: { ...FILL, alignItems: 'center', justifyContent: 'center' },
  badgeRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingTop: 10,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.xs,
  },
  pendingBadge: { paddingBottom: spacing.sm },
  parts: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    paddingVertical: 6,
    paddingHorizontal: spacing.md,
  },
  part: { width: PART, height: PART, borderRadius: radius.sm, overflow: 'hidden' },
  likeRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6 },
  heart: {
    width: sizes.iconButton,
    height: sizes.iconButton,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  likesButton: { minHeight: sizes.minTouch, justifyContent: 'center', paddingHorizontal: 4 },
  captionBlock: { paddingHorizontal: spacing.md, paddingBottom: 14, minHeight: sizes.minTouch },
  captionSpacer: { height: spacing.sm },
  boxPad: { paddingHorizontal: spacing.md, paddingBottom: spacing.md },
  pendingPhoto: {
    width: '100%',
    aspectRatio: 4 / 5,
    maxHeight: 300,
    overflow: 'hidden',
  },
  dim: { opacity: 0.45 },
  pillWrap: { ...FILL, alignItems: 'center', justifyContent: 'center' },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderRadius: 22,
    paddingHorizontal: spacing.lg,
    height: sizes.minTouch,
  },
  pillText: { fontSize: 15, fontWeight: '600' },
  skHeader: { flexDirection: 'row', gap: spacing.md, padding: spacing.md, alignItems: 'center' },
  skCircle: { width: 40, height: 40, borderRadius: 20 },
  skLines: { gap: spacing.sm, flex: 1 },
  skLine: { borderRadius: radius.sm },
  skPhoto: { height: 260 },
  skFooter: { gap: spacing.sm, padding: spacing.md },
});

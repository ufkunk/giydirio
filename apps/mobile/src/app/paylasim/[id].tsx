// P-02 Paylaşım ayrıntısı (g5-paylasim-5; sözleşme 12.4): üst bar "Paylaşım" + geri; kart açıklamanın
// tamamıyla. Önbellekte (akış / Paylaşımlarım) varsa hemen gösterilir, 12.4 ile yenilenir.
// `404`: "Bulunamadı." + "Bu paylaşım silinmiş ya da artık görünmüyor olabilir." + "Akışa dön".
// Kendi gizli paylaşımımda üst kutu (ShareCard `HiddenBox`). Silinince geri dönülür; yazar
// engellenince ya da paylaşım şikayet edilince (M6b) de geri dönülür.
import type { Share } from '@kombin/contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiError, NetworkError } from '../../api/errors.ts';
import { useMe } from '../../api/me.ts';
import { Button } from '../../components/Button.tsx';
import { MessageBox } from '../../components/MessageBox.tsx';
import { TopBar } from '../../components/TopBar.tsx';
import { blockedAuthorOf, isShareGone, useLeaveAfterModeration } from '../../moderation/events.ts';
import { useIsOnline } from '../../network/online.ts';
import { StateBlock } from '../../outfit/StateBlock.tsx';
import { SHARE_KEYS, fetchShare } from '../../share/api.ts';
import { findShare, useLikeActions } from '../../share/hooks.ts';
import { LikesSheet } from '../../share/LikesSheet.tsx';
import { ShareCard, ShareCardSkeleton } from '../../share/ShareCard.tsx';
import { useShareActions } from '../../share/ShareMenu.tsx';
import { DETAIL_TEXTS as T, FEED_TEXTS } from '../../share/texts.ts';
import { useTheme } from '../../theme/theme.ts';
import { spacing } from '../../theme/tokens.ts';

export default function ShareDetailScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const id = typeof params.id === 'string' ? params.id : '';
  const router = useRouter();
  const client = useQueryClient();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const online = useIsOnline();
  const me = useMe(true);
  const likes = useLikeActions();
  const [likersOpen, setLikersOpen] = useState(false);

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, [router]);

  const actions = useShareActions({ showToast: null, onDeleted: leave });

  const query = useQuery({
    queryKey: SHARE_KEYS.share(id),
    queryFn: ({ signal }) => fetchShare(id, signal),
    refetchOnMount: 'always',
  });
  // Beğeni ve açıklama değişikliği önbellekteki kopyaya da işlenir (hooks.updateShareEverywhere).
  const cached: Share | undefined = query.data ?? findShare(client, id);
  // Yazar engellendi ya da paylaşım şikayet edildi (M-01 / M-02): açık ekran kapanır.
  // Engelde önbellekteki kopya hemen silinir; yazar o zaman engel kaydından bilinir.
  const authorId = cached?.author.id ?? blockedAuthorOf(id);
  useLeaveAfterModeration({ userId: authorId, shareId: id }, leave);
  // Bu oturumda gizlenen / yazarı engellenen paylaşım, bağlantı yokken önbellekte kalmış bir
  // kopyadan da gösterilmez (Kugisaki M6b K-1).
  const gone = isShareGone(id, authorId);
  const share = gone ? undefined : cached;
  const notFound = gone || (query.error instanceof ApiError && query.error.status === 404);

  let body;
  if (notFound) {
    body = (
      <StateBlock
        icon="gozyok"
        title={T.notFoundTitle}
        body={T.notFoundBody}
        testID="share-not-found"
      >
        <Button
          label={T.backToFeed}
          variant="secondary"
          onPress={() => {
            if (router.canDismiss()) router.dismissAll();
            router.navigate('/');
          }}
          testID="share-back-to-feed"
        />
      </StateBlock>
    );
  } else if (share) {
    const own = share.own !== null || share.author.id === me.data?.id;
    body = (
      <ShareCard
        share={share}
        own={own}
        online={online}
        likeError={likes.errors.get(share.id) ?? null}
        onToggleLike={() => likes.toggle(share)}
        onDoubleTapLike={() => likes.like(share)}
        onRetryLike={() => likes.retry(share)}
        onOpenLikes={() => setLikersOpen(true)}
        onOpenDetail={null}
        onMenu={actions.menuFor(share, own)}
        footer={actions.footerFor(share)}
        onOpenAuthor={() => router.push(`/kisi/${share.author.id}`)}
      />
    );
  } else if (query.isError) {
    const offline = !online || query.error instanceof NetworkError;
    body = (
      <MessageBox
        kind="err"
        icon={offline ? 'baglantiyok' : 'uyari'}
        text={offline ? FEED_TEXTS.offline : FEED_TEXTS.error}
        testID="share-error"
      >
        <Button
          label={FEED_TEXTS.retry}
          variant="secondary"
          small
          icon="yenile"
          onPress={() => void query.refetch()}
        />
      </MessageBox>
    );
  } else {
    body = (
      <View testID="share-loading" accessibilityLabel={FEED_TEXTS.loading}>
        <ShareCardSkeleton />
      </View>
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <TopBar title={T.title} onBack={leave} />
      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.lg }]}
      >
        {body}
      </ScrollView>
      <LikesSheet
        shareId={likersOpen && share ? share.id : null}
        count={share?.likeCount ?? 0}
        onClose={() => setLikersOpen(false)}
        onOpenUser={(userId) => {
          setLikersOpen(false);
          router.push(`/kisi/${userId}`);
        }}
      />
      {actions.elements}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { paddingHorizontal: spacing.lg },
});

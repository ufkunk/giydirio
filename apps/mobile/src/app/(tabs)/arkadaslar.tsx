// P-20 Arkadaşlar (sekme; g5-paylasim-8, 360; KOMBIN-ARKADAS-01..03; sözleşme 7.4, 7.6, 7.10, 7.11).
// - Büyük başlık "Arkadaşlar"; arama kutusu (dokununca P-21 tam ekran arama).
// - "Arkadaşlarım | İstekler (sayı rozeti, 6.8)" bölüm seçici.
// - Arkadaşlarım (7.4): görünen ada göre Türkçe alfabetik (sunucu sırası), sayfalı; satıra dokununca
//   P-22. Boş: "Henüz arkadaşın yok" + "Arkadaş ara". Aşağı çekince yenilenir; profildeki arkadaş
//   sayısı da yenilenir (`me`, sözleşme 6.1).
// - İstekler (7.6): en yeniden eskiye, "@kul · zaman", Reddet / Kabul et (iyimser, onaysız;
//   social/hooks `useIncomingActions`). Boş: "Bekleyen istek yok".
// - Okunan ekran: bağlantısızken son kaydedilen hâl (şerit kök yerleşimde). Hata: kutu + "Tekrar
//   dene" (429'da `Retry-After` dolana kadar pasif). Yükleniyor: iskelet satırlar.
// - Sekme her açıldığında rozetler (6.8) yenilenir.
import { useQueryClient } from '@tanstack/react-query';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useMemo, useState, type ReactElement } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { isApiError } from '../../api/errors.ts';
import { Button } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Segmented } from '../../components/Segmented.tsx';
import { useIsOnline } from '../../network/online.ts';
import { StateBlock } from '../../outfit/StateBlock.tsx';
import { ME_QUERY_KEY } from '../../session/userData.ts';
import { relativeTime } from '../../share/texts.ts';
import { SOCIAL_KEYS, type Friend, type IncomingRequest } from '../../social/api.ts';
import { useBadges, useRefreshBadges } from '../../social/badges.ts';
import { useFriends, useIncomingActions, useIncomingRequests } from '../../social/hooks.ts';
import {
  ListError,
  PersonSkeleton,
  ProblemBox,
  cardEdge,
  useInvalidCursorReset,
} from '../../social/ListParts.tsx';
import { FriendsBadge, PersonRow } from '../../social/PersonRow.tsx';
import { FRIENDS_TEXTS as T } from '../../social/texts.ts';
import { useTheme } from '../../theme/theme.ts';
import { sizes, spacing, typography } from '../../theme/tokens.ts';
import { PageFooter } from '../../wear/components.tsx';

type Section = 'friends' | 'requests';

export default function FriendsScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const badges = useBadges();
  const refreshBadges = useRefreshBadges();
  const [section, setSection] = useState<Section>('friends');
  // Ekran düzeyinde: bölüm değişince süren kabul / retin iyimser hâli ve hata kutusu kaybolmaz.
  const online = useIsOnline();
  const incomingActions = useIncomingActions(online);

  useFocusEffect(
    useCallback(() => {
      refreshBadges();
    }, [refreshBadges]),
  );

  const pending = badges.pendingFriendRequests;
  const header = (
    <View style={styles.headerPad}>
      <SearchEntry onPress={() => router.push('/arkadas-ara')} />
      <View style={styles.segPad}>
        <Segmented
          value={section}
          onChange={setSection}
          options={[
            { value: 'friends', label: T.friendsTab, testID: 'friends-tab-list' },
            {
              value: 'requests',
              label: T.requestsTab,
              count: pending,
              accessibilityLabel:
                pending > 0 ? `${T.requestsTab}, ${T.pendingLabel(pending)}` : T.requestsTab,
              testID: 'friends-tab-requests',
            },
          ]}
        />
      </View>
    </View>
  );

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <View style={styles.topBar}>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
          {T.title}
        </Text>
      </View>
      {section === 'friends' ? (
        <FriendsList header={header} />
      ) : (
        <RequestsList header={header} actions={incomingActions} />
      )}
    </View>
  );
}

function SearchEntry({ onPress }: { onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID="friends-search"
      accessibilityRole="search"
      accessibilityLabel={T.searchPlaceholder}
      onPress={onPress}
      style={[styles.search, { backgroundColor: colors.surface, borderColor: colors.borderStrong }]}
    >
      <Icon name="ara" color={colors.textMuted} size={sizes.iconSmall} />
      <Text style={[styles.placeholder, { color: colors.textFaint }]}>{T.searchPlaceholder}</Text>
    </Pressable>
  );
}

// ---------- Arkadaşlarım ----------

function FriendsList({ header }: { header: ReactElement }) {
  const { colors } = useTheme();
  const router = useRouter();
  const client = useQueryClient();
  const online = useIsOnline();
  const query = useFriends();
  const friends = useMemo(() => {
    const seen = new Set<string>();
    const all: Friend[] = [];
    for (const page of query.data?.pages ?? []) {
      for (const friend of page.items) {
        if (seen.has(friend.id)) continue;
        seen.add(friend.id);
        all.push(friend);
      }
    }
    return all;
  }, [query.data]);
  const nextPageError = query.isFetchNextPageError ? query.error : null;
  useInvalidCursorReset(nextPageError, SOCIAL_KEYS.friends);

  let empty: ReactElement | undefined;
  if (friends.length === 0) {
    if (query.isSuccess && !query.hasNextPage) {
      empty = (
        <StateBlock icon="arkadas" title={T.emptyTitle} body={T.emptyBody} testID="friends-empty">
          <Button
            label={T.searchFriends}
            icon="ara"
            onPress={() => router.push('/arkadas-ara')}
            testID="friends-empty-search"
          />
        </StateBlock>
      );
    } else if (query.isError || (!online && query.isPending)) {
      empty = (
        <ListError
          error={query.error}
          errorUpdatedAt={query.errorUpdatedAt}
          offline={!online}
          onRetry={() => void query.refetch()}
          testID="friends-error"
        />
      );
    } else {
      empty = <PersonSkeleton testID="friends-loading" label={T.loading} />;
    }
  }

  return (
    <FlatList
      key="friends"
      testID="friends-list"
      data={friends}
      keyExtractor={(friend) => friend.id}
      contentContainerStyle={styles.list}
      ListHeaderComponent={header}
      ListEmptyComponent={empty}
      ListFooterComponent={
        <PageFooter
          loading={query.isFetchingNextPage}
          error={isApiError(nextPageError, 'INVALID_CURSOR') ? null : nextPageError}
          onRetry={() => void query.fetchNextPage()}
          testID="friends-next"
        />
      }
      onEndReachedThreshold={0.5}
      onEndReached={() => {
        if (query.hasNextPage && !query.isFetchingNextPage && !query.isFetchNextPageError) {
          void query.fetchNextPage();
        }
      }}
      refreshControl={
        <RefreshControl
          refreshing={query.isRefetching && !query.isFetchingNextPage}
          onRefresh={() => {
            void query.refetch();
            // Profildeki arkadaş sayısı da yenilenir (sözleşme 6.1 istemci kuralı).
            void client.invalidateQueries({ queryKey: ME_QUERY_KEY });
          }}
        />
      }
      renderItem={({ item, index }) => (
        <View style={cardEdge(colors, index, friends.length)}>
          <PersonRow
            user={item.user}
            first={index === 0}
            onPress={() => router.push(`/kisi/${item.user.id}`)}
            actions={<Icon name="ileri" color={colors.textMuted} size={sizes.iconSmall} />}
            testID={`friend-${item.user.id}`}
          />
        </View>
      )}
    />
  );
}

// ---------- İstekler ----------

function RequestsList({
  header,
  actions,
}: {
  header: ReactElement;
  actions: ReturnType<typeof useIncomingActions>;
}) {
  const { colors } = useTheme();
  const router = useRouter();
  const online = useIsOnline();
  const query = useIncomingRequests();
  const requests = useMemo(() => {
    const seen = new Set<string>();
    const all: IncomingRequest[] = [];
    for (const page of query.data?.pages ?? []) {
      for (const request of page.items) {
        if (seen.has(request.id)) continue;
        seen.add(request.id);
        all.push(request);
      }
    }
    return all;
  }, [query.data]);
  const nextPageError = query.isFetchNextPageError ? query.error : null;
  useInvalidCursorReset(nextPageError, SOCIAL_KEYS.incoming);

  let empty: ReactElement | undefined;
  if (requests.length === 0) {
    if (query.isSuccess && !query.hasNextPage) {
      empty = <StateBlock icon="arkadas" title={T.noRequests} testID="requests-empty" />;
    } else if (query.isError || (!online && query.isPending)) {
      empty = (
        <ListError
          error={query.error}
          errorUpdatedAt={query.errorUpdatedAt}
          offline={!online}
          onRetry={() => void query.refetch()}
          testID="requests-error"
        />
      );
    } else {
      empty = <PersonSkeleton testID="requests-loading" label={T.loading} />;
    }
  }

  return (
    <FlatList
      key="requests"
      testID="requests-list"
      data={requests}
      extraData={[actions.outcomes, actions.problems]}
      keyExtractor={(request) => request.id}
      contentContainerStyle={styles.list}
      ListHeaderComponent={header}
      ListEmptyComponent={empty}
      ListFooterComponent={
        <PageFooter
          loading={query.isFetchingNextPage}
          error={isApiError(nextPageError, 'INVALID_CURSOR') ? null : nextPageError}
          onRetry={() => void query.fetchNextPage()}
          testID="requests-next"
        />
      }
      onEndReachedThreshold={0.5}
      onEndReached={() => {
        if (query.hasNextPage && !query.isFetchingNextPage && !query.isFetchNextPageError) {
          void query.fetchNextPage();
        }
      }}
      refreshControl={
        <RefreshControl
          refreshing={query.isRefetching && !query.isFetchingNextPage}
          onRefresh={() => {
            void query.refetch().then(() => actions.resetOutcomes());
          }}
        />
      }
      renderItem={({ item, index }) => {
        const accepted = item.accepted === true || actions.outcomes.get(item.id) === 'accepted';
        const problem = actions.problems.get(item.id);
        const time = relativeTime(item.createdAt);
        return (
          <View style={cardEdge(colors, index, requests.length)}>
            <PersonRow
              user={item.sender}
              first={index === 0}
              subtitle={time ? `@${item.sender.username} · ${time}` : `@${item.sender.username}`}
              onPress={() => router.push(`/kisi/${item.sender.id}`)}
              below={!accepted}
              actions={
                accepted ? (
                  <FriendsBadge testID={`request-${item.id}-friends`} />
                ) : (
                  <>
                    <Button
                      label={T.reject}
                      variant="secondary"
                      small
                      onPress={() => void actions.act(item, 'reject')}
                      style={styles.flex}
                      accessibilityLabel={`${T.reject}, ${item.sender.displayName}`}
                      testID={`request-${item.id}-reject`}
                    />
                    <Button
                      label={T.accept}
                      small
                      onPress={() => void actions.act(item, 'accept')}
                      style={styles.flex}
                      accessibilityLabel={`${T.accept}, ${item.sender.displayName}`}
                      testID={`request-${item.id}-accept`}
                    />
                  </>
                )
              }
              footer={
                problem ? (
                  <ProblemBox
                    problem={problem.problem}
                    onRetry={() => void actions.act(item, problem.action)}
                    testID={`request-${item.id}-problem`}
                  />
                ) : null
              }
              testID={`request-${item.id}`}
            />
          </View>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  topBar: {
    minHeight: sizes.topBar,
    justifyContent: 'center',
    paddingLeft: spacing.lg,
    paddingRight: sizes.topBarPad,
  },
  title: { ...typography.title },
  headerPad: { paddingBottom: spacing.md },
  segPad: { paddingTop: spacing.xs },
  search: {
    height: 44,
    borderRadius: 22,
    borderWidth: sizes.borderStrongWidth,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: 14,
    paddingRight: spacing.xs,
    marginTop: spacing.xs,
    marginBottom: spacing.sm,
  },
  placeholder: { ...typography.body, flex: 1 },
  list: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xxl },
  flex: { flex: 1 },
});

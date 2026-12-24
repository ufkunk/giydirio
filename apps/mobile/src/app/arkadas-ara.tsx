// P-21 Kullanıcı arama (g5-paylasim-9, 360; KOMBIN-ARKADAS-01; sözleşme 7.1, 7.8-7.10).
// - Tam ekran, arama kutusu odakta (klavye açık) + "Vazgeç" (P-20'ye döner; iOS kaydırma ve Android
//   geri tuşu da yığından döner).
// - Yalnız kullanıcı adının başıyla aranır; 3 karakterden önce istek yok ("Aramak için…" ipucu).
//   Yazmayı bırakınca (300 ms) aranır; arama sürerken eski sonuçlar soluk kalır + "Aranıyor…".
// - Sonuçlar (en çok 20): `relationship.status`'a göre "Arkadaş ekle" / "İstek gönderildi" (onaysız
//   geri çekme) / "Kabul et" / "Arkadaşsınız" rozeti. Satıra dokununca P-22.
// - Sonuç yok: "Kullanıcı bulunamadı". 429 (arama): API metni, `Retry-After` dolana kadar yeni arama
//   gönderilmez. Bağlantı yok: kutu + "Tekrar dene".
// - Eylem hataları listenin üstünde tek kutu: `FRIEND_REQUEST_LIMIT`, `ALREADY_FRIENDS` (düğme
//   rozete döner), `404`, bağlantı yok ("Tekrar dene" son eylemi yineler).
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiError } from '../api/errors.ts';
import { useMe } from '../api/me.ts';
import { useRemainingSeconds } from '../auth/useRemaining.ts';
import { Button } from '../components/Button.tsx';
import { Icon } from '../components/Icon.tsx';
import { IconButton } from '../components/TopBar.tsx';
import { useIsOnline } from '../network/online.ts';
import { StateBlock } from '../outfit/StateBlock.tsx';
import {
  SEARCH_MAX_LENGTH,
  SEARCH_MIN_LENGTH,
  useDebounced,
  useRelationshipActions,
  useUserSearch,
} from '../social/hooks.ts';
import { ListError, ProblemBox, cardEdge, rateLimitUntil } from '../social/ListParts.tsx';
import { PersonRow, RelationshipControl } from '../social/PersonRow.tsx';
import { useSearchLock } from '../social/searchLock.ts';
import { SEARCH_TEXTS as T } from '../social/texts.ts';
import { useTheme } from '../theme/theme.ts';
import { sizes, spacing, typography } from '../theme/tokens.ts';

export default function UserSearchScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const online = useIsOnline();
  const [text, setText] = useState('');
  const q = useDebounced(text.trim());
  // 429 (arama): `Retry-After` dolana kadar yeni arama gönderilmez (başka sorgu yazılsa da, ekran
  // kapanıp açılsa da). Kilit bellekte, kullanıcıya bağlı (social/searchLock).
  const me = useMe(true);
  const { lock: rate, set: setRate } = useSearchLock(me.data?.id ?? null);
  const locked = useRemainingSeconds(rate ? rateLimitUntil(rate.error, rate.at) : null) > 0;
  const query = useUserSearch(q, locked);
  const actions = useRelationshipActions();
  const searchError = query.error;
  const searchErrorAt = query.errorUpdatedAt;
  useEffect(() => {
    if (searchError instanceof ApiError && searchError.status === 429) {
      setRate(searchError, searchErrorAt);
    }
  }, [searchError, searchErrorAt, setRate]);

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/arkadaslar');
  }, [router]);

  const short = text.trim().length < SEARCH_MIN_LENGTH;
  const results = short ? [] : (query.data ?? []);
  const searching = !short && (query.isFetching || q !== text.trim()) && !locked;
  const settled = !short && q === text.trim() && query.isSuccess && !query.isPlaceholderData;
  const rateLimited = query.error instanceof ApiError && query.error.status === 429;

  let status = null;
  if (locked && rate) {
    status = (
      <View style={styles.box}>
        <ListError
          error={rate.error}
          errorUpdatedAt={rate.at}
          offline={false}
          onRetry={() => void query.refetch()}
          testID="search-error"
        />
      </View>
    );
  } else if (short) {
    status = (
      <View style={styles.hint} testID="search-hint">
        <Icon name="bilgi" color={colors.textMuted} size={sizes.iconInline} />
        <Text style={[styles.small, styles.grow, { color: colors.textMuted }]}>{T.hint}</Text>
      </View>
    );
  } else if (query.isError && !query.isFetching && (rateLimited || results.length === 0)) {
    status = (
      <View style={styles.box}>
        <ListError
          error={query.error}
          errorUpdatedAt={query.errorUpdatedAt}
          offline={!online}
          onRetry={() => void query.refetch()}
          testID="search-error"
        />
      </View>
    );
  } else if (settled && results.length === 0) {
    status = (
      <StateBlock icon="ara" title={T.noResultTitle} body={T.noResultBody} testID="search-empty" />
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <View style={styles.searchRow}>
        <View
          style={[styles.search, { backgroundColor: colors.surface, borderColor: colors.primary }]}
        >
          <Icon name="ara" color={colors.textMuted} size={sizes.iconSmall} />
          <TextInput
            testID="search-input"
            value={text}
            onChangeText={setText}
            placeholder={T.placeholder}
            placeholderTextColor={colors.textFaint}
            accessibilityLabel={T.placeholder}
            autoFocus
            autoCorrect={false}
            autoCapitalize="none"
            autoComplete="off"
            maxLength={SEARCH_MAX_LENGTH}
            returnKeyType="search"
            style={[styles.input, { color: colors.text }]}
          />
          {text ? (
            <IconButton
              icon="kapat"
              label={T.clear}
              onPress={() => setText('')}
              testID="search-clear"
            />
          ) : null}
        </View>
        <Button label={T.cancel} variant="text" onPress={leave} testID="search-cancel" />
      </View>
      {actions.problem ? (
        <View style={styles.box}>
          <ProblemBox
            problem={actions.problem.problem}
            onRetry={actions.retry}
            testID="search-action-problem"
          />
        </View>
      ) : null}
      {searching ? (
        <View style={styles.searching} testID="search-searching">
          <ActivityIndicator color={colors.primary} />
          <Text style={[styles.body, { color: colors.text }]}>{T.searching}</Text>
        </View>
      ) : null}
      {status}
      <FlatList
        testID="search-results"
        accessibilityLabel={T.results}
        data={results}
        extraData={actions.busy}
        keyExtractor={(row) => row.user.id}
        keyboardShouldPersistTaps="handled"
        style={searching && results.length > 0 ? styles.dim : undefined}
        contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + spacing.lg }]}
        renderItem={({ item, index }) => (
          <View style={cardEdge(colors, index, results.length)}>
            <PersonRow
              user={item.user}
              first={index === 0}
              onPress={() => router.push(`/kisi/${item.user.id}`)}
              actions={
                <RelationshipControl
                  userId={item.user.id}
                  relationship={item.relationship}
                  busy={actions.busy === item.user.id}
                  disabled={actions.busy !== null}
                  onAction={(action) => void actions.run(action)}
                  testID={`search-${item.user.id}`}
                />
              }
              testID={`search-row-${item.user.id}`}
            />
          </View>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm,
  },
  search: {
    flex: 1,
    height: 44,
    borderRadius: 22,
    borderWidth: sizes.borderFocusWidth,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: 14,
    paddingRight: spacing.xs,
  },
  input: { ...typography.body, flex: 1, paddingVertical: 0 },
  hint: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  small: { ...typography.small },
  body: { ...typography.body },
  grow: { flex: 1 },
  box: { paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
  searching: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  list: { paddingHorizontal: spacing.lg, paddingTop: spacing.xs },
  dim: { opacity: 0.5 },
});

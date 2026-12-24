// M-04 Şikayet kaydı ayrıntısı (g6-ayarlar-10, -11, -360; akis.md M-04; KOMBIN-MODERASYON-03,
// NFR-02; sözleşme 16.2-16.5, 9.1). M-03 satırından açılır; yalnız MODERATOR / OWNER.
// - Açılış: `GET /moderation/cases/{id}` her başarılı çağrıda görüntüleme kaydı yazar; bu yüzden en
//   üstte "Bu kaydı açtığın kaydedildi." ve sorgu kendiliğinden yinelenmez (odak / bağlantı dönüşü
//   yok; yalnız "Tekrar dene" ve `409 ACTION_NOT_AVAILABLE` sonrası). Kayıt önbellekten gösterilmez,
//   kalıcı önbelleğe yazılmaz, ekrandan çıkınca bellekten düşer; medya önbelleksiz yüklenir.
// - Başlık: tür kutusu (kullanıcı kaydında baş harf + görünen ad), @ad, "Paylaşım şikayeti · n
//   şikayet", kalan süre + işaretler, "İlk şikayet: …".
// - Paylaşım kaydı: fotoğraf, parça kopyaları, açıklama, "Paylaşıldı: …". İçerik silinmişse kutu.
//   Kullanıcı kaydı: şikayet edene görünen paylaşımlar ızgarası (dokununca büyük görünüm, açıklama
//   ve kopyalarla, ızgaranın altında); yoksa "Şikayet edene görünen paylaşım yok."
// - Şikayetler: neden + açıklama (yoksa "Açıklama yok") + kullanıcı kaydında son 30 gün istek sayısı +
//   tarih. Şikayet eden hiçbir yerde gösterilmez (yanıtta da yok).
// - KARAR: yalnız `availableActions`'taki düğmeler (neden yazılmaz); içeriğin altında, sabit çubuk
//   yok. Her biri onay penceresi açar. Başarı → M-03'e dönülür, kısa bildirim.
// - Eylem hataları (sunucu sırası 404 → 409 CASE_CLOSED → 409 ACTION_NOT_AVAILABLE → 403; K8):
//   pencere kapanınca KARAR'ın üstünde kutu. `404` → "Kayıt açılamadı" görünümü; `CASE_CLOSED` →
//   düğmeler kalkar, "Listeye dön"; `ACTION_NOT_AVAILABLE` → kayıt yeniden yüklenir; `403` →
//   "Bu işlem için yetkin yok." (rol düşmüş olabilir: `me` yeniden okunur); bağlantı yok → "Tekrar
//   dene" aynı eylemi onaylanmış hâliyle yineler. Yineleme `CASE_CLOSED` alırsa ilk deneme kaydı
//   kapatmış olabilir (sonuçlanmış kayıt 16.2'de `404`, ayırt edilemez): bunu söyleyen kutu, akış /
//   arkadaşlar / askıdakiler önbelleği geçersiz kılınır (`afterUncertainCaseClose`).
import { ITEM_CATEGORY_LABELS_TR, type ModerationActionName } from '@kombin/contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiError, NetworkError, isApiError } from '../../api/errors.ts';
import { isAbort, messageFor } from '../../auth/submitErrors.ts';
import { Button } from '../../components/Button.tsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { MessageBox } from '../../components/MessageBox.tsx';
import { TopBar } from '../../components/TopBar.tsx';
import { ShareImage } from '../../media/ShareImage.tsx';
import { CaseBadges, TypeTile, useMinuteNow } from '../../moderation/CaseParts.tsx';
import {
  MODERATION_KEYS,
  fetchCase,
  runCaseAction,
  type CaseDetail,
  type CaseShare,
} from '../../moderation/moderatorApi.ts';
import {
  ACTION_DONE_TEXT,
  afterCaseAction,
  afterForbidden,
  afterUncertainCaseClose,
  forgetCase,
  setCasesFlash,
} from '../../moderation/moderatorState.ts';
import { CASES_TEXTS, CASE_TEXTS as T, caseDateTime, reasonLabel } from '../../moderation/texts.ts';
import { useModeratorGuard } from '../../moderation/useModeratorGuard.ts';
import { useIsOnline } from '../../network/online.ts';
import { StateBlock } from '../../outfit/StateBlock.tsx';
import { Initial } from '../../share/ShareCard.tsx';
import { ListError } from '../../social/ListParts.tsx';
import { useTheme } from '../../theme/theme.ts';
import { radius, spacing, typography } from '../../theme/tokens.ts';

type ActionProblem =
  | { readonly kind: 'offline'; readonly action: ModerationActionName }
  | { readonly kind: 'text'; readonly text: string };

const COPY_SIZE = 44;

export default function CaseDetailScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const id = typeof params.id === 'string' ? params.id : '';
  const router = useRouter();
  const client = useQueryClient();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const online = useIsOnline();
  const now = useMinuteNow();

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/sikayetler');
  }, [router]);
  const guard = useModeratorGuard(leave);
  const { allowed } = guard;

  const query = useQuery({
    queryKey: MODERATION_KEYS.case(id),
    queryFn: ({ signal }) => fetchCase(id, signal),
    enabled: allowed && id !== '',
    // Her başarılı açılış bir VIEW_CASE kaydı yazar: genel kuraldaki otomatik yineleme (ağ hatası /
    // 5xx'te 2 kez) kapalı; yinelemeyi yalnız kişi "Tekrar dene" ile yapar.
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const [confirm, setConfirm] = useState<ModerationActionName | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ActionProblem | null>(null);
  const [closed, setClosed] = useState(false);
  const [gone, setGone] = useState(false);
  const running = useRef(false);
  // Bağlantı koptuğu için sonucu bilinmeyen eylem (istek sunucuya ulaşmış olabilir).
  const unsure = useRef(false);

  const openNotFound = query.error instanceof ApiError && query.error.status === 404;
  const openForbidden = isApiError(query.error, 'FORBIDDEN');
  useEffect(() => {
    if (openNotFound) forgetCase(client, id);
  }, [openNotFound, client, id]);
  useEffect(() => {
    if (!openForbidden) return;
    afterForbidden(client);
    leave();
  }, [openForbidden, client, leave]);

  const runAction = async (action: ModerationActionName) => {
    const detail = query.data;
    if (!detail || running.current) return;
    running.current = true;
    setBusy(true);
    setProblem(null);
    try {
      await runCaseAction(id, action);
      afterCaseAction(client, id, action, shareIdsOf(detail));
      setCasesFlash(ACTION_DONE_TEXT[action]);
      setConfirm(null);
      leave();
    } catch (error) {
      setConfirm(null);
      if (isAbort(error)) return;
      if (error instanceof ApiError) {
        if (error.status === 404) {
          forgetCase(client, id);
          setGone(true);
        } else if (error.code === 'CASE_CLOSED') {
          setClosed(true);
          if (unsure.current) {
            // Önceki deneme kaydı kapatmış olabilir: akış / arkadaşlar / askıdakiler yeniden okunur.
            afterUncertainCaseClose(client, id, shareIdsOf(detail));
            setProblem({ kind: 'text', text: T.caseClosedAfterRetry });
          } else {
            forgetCase(client, id);
            setProblem({ kind: 'text', text: T.caseClosed });
          }
        } else if (error.code === 'ACTION_NOT_AVAILABLE') {
          setProblem({ kind: 'text', text: T.notAvailable });
          // Bu arada içerik ya da hesap silindi: kayıt güncel eylemleriyle yeniden yüklenir.
          void query.refetch();
        } else if (error.code === 'FORBIDDEN') {
          setProblem({ kind: 'text', text: T.forbidden });
          afterForbidden(client);
        } else {
          setProblem({ kind: 'text', text: error.status >= 500 ? T.error : messageFor(error) });
        }
      } else if (error instanceof NetworkError) {
        unsure.current = true;
        setProblem({ kind: 'offline', action });
      } else {
        setProblem({ kind: 'text', text: T.error });
      }
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  let body: ReactNode;
  if (gone || openNotFound) {
    body = (
      <StateBlock
        icon="kalkan"
        tone="warning"
        title={T.notFoundTitle}
        body={T.notFoundBody}
        testID="case-not-found"
      >
        <Button label={T.backToList} variant="secondary" onPress={leave} testID="case-back" />
      </StateBlock>
    );
  } else if (query.data) {
    body = (
      <CaseBody
        detail={query.data}
        now={now}
        closed={closed}
        problem={problem}
        busy={busy}
        onAction={(action) => {
          setProblem(null);
          setConfirm(action);
        }}
        onRetry={(action) => void runAction(action)}
        onBack={leave}
      />
    );
  } else if (guard.meError) {
    // Rol okunamadı: sonsuz iskelet yerine hata + "Tekrar dene" (`me` yeniden okunur).
    body = (
      <View style={styles.pad}>
        <ListError
          error={guard.meError}
          errorUpdatedAt={guard.meErrorUpdatedAt}
          offline={!online}
          onRetry={guard.retryMe}
          testID="case-error"
        />
      </View>
    );
  } else if ((query.isError && !openForbidden) || (!online && query.isPending)) {
    body = (
      <View style={styles.pad}>
        <ListError
          error={query.isError ? query.error : new NetworkError()}
          errorUpdatedAt={query.errorUpdatedAt}
          offline={!online}
          onRetry={() => void query.refetch()}
          testID="case-error"
        />
      </View>
    );
  } else {
    body = <CaseSkeleton />;
  }

  const detail = query.data;
  const isShare = detail?.targetType === 'SHARE';
  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]} testID="screen-case">
      <TopBar title={T.title} onBack={leave} />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xxl }}>
        {body}
      </ScrollView>
      <ConfirmDialog
        visible={confirm !== null && detail !== undefined}
        testID="case-dialog"
        title={
          confirm === 'DISMISS'
            ? T.dismissTitle
            : confirm === 'REMOVE_SHARE'
              ? T.removeTitle
              : T.suspendTitle(detail?.targetUsername ?? '')
        }
        body={
          confirm === 'DISMISS'
            ? T.dismissBody(detail?.reportCount ?? 0, detail?.autoHidden ?? false, isShare)
            : confirm === 'REMOVE_SHARE'
              ? T.removeBody
              : // Hedef moderatörse "Moderatörlük yetkisi de kalkar." (16.2 `targetIsModerator`).
                T.suspendBody(isShare, detail?.targetIsModerator ?? false)
        }
        confirmLabel={
          confirm === 'DISMISS'
            ? T.dismissConfirm
            : confirm === 'REMOVE_SHARE'
              ? T.removeConfirm
              : T.suspendConfirm
        }
        cancelLabel={T.cancel}
        danger={confirm !== 'DISMISS'}
        busy={busy}
        busyLabel={T.working}
        onConfirm={() => {
          if (confirm) void runAction(confirm);
        }}
        onCancel={() => {
          if (running.current) return;
          setConfirm(null);
        }}
      />
    </View>
  );
}

function shareIdsOf(detail: CaseDetail): string[] {
  if (detail.share) return [detail.share.id];
  return detail.user?.shares.map((share) => share.id) ?? [];
}

function CaseBody({
  detail,
  now,
  closed,
  problem,
  busy,
  onAction,
  onRetry,
  onBack,
}: {
  detail: CaseDetail;
  now: number;
  closed: boolean;
  problem: ActionProblem | null;
  busy: boolean;
  onAction: (action: ModerationActionName) => void;
  onRetry: (action: ModerationActionName) => void;
  onBack: () => void;
}) {
  const { colors } = useTheme();
  const isShare = detail.targetType === 'SHARE';
  const actions = closed ? [] : detail.availableActions;
  return (
    <View style={styles.pad}>
      <MessageBox kind="info" icon="bilgi" text={T.opened} testID="case-opened" />
      <CaseHeader detail={detail} now={now} />

      {isShare ? (
        detail.contentDeleted || !detail.share ? (
          detail.contentDeleted ? (
            <View style={styles.block}>
              <MessageBox
                kind="info"
                icon="sil"
                text={T.contentDeleted}
                testID="case-content-deleted"
              />
            </View>
          ) : null
        ) : (
          <>
            <Label text={T.sharedLabel} />
            <ShareCardView share={detail.share} testID="case-share" />
          </>
        )
      ) : (
        <UserShares shares={detail.user?.shares ?? []} />
      )}

      <Label text={T.reportsLabel(detail.reports.length)} />
      <View
        style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
        testID="case-reports"
      >
        {detail.reports.map((report, index) => (
          <View
            key={`${report.createdAt}-${index}`}
            style={[
              styles.report,
              index > 0 && { borderTopWidth: 1, borderTopColor: colors.border },
            ]}
          >
            <Text style={[styles.strong, { color: colors.text }]}>
              {reasonLabel(report.reason, detail.targetType)}
            </Text>
            <Text
              style={[styles.body, { color: report.description ? colors.text : colors.textMuted }]}
            >
              {report.description || T.noDescription}
            </Text>
            {report.friendRequests30d !== null ? (
              <Text style={[styles.small, styles.gap4, { color: colors.text }]}>
                {T.requestsBefore}
                <Text style={styles.bold}>{report.friendRequests30d}</Text>
                {T.requestsAfter}
              </Text>
            ) : null}
            <Text style={[styles.caption, styles.gap4, { color: colors.textMuted }]}>
              {caseDateTime(report.createdAt, now)}
            </Text>
          </View>
        ))}
      </View>

      {problem ? (
        <View style={styles.block}>
          {problem.kind === 'offline' ? (
            <MessageBox kind="err" icon="baglantiyok" text={T.offline} testID="case-problem">
              <Button
                label={T.retry}
                variant="secondary"
                small
                icon="yenile"
                busy={busy}
                onPress={() => onRetry(problem.action)}
                testID="case-problem-retry"
              />
            </MessageBox>
          ) : (
            <MessageBox kind="err" icon="uyari" text={problem.text} testID="case-problem" />
          )}
        </View>
      ) : null}

      {closed ? (
        <View style={styles.block}>
          <Button label={T.backToList} variant="secondary" onPress={onBack} testID="case-back" />
        </View>
      ) : null}

      {actions.length > 0 ? (
        <View testID="case-decision">
          <Label text={T.decisionLabel} />
          <View style={styles.actions}>
            {actions.map((action) => (
              <Button
                key={action}
                label={
                  action === 'DISMISS'
                    ? T.dismiss
                    : action === 'REMOVE_SHARE'
                      ? T.removeShare
                      : T.suspend
                }
                icon={
                  action === 'DISMISS' ? undefined : action === 'REMOVE_SHARE' ? 'sil' : 'engel'
                }
                variant={action === 'DISMISS' ? 'secondary' : 'secondaryDanger'}
                disabled={busy}
                onPress={() => onAction(action)}
                testID={`case-action-${action}`}
              />
            ))}
          </View>
          <Text style={[styles.help, { color: colors.textMuted }]}>{T.decisionHelp}</Text>
        </View>
      ) : null}
    </View>
  );
}

function Label({ text }: { text: string }) {
  const { colors } = useTheme();
  return (
    <Text accessibilityRole="header" style={[styles.label, { color: colors.textMuted }]}>
      {text}
    </Text>
  );
}

function CaseHeader({ detail, now }: { detail: CaseDetail; now: number }) {
  const { colors } = useTheme();
  const user = detail.targetType === 'USER' ? detail.user : null;
  const kind = detail.targetType === 'SHARE' ? T.kindShare : T.kindUser;
  return (
    <View style={styles.header}>
      <View style={styles.headRow}>
        {user ? (
          <Initial name={user.displayName || detail.targetUsername} size={40} />
        ) : (
          <TypeTile targetType={detail.targetType} />
        )}
        <View style={styles.flex}>
          {user ? (
            <>
              <Text accessibilityRole="header" style={[styles.h3, { color: colors.text }]}>
                {user.displayName || user.username || detail.targetUsername}
              </Text>
              <Text style={[styles.small, { color: colors.textMuted }]}>
                @{detail.targetUsername}
              </Text>
            </>
          ) : (
            <Text accessibilityRole="header" style={[styles.h3, { color: colors.text }]}>
              @{detail.targetUsername}
            </Text>
          )}
          <Text style={[styles.small, { color: colors.textMuted }]}>
            {CASES_TEXTS.summary(kind, detail.reportCount)}
          </Text>
        </View>
      </View>
      <View style={styles.badges}>
        <CaseBadges item={detail} now={now} />
      </View>
      <Text style={[styles.caption, styles.gap6, { color: colors.textMuted }]}>
        {T.firstReport(caseDateTime(detail.firstReportAt, now))}
      </Text>
    </View>
  );
}

/** Paylaşım kartı (`payKart`): fotoğraf 4:5, kopyalar 44'lük, açıklama, paylaşım zamanı. */
function ShareCardView({ share, testID }: { share: CaseShare; testID?: string }) {
  const { colors } = useTheme();
  return (
    <View
      testID={testID}
      style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
    >
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={T.photoLabel}
        style={[styles.photo, { backgroundColor: colors.surface2 }]}
      >
        {share.photo ? (
          <ShareImage
            media={share.photo}
            size="large"
            own={false}
            noCache
            testID={`${testID ?? 'share'}-photo`}
          />
        ) : null}
      </View>
      {share.items.length > 0 ? (
        <View style={styles.copies} accessibilityLabel={T.copiesLabel}>
          {share.items.map((item) => (
            <View
              key={`${item.copy.mediaId}-${item.position}`}
              accessible
              accessibilityRole="image"
              accessibilityLabel={
                (ITEM_CATEGORY_LABELS_TR as Record<string, string | undefined>)[item.category] ?? ''
              }
              style={[styles.copy, { backgroundColor: colors.surface2 }]}
            >
              <ShareImage media={item.copy} size="small" own={false} noCache />
            </View>
          ))}
        </View>
      ) : null}
      {share.caption ? (
        <Text style={[styles.body, styles.caption2, { color: colors.text }]}>{share.caption}</Text>
      ) : null}
      <Text style={[styles.caption, styles.sharedAt, { color: colors.textMuted }]}>
        {T.sharedAt(caseDateTime(share.createdAt))}
      </Text>
    </View>
  );
}

/** Kullanıcı kaydı: şikayet edene görünen paylaşımlar (3 sütun ızgara, 4:5 kare). */
function UserShares({ shares }: { shares: readonly CaseShare[] }) {
  const { colors } = useTheme();
  const [openId, setOpenId] = useState<string | null>(null);
  const open = shares.find((share) => share.id === openId) ?? null;
  return (
    <>
      <Label text={T.userSharesLabel(shares.length)} />
      {shares.length === 0 ? (
        <Text style={[styles.small, { color: colors.textMuted }]} testID="case-no-shares">
          {T.noUserShares}
        </Text>
      ) : (
        <View style={styles.grid} testID="case-user-shares">
          {shares.map((share) => (
            <Pressable
              key={share.id}
              testID={`case-tile-${share.id}`}
              accessibilityRole="button"
              accessibilityLabel={T.openShare}
              accessibilityState={{ selected: share.id === openId }}
              onPress={() => setOpenId((current) => (current === share.id ? null : share.id))}
              style={[
                styles.tile,
                { backgroundColor: colors.surface2 },
                share.id === openId && { borderColor: colors.primary, borderWidth: 2 },
              ]}
            >
              {share.photo ? (
                <ShareImage media={share.photo} size="small" own={false} noCache />
              ) : null}
            </Pressable>
          ))}
        </View>
      )}
      {open ? (
        <View style={styles.block}>
          <ShareCardView share={open} testID="case-open-share" />
          <Button
            label={T.closeShare}
            variant="text"
            onPress={() => setOpenId(null)}
            testID="case-open-share-close"
          />
        </View>
      ) : null}
    </>
  );
}

function CaseSkeleton() {
  const { colors } = useTheme();
  return (
    <View testID="case-loading" accessible accessibilityLabel={T.loading} style={styles.pad}>
      <View style={styles.headRow}>
        <View style={[styles.skTile, { backgroundColor: colors.surface3 }]} />
        <View style={styles.flex}>
          <View style={[styles.skLine, { width: 140, backgroundColor: colors.surface3 }]} />
          <View
            style={[
              styles.skLine,
              styles.skShort,
              { width: 180, backgroundColor: colors.surface3 },
            ]}
          />
        </View>
      </View>
      <View style={[styles.photo, styles.skPhoto, { backgroundColor: colors.surface3 }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  pad: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
  flex: { flex: 1 },
  block: { marginTop: spacing.lg, gap: spacing.sm },
  header: { marginTop: spacing.lg },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  badges: { marginTop: 10 },
  label: { ...typography.label, marginTop: spacing.xl, marginBottom: spacing.sm },
  card: { borderWidth: 1, borderRadius: radius.lg, overflow: 'hidden' },
  photo: { width: '100%', aspectRatio: 4 / 5, overflow: 'hidden' },
  copies: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    paddingTop: spacing.sm,
    paddingHorizontal: spacing.md,
  },
  copy: { width: COPY_SIZE, height: COPY_SIZE, borderRadius: radius.sm, overflow: 'hidden' },
  caption2: { paddingTop: 10, paddingHorizontal: spacing.md, paddingBottom: spacing.xs },
  sharedAt: { paddingHorizontal: spacing.md, paddingBottom: spacing.md, paddingTop: spacing.xs },
  report: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 2,
    borderRadius: radius.md,
    overflow: 'hidden',
  },
  tile: { width: '32.6%', aspectRatio: 4 / 5, overflow: 'hidden' },
  actions: { gap: spacing.sm },
  help: { ...typography.caption, marginTop: spacing.sm },
  h3: { ...typography.h3 },
  strong: { ...typography.bodyStrong },
  body: { ...typography.body, marginTop: 2 },
  small: { ...typography.small },
  caption: { ...typography.caption },
  bold: { fontWeight: '700' },
  gap4: { marginTop: spacing.xs },
  gap6: { marginTop: 6 },
  skTile: { width: 40, height: 40, borderRadius: radius.md },
  skLine: { height: 16, borderRadius: radius.sm, maxWidth: '100%', marginBottom: spacing.sm },
  skShort: { height: 12 },
  skPhoto: { marginTop: spacing.lg, borderRadius: radius.lg },
});

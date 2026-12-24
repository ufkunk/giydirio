// M-01 Şikayet et (g6-ayarlar-5, -6; akis.md M-01, 17 "M-01 sonucu"; KOMBIN-MODERASYON-01;
// sözleşme 15.1). Tam ekran pencere: solda × "Kapat", başlık "Şikayet et".
// Açılış: `/sikayet?tur=paylasim&id=<shareId>` (P-04 ⋯) veya `/sikayet?tur=kullanici&id=<userId>`
// (P-22 ⋯, Y-05 satırı).
// - Üstte neyin şikayet edildiği: paylaşımda küçük resim + ad + "@ad · paylaşım · 2 sa önce";
//   kişide baş harf + ad + "@ad · kullanıcı" (önbellekteki kopyadan, açılışta bir kez okunur).
// - "NEDEN ŞİKAYET EDİYORSUN?": tek seçim satırları (radiogroup; seçili `primary-soft` + dolu daire +
//   onay işareti + kalın yazı). Açıklama isteğe bağlı, 0-500, sayaçlı; bilgi kutusu.
// - "Gönder": neden seçilmeden pasif + "Göndermek için bir neden seç."; gönderilirken form kilitli,
//   ikinci dokunuş yok sayılır ("Gönderiliyor").
// - Hatalar "Gönder"in üstünde; seçimler ve açıklama korunur: `409 ALREADY_REPORTED` ve `404` sonrası
//   "Gönder" pasif (pencere yalnız kapatılır); `429` (REPORT_LIMIT / RATE_LIMITED) saat kutusu,
//   `Retry-After` dolana kadar pasif (kilit kullanıcıya bağlı, `reportLock`; kurulamazsa API metni);
//   `422 CANNOT_TARGET_SELF` kesin sonuç ("Gönder" pasif); sayaç normalize metni sayar; bağlantı yok: kutu +
//   "Tekrar dene" (şikayet kuyruğa yazılmaz); `400` açıklama hatası alanın altında.
// - `201`: sonuç ekranı (kendiliğinden kapanmaz). Paylaşım şikayetinde paylaşım akıştan ve
//   ızgaradan hemen kalkar. `offerBlock` ise "Bu kişiyi de engelle" (→ M-02) + "Tamam".
import {
  codePointLength,
  normalizeMultilineText,
  type ReportRequest,
  type Share,
  type UserSummary,
} from '@kombin/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useRef, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiError, NetworkError } from '../api/errors.ts';
import { useMe } from '../api/me.ts';
import { isAbort, messageFor } from '../auth/submitErrors.ts';
import { useRemainingSeconds } from '../auth/useRemaining.ts';
import { Button } from '../components/Button.tsx';
import { Icon } from '../components/Icon.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { FieldMessage } from '../components/TextField.tsx';
import { TopBar } from '../components/TopBar.tsx';
import { ShareImage } from '../media/ShareImage.tsx';
import { postReport, type ReportResult } from '../moderation/api.ts';
import { requestBlock } from '../moderation/BlockDialog.tsx';
import { afterShareReported, findUserSummary, isFriendInCache } from '../moderation/cache.ts';
import { noteShareHidden, useLeaveAfterModeration } from '../moderation/events.ts';
import { useReportLock } from '../moderation/reportLock.ts';
import {
  REPORT_DESCRIPTION_MAX,
  REPORT_TEXTS as T,
  SHARE_REASONS,
  USER_REASONS,
  type ReasonOption,
} from '../moderation/texts.ts';
import { StateBlock } from '../outfit/StateBlock.tsx';
import { Initial } from '../share/ShareCard.tsx';
import { findShare } from '../share/hooks.ts';
import { relativeTime } from '../share/texts.ts';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';

type Kind = 'share' | 'user';

type Problem =
  | { readonly kind: 'already' }
  | { readonly kind: 'notFound' }
  | { readonly kind: 'offline' }
  | { readonly kind: 'field'; readonly text: string }
  | { readonly kind: 'self'; readonly text: string }
  | { readonly kind: 'api'; readonly text: string };

interface Target {
  readonly kind: Kind;
  readonly id: string;
  readonly share: Share | null;
  /** Şikayet edilen kişi (paylaşımda yazar); "Bu kişiyi de engelle" için. */
  readonly user: UserSummary | null;
  readonly friend: boolean;
}

export default function ReportScreen() {
  const params = useLocalSearchParams<{ tur: string; id: string }>();
  const kind: Kind = params.tur === 'kullanici' ? 'user' : 'share';
  const id = typeof params.id === 'string' ? params.id : '';
  const client = useQueryClient();
  const router = useRouter();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const me = useMe(true);
  const { lock, set: setLock } = useReportLock(me.data?.id ?? null);
  const lockSeconds = useRemainingSeconds(lock?.until ?? null);

  // Hedef açılışta bir kez okunur: şikayetten sonra önbellekten kalksa da kart ve engelleme kalır.
  const [target] = useState<Target>(() => {
    if (kind === 'share') {
      const share = findShare(client, id) ?? null;
      const user = share?.author ?? null;
      return {
        kind,
        id,
        share,
        user,
        // Akışta yalnız arkadaşların paylaşımları görünür (13.1); profil biliniyorsa o geçerli.
        friend: user ? isFriendInCache(client, user.id, true) : true,
      };
    }
    return {
      kind,
      id,
      share: null,
      user: findUserSummary(client, id) ?? null,
      friend: isFriendInCache(client, id, false),
    };
  });

  const [reason, setReason] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [result, setResult] = useState<ReportResult | null>(null);
  const running = useRef(false);

  const close = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, [router]);

  // "Bu kişiyi de engelle" başarılı: pencere kapanır (altındaki P-22 / P-02 de kapanır).
  useLeaveAfterModeration({ userId: target.user?.id ?? null }, close);

  const description = normalizeMultilineText(text);
  const tooLong = codePointLength(description) > REPORT_DESCRIPTION_MAX;
  const finalProblem =
    problem?.kind === 'already' || problem?.kind === 'notFound' || problem?.kind === 'self';
  const locked = lockSeconds > 0;
  const canSend = reason !== null && !tooLong && !finalProblem && !locked;

  const submit = async () => {
    if (!canSend || running.current || reason === null) return;
    running.current = true;
    setSending(true);
    setProblem(null);
    const extra = description.length > 0 ? { description } : {};
    const body = (
      kind === 'share'
        ? { targetType: 'SHARE', shareId: id, reason, ...extra }
        : { targetType: 'USER', userId: id, reason, ...extra }
    ) as ReportRequest;
    try {
      const response = await postReport(body);
      if (kind === 'share') {
        afterShareReported(client, id);
        noteShareHidden(id);
      }
      setResult(response);
    } catch (error) {
      if (isAbort(error)) {
        // Oturum kapandı; ekran zaten kalkıyor.
      } else if (error instanceof ApiError) {
        if (error.code === 'ALREADY_REPORTED') {
          setProblem({ kind: 'already' });
        } else if (error.status === 404) {
          setProblem({ kind: 'notFound' });
        } else if (error.status === 429) {
          // Kilit kurulamazsa (kullanıcı bilinmiyor / `Retry-After: 0`) API metni düz kutuda.
          if (!setLock(error)) setProblem({ kind: 'api', text: messageFor(error) });
        } else if (error.code === 'CANNOT_TARGET_SELF') {
          // Kendi paylaşımım / kendim: kesin sonuç, "Gönder" pasif kalır.
          setProblem({ kind: 'self', text: messageFor(error) });
        } else if (error.code === 'VALIDATION_ERROR' && touchesDescription(error)) {
          setProblem({ kind: 'field', text: messageFor(error) });
        } else {
          setProblem({ kind: 'api', text: error.status >= 500 ? T.error : messageFor(error) });
        }
      } else if (error instanceof NetworkError) {
        setProblem({ kind: 'offline' });
      } else {
        setProblem({ kind: 'api', text: T.error });
      }
    } finally {
      running.current = false;
      setSending(false);
    }
  };

  if (result) {
    const offer = result.offerBlock && target.user !== null;
    return (
      <View style={[styles.screen, { backgroundColor: colors.bg }]} testID="screen-report">
        <TopBar title={T.title} onBack={close} closeIcon />
        <View style={styles.center}>
          <StateBlock
            icon="onay"
            tone="success"
            title={T.doneTitle}
            body={kind === 'share' ? T.doneShareBody : undefined}
            testID="report-done"
          />
        </View>
        <View style={[styles.doneActions, { paddingBottom: insets.bottom + spacing.xxl }]}>
          {offer && target.user ? (
            <Button
              label={T.alsoBlock}
              variant="secondaryDanger"
              icon="engel"
              onPress={() => {
                if (target.user) requestBlock({ user: target.user, friend: target.friend });
              }}
              testID="report-block"
            />
          ) : null}
          <Button label={T.ok} onPress={close} testID="report-ok" />
        </View>
      </View>
    );
  }

  const reasons: readonly ReasonOption<string>[] = kind === 'share' ? SHARE_REASONS : USER_REASONS;
  const fieldError = problem?.kind === 'field' ? problem.text : null;
  const invalid = fieldError !== null || tooLong;

  let box: ReactNode = null;
  if (problem?.kind === 'already') {
    box = <MessageBox kind="err" icon="uyari" text={T.alreadyReported} testID="report-already" />;
  } else if (problem?.kind === 'notFound') {
    box = (
      <MessageBox
        kind="err"
        icon="uyari"
        text={kind === 'share' ? T.shareNotFound : T.userNotFound}
        testID="report-not-found"
      />
    );
  } else if (locked && lock) {
    box = <MessageBox kind="err" icon="saat" text={messageFor(lock.error)} testID="report-limit" />;
  } else if (problem?.kind === 'offline') {
    box = (
      <MessageBox kind="err" icon="baglantiyok" text={T.offline} testID="report-offline">
        <Button
          label={T.retry}
          variant="secondary"
          small
          icon="yenile"
          onPress={() => void submit()}
          testID="report-retry"
        />
      </MessageBox>
    );
  } else if (problem?.kind === 'api' || problem?.kind === 'self') {
    box = <MessageBox kind="err" icon="uyari" text={problem.text} testID="report-error" />;
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]} testID="screen-report">
      <TopBar title={T.title} onBack={close} closeIcon />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <TargetCard target={target} />
        <Text style={[styles.label, { color: colors.textMuted }]}>{T.reasonLabel}</Text>
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={T.reasonGroup}
          style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
          testID="report-reasons"
        >
          {reasons.map((option, index) => (
            <ReasonRow
              key={option.value}
              option={option}
              selected={reason === option.value}
              first={index === 0}
              disabled={sending}
              onPress={() => setReason(option.value)}
            />
          ))}
        </View>
        <View style={styles.field}>
          <Text style={[styles.fieldLabel, { color: colors.text }]}>{T.descriptionLabel}</Text>
          <View
            style={[
              styles.textArea,
              {
                backgroundColor: colors.surface,
                borderColor: invalid ? colors.danger : colors.borderStrong,
              },
            ]}
          >
            <TextInput
              testID="report-description"
              accessibilityLabel={T.descriptionLabel}
              value={text}
              onChangeText={(value) => {
                setText(value);
                if (problem?.kind === 'field') setProblem(null);
              }}
              editable={!sending}
              multiline
              placeholder={T.descriptionPlaceholder}
              placeholderTextColor={colors.textFaint}
              textAlignVertical="top"
              style={[styles.input, { color: colors.text }]}
            />
          </View>
          <View style={styles.counterRow}>
            <View style={styles.grow}>
              {fieldError ? <FieldMessage text={fieldError} error /> : null}
              {!fieldError && tooLong ? <FieldMessage text={T.descriptionTooLong} error /> : null}
            </View>
            <Text style={[styles.counter, { color: colors.textMuted }]} testID="report-counter">
              {T.counter(codePointLength(description), REPORT_DESCRIPTION_MAX)}
            </Text>
          </View>
        </View>
        <View style={styles.info}>
          <MessageBox
            kind="info"
            icon="bilgi"
            text={kind === 'share' ? T.infoShare : T.infoUser}
            testID="report-info"
          />
        </View>
      </ScrollView>
      <View
        style={[
          styles.bottomBar,
          {
            borderTopColor: colors.border,
            backgroundColor: colors.bg,
            paddingBottom: insets.bottom + spacing.lg,
          },
        ]}
      >
        {box ? <View style={styles.box}>{box}</View> : null}
        <Button
          label={T.send}
          icon="sikayet"
          busy={sending}
          busyLabel={T.sending}
          disabled={!canSend}
          onPress={() => void submit()}
          testID="report-send"
        />
        {reason === null ? (
          <Text style={[styles.help, { color: colors.textMuted }]} testID="report-pick-reason">
            {T.pickReason}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/** `400 VALIDATION_ERROR` açıklama alanından mı (`details.fields[].path`, sözleşme 1.7)? */
function touchesDescription(error: ApiError): boolean {
  const fields = error.details?.fields;
  return (
    Array.isArray(fields) &&
    fields.some(
      (field: unknown) =>
        typeof field === 'object' &&
        field !== null &&
        (field as { path?: unknown }).path === 'description',
    )
  );
}

function TargetCard({ target }: { target: Target }) {
  const { colors } = useTheme();
  const cardStyle = [
    styles.card,
    styles.target,
    { backgroundColor: colors.surface, borderColor: colors.border },
  ];
  if (target.kind === 'share') {
    const share = target.share;
    if (!share) return null;
    return (
      <View style={[cardStyle, styles.targetShare]} testID="report-target">
        <View style={[styles.thumb, { backgroundColor: colors.surface2 }]}>
          {share.photo ? <ShareImage media={share.photo} size="small" own={false} /> : null}
        </View>
        <View style={styles.grow}>
          <Text style={[styles.strong, { color: colors.text }]} numberOfLines={2}>
            {share.author.displayName}
          </Text>
          <Text style={[styles.small, { color: colors.textMuted }]} numberOfLines={1}>
            {`@${share.author.username} · ${T.kindShare} · ${relativeTime(share.createdAt)}`}
          </Text>
        </View>
      </View>
    );
  }
  const user = target.user;
  if (!user) return null;
  return (
    <View style={cardStyle} testID="report-target">
      <Initial name={user.displayName} size={40} />
      <View style={styles.grow}>
        <Text style={[styles.strong, { color: colors.text }]} numberOfLines={2}>
          {user.displayName}
        </Text>
        <Text style={[styles.small, { color: colors.textMuted }]} numberOfLines={1}>
          {`@${user.username} · ${T.kindUser}`}
        </Text>
      </View>
    </View>
  );
}

/** Tek seçim satırı (README 6.11, g6 `.opt` / `.rd`): onay kutusunun yuvarlak hâli. */
function ReasonRow({
  option,
  selected,
  first,
  disabled,
  onPress,
}: {
  option: ReasonOption<string>;
  selected: boolean;
  first: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID={`report-reason-${option.value}`}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      accessibilityLabel={option.hint ? `${option.label}, ${option.hint}` : option.label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.option,
        !first && { borderTopWidth: 1, borderTopColor: colors.border },
        selected
          ? { backgroundColor: colors.primarySoft }
          : pressed && { backgroundColor: colors.surface2 },
      ]}
    >
      <View
        style={[
          styles.radio,
          selected
            ? { backgroundColor: colors.primary, borderColor: colors.primary }
            : { backgroundColor: colors.surface, borderColor: colors.borderStrong },
        ]}
      >
        {selected ? <Icon name="onay" color={colors.onPrimary} size={16} /> : null}
      </View>
      <View style={styles.grow}>
        <Text style={[styles.body, selected && styles.bodySelected, { color: colors.text }]}>
          {option.label}
        </Text>
        {option.hint ? (
          <Text style={[styles.small, { color: colors.textMuted }]}>{option.hint}</Text>
        ) : null}
      </View>
    </Pressable>
  );
}

const RADIO = 24;

const styles = StyleSheet.create({
  screen: { flex: 1 },
  center: { flex: 1, justifyContent: 'center' },
  content: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.lg },
  card: { borderWidth: 1, borderRadius: radius.lg, overflow: 'hidden' },
  target: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
  },
  targetShare: { paddingVertical: spacing.sm },
  thumb: { width: 48, height: 60, borderRadius: radius.sm, overflow: 'hidden' },
  grow: { flex: 1 },
  strong: { ...typography.bodyStrong },
  small: { ...typography.small },
  body: { ...typography.body },
  bodySelected: { fontWeight: '600' },
  label: { ...typography.label, marginTop: spacing.xl, marginBottom: spacing.sm },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: sizes.listRow,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
  },
  radio: {
    width: RADIO,
    height: RADIO,
    borderRadius: RADIO / 2,
    borderWidth: sizes.borderStrongWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  field: { marginTop: spacing.xl, gap: sizes.fieldGap },
  fieldLabel: { ...typography.small, fontWeight: '600' },
  textArea: {
    minHeight: 120,
    borderRadius: radius.md,
    borderWidth: sizes.borderStrongWidth,
    paddingHorizontal: sizes.inputPadStart,
  },
  input: { ...typography.body, flex: 1, paddingVertical: spacing.md },
  counterRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  counter: { ...typography.caption, textAlign: 'right' },
  info: { marginTop: spacing.lg },
  bottomBar: { borderTopWidth: 1, paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  box: { marginBottom: spacing.md },
  help: { ...typography.small, textAlign: 'center', marginTop: spacing.sm },
  doneActions: { paddingHorizontal: spacing.lg, gap: spacing.sm },
});

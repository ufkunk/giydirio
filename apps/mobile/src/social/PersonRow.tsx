// Kişi satırı ve ilişki düğmeleri (g5-paylasim-8, -9, -10; README 6.11 liste satırı).
// - Satır (`.lrow`): baş harf (40) + görünen ad (`body-strong`) + alt satır (`small`, @kul); en az 64.
//   Satıra (düğme dışı) dokununca kişi profili (P-22).
// - Eylem düğmeleri sağda; `below` iken alt satıra iner (İstekler, 1,3 kat yazı; `.prow.alta`:
//   baş harf hizasından sonra, düğmeler eşit genişlikte). Satırdaki düğmeler birincil olabilir
//   (tek-birincil kuralı istisnası, akis.md 6/16).
// - "Arkadaşsınız" rozeti düğme değildir (`b-ok`, 32 yükseklik).
import type { Relationship, UserSummary } from '@kombin/contract';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Button } from '../components/Button.tsx';
import { Icon } from '../components/Icon.tsx';
import { Initial } from '../share/ShareCard.tsx';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import type { PendingAction } from './hooks.ts';
import { primaryActionOf } from './hooks.ts';
import { FRIENDS_TEXTS as T } from './texts.ts';

const INITIAL = 40;
/** Alt satıra inen düğmelerin sol boşluğu: baş harf + aralık (`.prow.alta .acts` 52). */
const BELOW_INDENT = INITIAL + spacing.md;
/** "Arkadaş ekle" / "İstek gönderildi" gönderilirken genişlik sabit kalır (g5-paylasim-9). */
const ACTION_MIN_WIDTH = 142;

export function Card({ children, testID }: { children: ReactNode; testID?: string }) {
  const { colors } = useTheme();
  return (
    <View
      testID={testID}
      style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
    >
      {children}
    </View>
  );
}

export function PersonRow({
  user,
  subtitle,
  onPress,
  actions,
  below = false,
  first = false,
  footer,
  testID,
}: {
  user: UserSummary;
  subtitle?: string;
  onPress?: () => void;
  actions?: ReactNode;
  below?: boolean;
  /** Kartın ilk satırı (üst çizgi yok). */
  first?: boolean;
  /** Satırın altındaki kutu (ör. "Bu istek artık geçerli değil."). */
  footer?: ReactNode;
  testID?: string;
}) {
  const { colors } = useTheme();
  const identity = (
    <>
      <Initial name={user.displayName} size={INITIAL} />
      <View style={styles.texts}>
        <Text style={[styles.name, { color: colors.text }]} numberOfLines={2}>
          {user.displayName}
        </Text>
        <Text style={[styles.small, { color: colors.textMuted }]} numberOfLines={1}>
          {subtitle ?? `@${user.username}`}
        </Text>
      </View>
    </>
  );
  return (
    <View
      testID={testID}
      style={[styles.wrap, !first && { borderTopWidth: 1, borderTopColor: colors.border }]}
    >
      <View style={[styles.row, below && styles.wrapRow]}>
        {onPress ? (
          <Pressable
            testID={testID ? `${testID}-open` : undefined}
            accessibilityRole="button"
            accessibilityLabel={`${user.displayName}, @${user.username}`}
            accessibilityHint={T.openProfile}
            onPress={onPress}
            style={({ pressed }) => [
              styles.identity,
              pressed && { backgroundColor: colors.surface2 },
            ]}
          >
            {identity}
          </Pressable>
        ) : (
          <View style={styles.identity} accessible>
            {identity}
          </View>
        )}
        {actions ? (
          <View style={[styles.actions, below && styles.actionsBelow]}>{actions}</View>
        ) : null}
      </View>
      {footer ? <View style={styles.footer}>{footer}</View> : null}
    </View>
  );
}

export function FriendsBadge({ testID }: { testID?: string }) {
  const { colors } = useTheme();
  return (
    <View testID={testID} style={[styles.badge, { backgroundColor: colors.successSoft }]}>
      <Icon name="onay" color={colors.successStrong} size={14} />
      <Text style={[styles.badgeText, { color: colors.successStrong }]}>{T.friends}</Text>
    </View>
  );
}

/**
 * Tek düğmeli ilişki denetimi (P-21 satırı, P-22 baş): `NONE` "Arkadaş ekle" (birincil),
 * `REQUEST_SENT` "İstek gönderildi" (ikincil + onay; dokununca onaysız geri çekilir),
 * `REQUEST_RECEIVED` "Kabul et" (P-22'de "Reddet" ile yan yana), `FRIEND` rozet.
 */
export function RelationshipControl({
  userId,
  relationship,
  busy,
  disabled,
  onAction,
  full = false,
  showReject = false,
  testID,
}: {
  userId: string;
  relationship: Relationship;
  busy: boolean;
  /** Başka bir eylem sürüyor. */
  disabled: boolean;
  onAction: (action: PendingAction) => void;
  /** P-22: tam genişlik düğme (küçük değil). */
  full?: boolean;
  /** P-22 "Sana istek göndermiş": Reddet + Kabul et. */
  showReject?: boolean;
  testID: string;
}) {
  if (relationship.status === 'FRIEND') return <FriendsBadge testID={`${testID}-friends`} />;
  const action = primaryActionOf(userId, relationship);
  if (!action) return null;
  const style = full ? undefined : { minWidth: ACTION_MIN_WIDTH };
  if (action.action === 'accept') {
    const accept = (
      <Button
        label={T.accept}
        small
        busy={busy}
        disabled={disabled && !busy}
        onPress={() => onAction(action)}
        style={showReject ? styles.flex : style}
        testID={`${testID}-accept`}
      />
    );
    if (!showReject) return accept;
    return (
      <View style={styles.pair}>
        <Button
          label={T.reject}
          variant="secondary"
          small
          disabled={busy || disabled}
          onPress={() => onAction({ ...action, action: 'reject' })}
          style={styles.flex}
          testID={`${testID}-reject`}
        />
        {accept}
      </View>
    );
  }
  if (action.action === 'withdraw') {
    return (
      <Button
        label={T.requestSent}
        variant="secondary"
        small={!full}
        icon="onay"
        busy={busy}
        disabled={disabled && !busy}
        accessibilityLabel={T.requestSentLabel}
        onPress={() => onAction(action)}
        style={style}
        testID={`${testID}-withdraw`}
      />
    );
  }
  return (
    <Button
      label={T.addFriend}
      small={!full}
      icon="arti"
      busy={busy}
      disabled={disabled && !busy}
      onPress={() => onAction(action)}
      style={style}
      testID={`${testID}-add`}
    />
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: radius.lg, overflow: 'hidden' },
  wrap: { paddingVertical: spacing.sm, paddingLeft: spacing.lg, paddingRight: spacing.md },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: sizes.listRowTwoLine - spacing.lg,
  },
  wrapRow: { flexWrap: 'wrap', rowGap: spacing.sm },
  identity: {
    flex: 1,
    minWidth: 110,
    minHeight: sizes.minTouch,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    borderRadius: radius.sm,
  },
  texts: { flex: 1 },
  name: { ...typography.bodyStrong },
  small: { ...typography.small },
  actions: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  actionsBelow: { flexBasis: '100%', paddingLeft: BELOW_INDENT },
  footer: { marginTop: spacing.sm },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    height: 32,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
  },
  badgeText: { ...typography.caption, fontWeight: '600' },
  pair: { flexDirection: 'row', gap: spacing.sm, alignSelf: 'stretch' },
  flex: { flex: 1 },
});

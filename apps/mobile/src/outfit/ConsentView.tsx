// K-01 Konum rızası (g4-oneri-1): 88'lik daire, başlık, açıklama, üç maddelik kart, dipnot; altta
// "Konumumu kullan" (birincil, konum simgesi; gönderilirken dönen gösterge) ve "Şehir seçerek devam
// et". Kutular düğmelerin/maddelerin üstünde: 403 (sarı, API metni), 409 (bilgi, karar 36 metni),
// bağlantı yok (kırmızı + "Tekrar dene"). Metin uygulamaya gömülüdür (sürüm plan.ts).
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Button } from '../components/Button.tsx';
import { Icon, type IconName } from '../components/Icon.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import { IconCircle } from './StateBlock.tsx';
import { CONSENT_TEXTS as T, OUTFIT_TEXTS } from './texts.ts';

const POINT_ICONS: readonly IconName[] = ['gunes', 'konum', 'kilit'];

/** `required`: 403 (sarı); `error`: diğer API hataları (500, 429; kırmızı + Tekrar dene). */
export type ConsentNotice =
  | { kind: 'required'; message: string }
  | { kind: 'updated' }
  | { kind: 'network' }
  | { kind: 'error'; message: string }
  | null;

export function ConsentView({
  busy,
  notice,
  onUseLocation,
  onPickCity,
}: {
  busy: boolean;
  notice: ConsentNotice;
  onUseLocation: () => void;
  onPickCity: () => void;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.fill} testID="consent-view">
      <ScrollView contentContainerStyle={styles.content}>
        {notice?.kind === 'required' ? (
          <MessageBox kind="warn" icon="konum" text={notice.message} testID="consent-required" />
        ) : null}
        {notice?.kind === 'updated' ? (
          <MessageBox kind="info" icon="bilgi" text={T.updated} testID="consent-updated" />
        ) : null}
        {notice?.kind === 'network' || notice?.kind === 'error' ? (
          <MessageBox
            kind="err"
            icon={notice.kind === 'network' ? 'baglantiyok' : 'uyari'}
            text={notice.kind === 'network' ? OUTFIT_TEXTS.offline : notice.message}
            testID={notice.kind === 'network' ? 'consent-offline' : 'consent-error'}
          >
            <Button
              label={OUTFIT_TEXTS.retry}
              variant="secondary"
              small
              icon="yenile"
              onPress={onUseLocation}
              disabled={busy}
            />
          </MessageBox>
        ) : null}
        <View style={styles.hero}>
          <IconCircle icon="konum" />
          <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
            {T.title}
          </Text>
          <Text style={[styles.body, styles.center, { color: colors.textMuted }]}>{T.body}</Text>
        </View>
        <View
          style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
        >
          {T.points.map((point, index) => (
            <View
              key={point}
              style={[
                styles.point,
                index > 0 && { borderTopWidth: 1, borderTopColor: colors.border },
              ]}
            >
              <View style={[styles.pointIcon, { backgroundColor: colors.primarySoft }]}>
                <Icon
                  name={POINT_ICONS[index] ?? 'bilgi'}
                  color={colors.primaryStrong}
                  size={sizes.iconSmall}
                />
              </View>
              <Text style={[styles.body, styles.grow, { color: colors.text }]}>{point}</Text>
            </View>
          ))}
        </View>
        <Text style={[styles.small, styles.center, { color: colors.textMuted }]}>{T.footnote}</Text>
      </ScrollView>
      <View style={styles.actions}>
        <Button
          label={T.useLocation}
          icon="konum"
          busy={busy}
          onPress={onUseLocation}
          testID="consent-use-location"
        />
        <Button
          label={T.pickCity}
          variant="secondary"
          onPress={onPickCity}
          disabled={busy}
          testID="consent-pick-city"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm, gap: spacing.md },
  hero: {
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.sm,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  title: { ...typography.h2, textAlign: 'center' },
  body: { ...typography.body },
  small: { ...typography.small },
  center: { textAlign: 'center' },
  grow: { flex: 1 },
  card: {
    borderRadius: radius.lg,
    borderWidth: 1,
    paddingVertical: spacing.xs,
    paddingHorizontal: 14,
  },
  point: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md, paddingVertical: 10 },
  pointIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actions: { gap: spacing.sm, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
});

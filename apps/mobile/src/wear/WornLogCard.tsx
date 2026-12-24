// P-31 kayıt kartı (g5-paylasim-12): hava + aktivite rozeti, bugünse "Bugün giydin"; parça küçük
// resimleri (48, sarar; silinen parça yanıtta yoktur); paylaşım hâli (12.1 `share`; yalnız okunur,
// yeniden deneme M5 köprüsüyle).
import type { WearLog } from '@kombin/contract';
import { StyleSheet, View } from 'react-native';
import type { IconName } from '../components/Icon.tsx';
import { formatLocalDate } from '../outfit/texts.ts';
import { shareStateOf, type ShareBridge } from '../share/bridge.ts';
import { useTheme } from '../theme/theme.ts';
import { radius, spacing } from '../theme/tokens.ts';
import { Badge, PartThumb, ShareStateBox, WornTodayBadge } from './components.tsx';
import { WORN_TEXTS, conditionsLabel } from './texts.ts';

const THUMB = 48;

function conditionsIcon(log: WearLog): IconName {
  return log.conditions.type === 'WEATHER' && log.conditions.precipitation ? 'yagmur' : 'gunes';
}

export function WornLogCard({
  log,
  today,
  bridge,
  offline,
}: {
  log: WearLog;
  today: string;
  bridge: ShareBridge | null;
  offline: boolean;
}) {
  const { colors } = useTheme();
  const state = shareStateOf(log, bridge);
  return (
    <View
      testID={`wear-log-${log.id}`}
      style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
    >
      <View style={styles.badges}>
        <Badge
          tone="primary"
          icon={conditionsIcon(log)}
          text={conditionsLabel(log.conditions, log.activity)}
        />
        {log.localDate === today ? <WornTodayBadge testID={`wear-log-today-${log.id}`} /> : null}
      </View>
      <View
        style={styles.thumbs}
        accessibilityRole="list"
        accessibilityLabel={WORN_TEXTS.partsLabel}
      >
        {log.items.map((item) => (
          <PartThumb key={item.itemId} item={item} size={THUMB} />
        ))}
      </View>
      {state !== 'none' ? (
        <View style={styles.share}>
          <ShareStateBox
            state={state}
            showProcessing
            onRetry={bridge ? () => bridge.retry(log.id) : null}
            offline={offline}
            context={`${formatLocalDate(log.localDate)}, ${conditionsLabel(log.conditions, log.activity)}`}
            testID={`wear-log-share-${log.id}`}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: radius.lg, padding: spacing.md },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginBottom: spacing.sm },
  thumbs: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  share: { marginTop: 10 },
});

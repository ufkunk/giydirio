// M-03 / M-04 ortak parçaları (g6-ayarlar-9, -10, -11; g6.mjs `sure`, `ISARET`, `.bdg`, `.tm`,
// `.tico`):
// - Kalan süre: 4 saatten fazla kalınca saat simgesi + gri yazı (`.tm`); 4 saatten az kalınca
//   `warning` rozeti (uyarı simgesi + yazı); süre dolunca `danger` rozeti "Süre geçti" (saat simgesi).
//   Renkle birlikte simge ve yazı da farklıdır (yalnız renge dayanmaz). Dakikada bir güncellenir.
// - İşaretler: Otomatik gizlendi (`warning`, gizli simgesi), Kendi hakkında / Kendi açtığın
//   (`primary`), İçerik silindi (`surface-2` "işleniyor" rozeti, sil simgesi).
// - Tür kutusu: 40'lık köşeli kare, `surface-2` zemin, paylaşımda galeri, kullanıcıda profil simgesi.
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Icon, type IconName } from '../components/Icon.tsx';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import type { CaseCore } from './moderatorApi.ts';
import { CASES_TEXTS as T } from './texts.ts';

/** 4 saatten az kalınca uyarı (20 saat uyarı e-postasıyla aynı an, KOMBIN-MODERASYON-03). */
export const DEADLINE_WARN_MS = 4 * 60 * 60 * 1000;
const MINUTE_MS = 60_000;

export interface Deadline {
  readonly kind: 'normal' | 'warn' | 'overdue';
  readonly hours: number;
  readonly minutes: number;
}

export function deadlineOf(deadlineAt: string, now: number): Deadline {
  const end = Date.parse(deadlineAt);
  const left = Number.isFinite(end) ? end - now : 0;
  if (left <= 0) return { kind: 'overdue', hours: 0, minutes: 0 };
  // Yukarı yuvarlanır: son dakikada "0 dk kaldı" yazılmaz.
  const totalMinutes = Math.ceil(left / MINUTE_MS);
  return {
    kind: left < DEADLINE_WARN_MS ? 'warn' : 'normal',
    hours: Math.floor(totalMinutes / 60),
    minutes: totalMinutes % 60,
  };
}

/** Dakikada bir yenilenen "şimdi" (geri sayım; ekran açıkken). */
export function useMinuteNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), MINUTE_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

type PillTone = 'warn' | 'err' | 'prim' | 'proc';

export function Pill({
  tone,
  icon,
  text,
  accessibilityLabel,
  testID,
}: {
  tone: PillTone;
  icon: IconName;
  text: string;
  accessibilityLabel?: string;
  testID?: string;
}) {
  const { colors } = useTheme();
  const palette = {
    warn: { bg: colors.warningSoft, fg: colors.warningStrong },
    err: { bg: colors.dangerSoft, fg: colors.dangerStrong },
    prim: { bg: colors.primarySoft, fg: colors.primaryStrong },
    proc: { bg: colors.surface2, fg: colors.textMuted },
  }[tone];
  return (
    <View
      testID={testID}
      accessible
      accessibilityLabel={accessibilityLabel ?? text}
      style={[styles.pill, { backgroundColor: palette.bg }]}
    >
      <Icon name={icon} color={palette.fg} size={14} />
      <Text style={[styles.pillText, { color: palette.fg }]}>{text}</Text>
    </View>
  );
}

export function DeadlineBadge({ deadline, testID }: { deadline: Deadline; testID?: string }) {
  const { colors } = useTheme();
  if (deadline.kind === 'overdue') {
    return <Pill tone="err" icon="saat" text={T.overdue} testID={testID} />;
  }
  const text = T.remaining(deadline.hours, deadline.minutes);
  const label = T.remainingLabel(deadline.hours, deadline.minutes, deadline.kind === 'warn');
  if (deadline.kind === 'warn') {
    return <Pill tone="warn" icon="uyari" text={text} accessibilityLabel={label} testID={testID} />;
  }
  return (
    <View testID={testID} accessible accessibilityLabel={label} style={styles.time}>
      <Icon name="saat" color={colors.textMuted} size={14} />
      <Text style={[styles.timeText, { color: colors.textMuted }]}>{text}</Text>
    </View>
  );
}

/** Kalan süre + işaretler (M-03 satırı, M-04 başlığı). */
export function CaseBadges({ item, now }: { item: CaseCore; now: number }) {
  return (
    <View style={styles.badges}>
      <DeadlineBadge deadline={deadlineOf(item.deadlineAt, now)} testID={`deadline-${item.id}`} />
      {item.autoHidden ? <Pill tone="warn" icon="gozyok" text={T.flagAutoHidden} /> : null}
      {item.conflictFlag === 'ABOUT_SELF' ? (
        <Pill tone="prim" icon="profil" text={T.flagAboutSelf} />
      ) : null}
      {item.conflictFlag === 'OWN_REPORT' ? (
        <Pill tone="prim" icon="sikayet" text={T.flagOwnReport} />
      ) : null}
      {item.contentDeleted ? <Pill tone="proc" icon="sil" text={T.flagContentDeleted} /> : null}
    </View>
  );
}

export function TypeTile({ targetType }: { targetType: 'SHARE' | 'USER' }) {
  const { colors } = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.tile, { backgroundColor: colors.surface2 }]}
    >
      <Icon
        name={targetType === 'SHARE' ? 'galeri' : 'profil'}
        color={colors.textMuted}
        size={sizes.iconSmall}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 24,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    flexShrink: 1,
  },
  pillText: { ...typography.caption, fontWeight: '600', flexShrink: 1 },
  time: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, minHeight: 24 },
  timeText: { ...typography.caption, fontWeight: '600' },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  tile: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

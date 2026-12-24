// Hava kartı (README 6.8; g4-oneri-3/-4): kaynak rozeti, yerel gün, simge, şu anki sıcaklık (`temp`),
// durum metni, en düşük ve kalın en yüksek (öneride kullanılan tek sıcaklık), yağış Var/Yok (simge +
// yazı), atıf, "Şehir seç". Hata kartı KOMBIN-HAVA-01 sırasıyla: adım 1 yalnız "Şehir seç", adım 2
// "Mevsimi seç" + metin düğmesi "Şehir seç"; mevsim seçilince rozet + "Değiştir". İskelet ayrı.
import type { Weather } from '@kombin/contract';
import { useEffect, useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Button } from '../components/Button.tsx';
import { Icon, type IconName } from '../components/Icon.tsx';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, spacing, typography } from '../theme/tokens.ts';
import { WEATHER_TEXTS as T, formatLocalDate, formatTemp } from './texts.ts';

function weatherIcon(weather: Weather): IconName {
  const symbol = weather.symbol.toLowerCase();
  if (weather.precipitation || /rain|sleet|snow|shower/.test(symbol)) return 'yagmur';
  if (/cloud|fog/.test(symbol)) return 'bulut';
  return 'gunes';
}

function Card({ children, testID }: { children: ReactNode; testID?: string }) {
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

function SourceBadge({ label }: { label: string }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.badge, { backgroundColor: colors.primarySoft }]}>
      <Icon name="konum" color={colors.primaryStrong} size={14} />
      <Text style={[styles.badgeText, { color: colors.primaryStrong }]}>{label}</Text>
    </View>
  );
}

export function WeatherCard({
  weather,
  sourceLabel,
  onPickCity,
}: {
  weather: Weather;
  /** "Konumuna göre" veya "İstanbul · seçtiğin şehir". */
  sourceLabel: string;
  onPickCity: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Card testID="weather-card">
      <View style={styles.rowWrap}>
        <SourceBadge label={sourceLabel} />
        <View style={styles.grow} />
        <Text style={[styles.caption, { color: colors.textMuted }]}>
          {formatLocalDate(weather.localDate)}
        </Text>
      </View>
      <View style={[styles.row, styles.mainRow]}>
        <Icon name={weatherIcon(weather)} color={colors.text} size={56} strokeWidth={1.4} />
        <View style={styles.grow}>
          <Text style={[styles.temp, { color: colors.text }]} testID="weather-now">
            {formatTemp(weather.tempNowC)}
          </Text>
          <Text style={[styles.strong, { color: colors.text }]}>{weather.conditionText}</Text>
        </View>
      </View>
      <View style={[styles.rowWrap, styles.facts]}>
        <Text style={[styles.small, { color: colors.text }]}>
          {T.min(formatTemp(weather.tempMinC))}
        </Text>
        <Text style={[styles.small, { color: colors.text }]} testID="weather-max">
          {T.max} <Text style={styles.bold}>{formatTemp(weather.tempMaxC)}</Text>
        </Text>
        <View style={styles.row}>
          <Icon name="yagmur" color={colors.text} size={16} />
          <Text style={[styles.small, { color: colors.text }]}>
            {` ${T.precipitation} `}
            <Text style={styles.bold}>{weather.precipitation ? T.yes : T.no}</Text>
          </Text>
        </View>
      </View>
      <View style={[styles.divider, { backgroundColor: colors.border }]} />
      <View style={styles.rowWrap}>
        <Text style={[styles.caption, styles.grow, { color: colors.textFaint }]}>
          {weather.attribution}
        </Text>
        <Button label={T.pickCity} variant="text" onPress={onPickCity} testID="weather-pick-city" />
      </View>
    </Card>
  );
}

export function WeatherErrorCard({
  step,
  detail: detailOverride = null,
  cityName,
  seasonLabel,
  onPickCity,
  onPickSeason,
}: {
  step: 1 | 2;
  /** Adımın varsayılan açıklaması yerine (ör. 429). */
  detail?: string | null;
  cityName: string | null;
  /** Elle seçilmiş mevsim (yalnız adım 2). */
  seasonLabel: string | null;
  onPickCity: () => void;
  onPickSeason: () => void;
}) {
  const { colors } = useTheme();
  const detail =
    detailOverride ??
    (step === 1 ? T.failedStep1 : cityName ? T.failedStep2(cityName) : T.failedStep2NoCity);
  return (
    <Card testID={`weather-error-${step}`}>
      <View style={[styles.row, styles.top]}>
        <Icon name="baglantiyok" color={colors.danger} size={sizes.icon} />
        <View style={styles.grow}>
          <Text style={[styles.strong, { color: colors.text }]}>{T.failedTitle}</Text>
          <Text style={[styles.small, { color: colors.textMuted }]}>{detail}</Text>
        </View>
      </View>
      {step === 2 && seasonLabel ? (
        <View style={[styles.rowWrap, styles.gapTop]}>
          <View style={[styles.badge, { backgroundColor: colors.primarySoft }]}>
            <Icon name="onay" color={colors.primaryStrong} size={14} />
            <Text
              style={[styles.badgeText, { color: colors.primaryStrong }]}
              testID="manual-season"
            >
              {T.season(seasonLabel)}
            </Text>
          </View>
          <View style={styles.grow} />
          <Button label={T.change} variant="text" onPress={onPickSeason} testID="season-change" />
        </View>
      ) : null}
      <View style={[styles.rowWrap, styles.gapTop]}>
        {step === 1 ? (
          <Button
            label={T.pickCity}
            variant="secondary"
            small
            onPress={onPickCity}
            testID="weather-error-pick-city"
          />
        ) : (
          <>
            {seasonLabel ? null : (
              <Button
                label={T.pickSeason}
                variant="secondary"
                small
                onPress={onPickSeason}
                testID="weather-pick-season"
              />
            )}
            <Button
              label={T.pickCity}
              variant="text"
              onPress={onPickCity}
              testID="weather-error-pick-city"
            />
          </>
        )}
      </View>
    </Card>
  );
}

/** Şehir seçilmeden dönülünce veya konum/izin yokken. */
export function WeatherNeedCityCard({ onPickCity }: { onPickCity: () => void }) {
  const { colors } = useTheme();
  return (
    <Card testID="weather-need-city">
      <View style={[styles.row, styles.top]}>
        <Icon name="konum" color={colors.primary} size={sizes.icon} />
        <Text style={[styles.small, styles.grow, { color: colors.text }]}>{T.needCity}</Text>
      </View>
      <View style={[styles.rowWrap, styles.gapTop]}>
        <Button
          label={T.pickCity}
          variant="secondary"
          small
          onPress={onPickCity}
          testID="weather-need-city-pick"
        />
      </View>
    </Card>
  );
}

/** İskelet (README 6.13: 300 ms'den kısa sürerse gösterilmez). */
export function WeatherSkeleton() {
  const { colors } = useTheme();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), 300);
    return () => clearTimeout(timer);
  }, []);
  const bone = (width: number, height: number, round: number = radius.sm) => (
    <View style={{ width, height, borderRadius: round, backgroundColor: colors.surface2 }} />
  );
  return (
    <View accessible accessibilityLabel={T.loading} testID="weather-skeleton">
      <Card>
        {visible ? (
          <>
            <View style={styles.row}>
              {bone(120, 24)}
              <View style={styles.grow} />
              {bone(110, 16)}
            </View>
            <View style={[styles.row, styles.mainRow]}>
              {bone(56, 56, 28)}
              <View style={[styles.grow, styles.skeletonCol]}>
                {bone(80, 40)}
                {bone(130, 18)}
              </View>
            </View>
            <View style={[styles.row, styles.facts]}>
              {bone(90, 16)}
              {bone(90, 16)}
              {bone(70, 16)}
            </View>
          </>
        ) : (
          <View style={styles.skeletonPlaceholder} />
        )}
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radius.lg,
    borderWidth: 1,
    padding: spacing.lg,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  rowWrap: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.sm },
  top: { alignItems: 'flex-start', gap: spacing.md },
  mainRow: { marginTop: spacing.md, gap: spacing.lg },
  facts: { marginTop: spacing.md, columnGap: spacing.lg, rowGap: spacing.sm },
  gapTop: { marginTop: spacing.md },
  grow: { flex: 1 },
  divider: { height: 1, marginTop: spacing.md, marginBottom: spacing.sm },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 24,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
  },
  badgeText: { ...typography.caption, fontWeight: '600' },
  caption: { ...typography.caption },
  temp: { ...typography.temp, letterSpacing: -1 },
  strong: { ...typography.bodyStrong },
  small: { ...typography.small },
  bold: { fontWeight: '700' },
  skeletonCol: { gap: spacing.sm },
  skeletonPlaceholder: { height: 150 },
});

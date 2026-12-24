// Alt sekme çubuğu (README 6.6, tasarim-sistemi-4 "Üst bar ve alt sekme çubuğu"). `surface` zemin,
// üstte `border` çizgi, 64 + cihaz güvenli alanı. Seçili sekme yalnız renkle verilmez: simge
// arkasında `primary-soft` hap + kalın etiket + `primary-strong` renk.
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { TABS } from '../navigation/tabs.ts';
import { useBadges } from '../social/badges.ts';
import { FRIENDS_TEXTS } from '../social/texts.ts';
import { useTheme } from '../theme/theme.ts';
import { radius, sizes, typography } from '../theme/tokens.ts';
import { CountBadge } from './CountBadge.tsx';
import { Icon, type IconName } from './Icon.tsx';

const TAB_BAR_PADDING_TOP = 6;
const TAB_BAR_PADDING_X = 4;
const TAB_ITEM_GAP = 2;

export interface TabItemProps {
  title: string;
  icon: IconName;
  focused: boolean;
  onPress: () => void;
  onLongPress: () => void;
  /** Sayı rozeti (Arkadaşlar: bekleyen istek, sözleşme 6.8); 0'da yok. */
  badge?: number;
  /** Rozet varken ekran okuyucu adı (ör. "Arkadaşlar, 2 bekleyen istek"). */
  badgeLabel?: string;
  testID?: string;
}

export function TabItem({
  title,
  icon,
  focused,
  onPress,
  onLongPress,
  badge = 0,
  badgeLabel,
  testID,
}: TabItemProps) {
  const { colors } = useTheme();
  const color = focused ? colors.primaryStrong : colors.textMuted;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="tab"
      accessibilityState={{ selected: focused }}
      accessibilityLabel={badge > 0 && badgeLabel ? `${title}, ${badgeLabel}` : title}
      onPress={onPress}
      onLongPress={onLongPress}
      style={styles.item}
    >
      <View style={[styles.pill, focused && { backgroundColor: colors.primarySoft }]}>
        <Icon name={icon} color={color} />
      </View>
      {/* `.tab .cnt-b`: üstte, ortanın 8 px sağında. */}
      <CountBadge
        count={badge}
        style={styles.badge}
        testID={testID ? `${testID}-badge` : undefined}
      />
      <Text
        numberOfLines={1}
        style={[styles.label, { color }, focused ? styles.labelFocused : styles.labelIdle]}
      >
        {title}
      </Text>
    </Pressable>
  );
}

export function TabBar({ state, descriptors, emitter, navigateToTab, insets }: BottomTabBarProps) {
  const { colors } = useTheme();
  const pending = useBadges().pendingFriendRequests;
  return (
    <View
      accessibilityRole="tablist"
      style={[
        styles.bar,
        {
          backgroundColor: colors.surface,
          borderTopColor: colors.border,
          height: sizes.tabBar + insets.bottom,
          paddingBottom: insets.bottom,
        },
      ]}
    >
      {state.routes.map((route, index) => {
        const focused = index === state.index;
        const options = descriptors[route.key]?.options;
        const tab = TABS.find((candidate) => candidate.name === route.name);
        const title = tab?.title ?? options?.title ?? route.name;
        return (
          <TabItem
            key={route.key}
            testID={`tab-${route.name}`}
            title={title}
            icon={tab?.icon ?? 'akis'}
            focused={focused}
            badge={route.name === 'arkadaslar' ? pending : 0}
            badgeLabel={FRIENDS_TEXTS.pendingLabel(pending)}
            onPress={() => {
              const event = emitter.emit({
                type: 'tabPress',
                target: route.key,
                canPreventDefault: true,
              });
              if (!focused && !event.defaultPrevented) navigateToTab(route.key);
            }}
            onLongPress={() => {
              emitter.emit({ type: 'tabLongPress', target: route.key });
            }}
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    borderTopWidth: 1,
    paddingTop: TAB_BAR_PADDING_TOP,
    paddingHorizontal: TAB_BAR_PADDING_X,
  },
  item: {
    flex: 1,
    alignItems: 'center',
    gap: TAB_ITEM_GAP,
    minHeight: sizes.minTouch,
    paddingTop: TAB_ITEM_GAP,
  },
  pill: {
    width: sizes.tabPillWidth,
    height: sizes.tabPillHeight,
    borderRadius: radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    fontSize: typography.label.fontSize,
    lineHeight: typography.label.lineHeight,
  },
  badge: { position: 'absolute', top: 0, left: '50%', marginLeft: 8 },
  labelIdle: { fontWeight: '500' },
  labelFocused: { fontWeight: '700' },
});

// Paylaşım fotoğrafı ve parça kopyaları (sözleşme 9.1, mimari 6.5): kendi paylaşımlarım
// `cachePolicy="disk"`, arkadaşlarınkiler `cachePolicy="memory"` (diske yazılmaz; bağlantısızken
// akışta yer tutucu). Oturum yoksa istek yapılmaz. Önbellek anahtarı sahibin kimliğini içerir;
// çıkışta disk ve bellek önbelleği silinir (ItemImage.tsx temizleyicisi).
import type { MediaRef, MediaSize } from '@kombin/contract';
import { Image } from 'expo-image';
import { StyleSheet, View, type ImageStyle, type StyleProp, type ViewStyle } from 'react-native';
import { queryPersister } from '../query/queryClient.ts';
import { useSession } from '../session/session.ts';
import { useTheme } from '../theme/theme.ts';
import { mediaCacheKey, mediaUrl } from './ItemImage.tsx';

export function ShareImage({
  media,
  size,
  own,
  noCache = false,
  contentFit = 'cover',
  style,
  testID,
}: {
  media: MediaRef;
  size: MediaSize;
  /** Kendi paylaşımım: disk önbelleği; değilse yalnız bellek. */
  own: boolean;
  /**
   * Hiç önbelleğe alınmaz (`cachePolicy="none"`): moderatör ekranındaki şikayet içeriği (M-04,
   * g6-ayarlar-10 notu "medya yalnız bu ekran açıkken önbelleksiz yüklenir, diske yazılmaz").
   */
  noCache?: boolean;
  contentFit?: 'cover' | 'contain';
  style?: StyleProp<ImageStyle>;
  testID?: string;
}) {
  const { colors } = useTheme();
  const session = useSession();
  const owner = queryPersister.getOwner();
  const usable = media.sizes.includes(size) ? size : (media.sizes[0] ?? size);
  if (session.token === null || owner === null) {
    return (
      <View
        testID={testID}
        style={[styles.fill, { backgroundColor: colors.surface2 }, style as StyleProp<ViewStyle>]}
      />
    );
  }
  return (
    <Image
      testID={testID}
      source={{
        uri: mediaUrl(media.mediaId, usable),
        headers: { Authorization: `Bearer ${session.token}` },
        cacheKey: mediaCacheKey(owner, media.mediaId, usable),
      }}
      cachePolicy={noCache ? 'none' : own ? 'disk' : 'memory'}
      recyclingKey={media.mediaId}
      contentFit={contentFit}
      accessible={false}
      style={[styles.fill, { backgroundColor: colors.surface2 }, style]}
    />
  );
}

const styles = StyleSheet.create({
  fill: { width: '100%', height: '100%' },
});

// Kendi gardırop görselleri (sözleşme 9.1, mimari 6.5): `expo-image`, jeton başlıklı istek,
// `cachePolicy="disk"` (bağlantısız çalışma, mimari 8.5). Önbellek anahtarı sahibin kimliğini
// içerir: aynı cihazda başka bir hesabın önbelleğe düşmüş görseli asla eşleşmez. Çıkışta ve
// kullanıcı değişiminde disk ve bellek önbelleği silinir (registerUserDataCleaner).
// Arkadaşların görselleri (M5) `cachePolicy="memory"` ile ayrı bileşende gösterilir.
import type { MediaRef, MediaSize } from '@kombin/contract';
import { API_PREFIX } from '@kombin/contract';
import { Image } from 'expo-image';
import { StyleSheet, View, type ImageStyle, type StyleProp, type ViewStyle } from 'react-native';
import { API_URL } from '../config.ts';
import { queryPersister } from '../query/queryClient.ts';
import { useSession } from '../session/session.ts';
import { registerUserDataCleaner } from '../session/userData.ts';
import { useTheme } from '../theme/theme.ts';

/** Kesik görüntünün sabit açık nötr zemini (README 6.7, temadan bağımsız). */
export const CUTOUT_BACKGROUND = '#EFEBE5';

registerUserDataCleaner(async () => {
  await Promise.all([
    Image.clearDiskCache().catch(() => false),
    Image.clearMemoryCache().catch(() => false),
  ]);
});

export function mediaUrl(mediaId: string, size: MediaSize): string {
  return `${API_URL}${API_PREFIX}/media/${mediaId}/${size}`;
}

/** Önbellek anahtarı: sahip + medya + boyut. */
export function mediaCacheKey(owner: string, mediaId: string, size: MediaSize): string {
  return `${owner}:${mediaId}:${size}`;
}

export interface ItemImageProps {
  media: MediaRef;
  size: MediaSize;
  /** Kesik görüntü: açık nötr zemin üstünde, sığdırılarak (README 6.7). */
  cutout?: boolean;
  style?: StyleProp<ImageStyle>;
  /** Kart soluk (kirli). */
  dimmed?: boolean;
  /** Zeminsiz (avatara giydirilen kesik görüntü, README 6.9). */
  transparent?: boolean;
  testID?: string;
}

export function ItemImage({
  media,
  size,
  cutout = false,
  style,
  dimmed,
  transparent = false,
  testID,
}: ItemImageProps) {
  const { colors } = useTheme();
  const session = useSession();
  const owner = queryPersister.getOwner();
  const usable = media.sizes.includes(size) ? size : (media.sizes[0] ?? size);
  const background = transparent ? 'transparent' : cutout ? CUTOUT_BACKGROUND : colors.surface2;
  if (session.token === null || owner === null) {
    // Oturum yokken görsel istenmez (giriş yapmamış kişiye medya sunulmaz).
    return (
      <View
        testID={testID}
        style={[styles.fill, { backgroundColor: background }, style as StyleProp<ViewStyle>]}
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
      cachePolicy="disk"
      recyclingKey={media.mediaId}
      contentFit={cutout ? 'contain' : 'cover'}
      accessible={false}
      style={[styles.fill, { backgroundColor: background }, dimmed && styles.dimmed, style]}
    />
  );
}

const styles = StyleSheet.create({
  fill: { width: '100%', height: '100%' },
  dimmed: { opacity: 0.45 },
});

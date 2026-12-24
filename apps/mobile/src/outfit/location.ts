// Telefonun konum izni ve konumu (KOMBIN-HAVA-01, YASAL-02). İzin YALNIZ uygulama içi rıza
// verildikten sonra istenir (K-01 "Konumumu kullan" → 6.6 başarılı). Yaklaşık konum yeterlidir;
// koordinat `coarsenLocation` (@kombin/contract; karar 56) ile en az 3 km²'lik ızgara hücresine
// (~2 km) kabalaştırılır, yalnız 10.1 gövdesinde gider, hiçbir yere yazılmaz. Ham koordinat bu
// dosyadan dışarı çıkmaz.
import { coarsenLocation } from '@kombin/contract';
import * as Location from 'expo-location';
import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';

export type LocationPermission = 'unknown' | 'granted' | 'denied' | 'undetermined';

function toPermission(response: { status: string }): LocationPermission {
  if (response.status === 'granted') return 'granted';
  if (response.status === 'denied') return 'denied';
  return 'undetermined';
}

export async function readLocationPermission(): Promise<LocationPermission> {
  try {
    return toPermission(await Location.getForegroundPermissionsAsync());
  } catch {
    return 'denied';
  }
}

export async function requestLocationPermission(): Promise<LocationPermission> {
  try {
    return toPermission(await Location.requestForegroundPermissionsAsync());
  } catch {
    return 'denied';
  }
}

/** İzin durumu; uygulama öne gelince yeniden okunur (Ayarlar'dan değişmiş olabilir). */
export function useLocationPermission(): {
  permission: LocationPermission;
  setPermission: (value: LocationPermission) => void;
} {
  const [permission, setPermission] = useState<LocationPermission>('unknown');
  const refresh = useCallback(() => {
    void readLocationPermission().then(setPermission);
  }, []);
  useEffect(() => {
    refresh();
    const subscription = AppState.addEventListener('change', (status) => {
      if (status === 'active') refresh();
    });
    return () => subscription.remove();
  }, [refresh]);
  return { permission, setPermission };
}

/** Konum alınamadı (servis kapalı, zaman aşımı): K-02'ye geçilir. Koordinat içermez. */
export class LocationUnavailableError extends Error {
  constructor() {
    super('Konum alınamadı.');
    this.name = 'LocationUnavailableError';
  }
}

const POSITION_TIMEOUT_MS = 10_000;

export async function currentRoundedPosition(): Promise<{ lat: number; lon: number }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const position = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Low }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), POSITION_TIMEOUT_MS);
      }),
    ]).catch(() => null);
    const fix =
      position ??
      (await Location.getLastKnownPositionAsync({ maxAge: 30 * 60_000 }).catch(() => null));
    if (!fix) throw new LocationUnavailableError();
    // Sözleşme 10.1: telefon kabalaştırır, sunucu yeniden uygular (idempotent).
    try {
      return coarsenLocation(fix.coords.latitude, fix.coords.longitude);
    } catch {
      // Geçersiz koordinat (sonlu değil / aralık dışı): konum alınamadı sayılır, değer yazılmaz.
      throw new LocationUnavailableError();
    }
  } finally {
    if (timer) clearTimeout(timer);
  }
}

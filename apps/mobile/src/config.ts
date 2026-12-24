// Derleme ayarları. API adresi derleme anında `EXPO_PUBLIC_API_URL` ile verilir (mimari 8.6,
// sözleşme 1.1); gizli değildir. Örnek: apps/mobile/env.example.
import Constants from 'expo-constants';
import { APP_VERSION_PATTERN } from '@kombin/contract';

const DEV_API_URL = 'http://localhost:3100';

/**
 * API adresini çözer. Geliştirmede boşsa yerel adres kullanılır. Üretim paketinde (`!__DEV__`)
 * adres zorunludur ve `https://` ile başlamalıdır; değilse açılışta açık hata atılır (Kugisaki M1
 * bulgu 5): jeton düz HTTP'ye veya yanlış sunucuya gitmesin.
 */
export function resolveApiUrl(raw: string | undefined, isDev: boolean): string {
  const trimmed = raw?.trim() ?? '';
  if (!isDev) {
    if (trimmed === '') {
      throw new Error('Yapılandırma hatası: üretim derlemesinde EXPO_PUBLIC_API_URL boş.');
    }
    if (!/^https:\/\/[^\s/]+/i.test(trimmed)) {
      throw new Error('Yapılandırma hatası: üretimde EXPO_PUBLIC_API_URL https:// ile başlamalı.');
    }
  }
  return (trimmed === '' ? DEV_API_URL : trimmed).replace(/\/+$/, '');
}

function readApiUrl(): string {
  return resolveApiUrl(process.env.EXPO_PUBLIC_API_URL, typeof __DEV__ === 'boolean' && __DEV__);
}

function readAppVersion(): string {
  const version = Constants.expoConfig?.version;
  // `X-App-Version` semver olmalı (sözleşme 1.3); bozuksa sunucu yok sayardı, biz de göndermeyiz.
  return version !== undefined && APP_VERSION_PATTERN.test(version) ? version : '0.0.0';
}

export const API_URL = readApiUrl();
export const APP_VERSION = readAppVersion();

/** Mağaza adresleri (S-02 "Güncelle"). iOS App Store kimliği mağaza kaydından sonra belli olur. */
export const ANDROID_PACKAGE = Constants.expoConfig?.android?.package ?? null;
export const IOS_APP_STORE_ID = process.env.EXPO_PUBLIC_IOS_APP_STORE_ID?.trim() || null;

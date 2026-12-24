// "Güncelle" düğmesinin açtığı mağaza sayfası (S-02): iOS App Store, Android Google Play.
import { Linking, Platform } from 'react-native';
import { ANDROID_PACKAGE, IOS_APP_STORE_ID } from '../config.ts';

export interface StoreLinks {
  primary: string;
  fallback: string;
}

export function storeLinks(
  os: string = Platform.OS,
  androidPackage: string | null = ANDROID_PACKAGE,
  iosAppStoreId: string | null = IOS_APP_STORE_ID,
): StoreLinks | null {
  if (os === 'android' && androidPackage) {
    return {
      primary: `market://details?id=${androidPackage}`,
      fallback: `https://play.google.com/store/apps/details?id=${androidPackage}`,
    };
  }
  if (os === 'ios' && iosAppStoreId && /^\d+$/.test(iosAppStoreId)) {
    return {
      primary: `itms-apps://apps.apple.com/app/id${iosAppStoreId}`,
      fallback: `https://apps.apple.com/app/id${iosAppStoreId}`,
    };
  }
  return null;
}

export async function openStore(links: StoreLinks): Promise<void> {
  try {
    await Linking.openURL(links.primary);
  } catch {
    await Linking.openURL(links.fallback).catch(() => undefined);
  }
}

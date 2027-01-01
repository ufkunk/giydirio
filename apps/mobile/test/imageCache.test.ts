// A18 K1: soğuk açılışta yalnız kök yerleşim yüklüyken görsel temizleyicisi kayıtlı olmalı.
// Bu dosya bilerek appHarness'i veya bir ekranı içe ALMAZ: onlar ItemImage'ı da yükler ve
// temizleyicinin kök yerleşimden kaydolmadığını gizler.
import type { Me } from '@kombin/contract';
import { Image } from 'expo-image';
import '../src/app/_layout';
import { appQueryClient } from '../src/query/queryClient';
import { SECURE_KEYS } from '../src/session/secureStorage';
import { clearUserData, completeSignIn } from '../src/session/userData';
import { secureStoreMap } from './helpers';

afterEach(() => {
  jest.restoreAllMocks();
  appQueryClient.clear();
});

function spyCaches() {
  return {
    disk: jest.spyOn(Image, 'clearDiskCache').mockResolvedValue(true),
    memory: jest.spyOn(Image, 'clearMemoryCache').mockResolvedValue(true),
  };
}

describe('görsel önbelleği, hiçbir ekran yüklenmeden', () => {
  it('clearUserData disk ve bellek görsellerini siler', async () => {
    const { disk, memory } = spyCaches();
    await clearUserData(appQueryClient);
    expect(disk).toHaveBeenCalledTimes(1);
    expect(memory).toHaveBeenCalledTimes(1);
  });

  it('farklı kullanıcı girince önceki kullanıcının görselleri silinir', async () => {
    const { disk, memory } = spyCaches();
    secureStoreMap().set(SECURE_KEYS.cacheOwner, 'onceki-kullanici');
    const me = { id: 'yeni-kullanici' } as unknown as Me;
    await completeSignIn(appQueryClient, { token: 'B'.repeat(43), me });
    expect(disk).toHaveBeenCalledTimes(1);
    expect(memory).toHaveBeenCalledTimes(1);
  });
});

// Sürüm kontrolü (mimari 8.7) ve sorgu yeniden deneme kuralı.
import { ApiError, NetworkError } from '../src/api/errors';
import {
  applyMinAppVersion,
  getUpdateGate,
  markUpdateRequired,
  resetUpdateGateForTests,
} from '../src/api/updateGate';
import { shouldRetry } from '../src/query/queryClient';
import { storeLinks } from '../src/update/storeLink';

beforeEach(() => resetUpdateGateForTests());

describe('updateGate', () => {
  it('minAppVersion uygulama sürümünden büyükse Güncelle gerekir', () => {
    applyMinAppVersion('1.1.0', '1.0.3');
    expect(getUpdateGate()).toEqual({ required: true, minAppVersion: '1.1.0' });
  });

  it('eşit veya küçükse gerekmez; 0.0.0 kapalıdır', () => {
    applyMinAppVersion('1.0.3', '1.0.3');
    expect(getUpdateGate().required).toBe(false);
    applyMinAppVersion('0.0.0', '0.1.0');
    expect(getUpdateGate().required).toBe(false);
  });

  it('bozuk sürüm yok sayılır', () => {
    applyMinAppVersion('1.x', '0.1.0');
    expect(getUpdateGate()).toEqual({ required: false, minAppVersion: null });
  });

  it('426 kararı çalıştırma boyunca kalır, meta en düşük sürümü ekler', () => {
    markUpdateRequired();
    expect(getUpdateGate()).toEqual({ required: true, minAppVersion: null });
    applyMinAppVersion('0.0.0', '0.1.0');
    expect(getUpdateGate()).toEqual({ required: true, minAppVersion: '0.0.0' });
  });
});

describe('shouldRetry', () => {
  const error = (status: number, code = 'X') => new ApiError({ status, code, message: '' });

  it('4xx (401, 426, 429 dahil) yeniden denenmez', () => {
    for (const status of [400, 401, 403, 404, 409, 426, 429]) {
      expect(shouldRetry(0, error(status))).toBe(false);
    }
  });

  it('5xx ve bağlantı hatası en çok 2 kez denenir', () => {
    expect(shouldRetry(0, error(503))).toBe(true);
    expect(shouldRetry(2, error(503))).toBe(false);
    expect(shouldRetry(1, new NetworkError())).toBe(true);
    expect(shouldRetry(2, new NetworkError())).toBe(false);
  });
});

describe('storeLinks', () => {
  it('Android Google Play, iOS App Store kimliğiyle', () => {
    expect(storeLinks('android', 'com.giydirio.app', null)?.fallback).toBe(
      'https://play.google.com/store/apps/details?id=com.giydirio.app',
    );
    expect(storeLinks('ios', null, '123456')?.primary).toBe(
      'itms-apps://apps.apple.com/app/id123456',
    );
    expect(storeLinks('ios', null, null)).toBeNull();
  });
});

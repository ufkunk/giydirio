// Telefonun yerel günü ve saat dilimi (requirements "Temel ilkeler, gün ve saat"; sözleşme 10.1,
// 11.1 `timeZone`). Gün sunucuda da `timeZone`'dan hesaplanır; istemci yalnız önbellek anahtarı ve
// "o gün geçerli" seçimler (bugünlük şehir, elle mevsim) için kullanır.
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

export function deviceTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === 'string' && zone.length > 0 ? zone : 'UTC';
  } catch {
    return 'UTC';
  }
}

const pad = (value: number) => String(value).padStart(2, '0');

/** Yerel gün `YYYY-MM-DD`. */
export function localDateOf(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Bir sonraki yerel gece yarısına kalan süre (ms; en az 1 sn). */
export function msUntilNextDay(now: Date = new Date()): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
  return Math.max(1_000, next.getTime() - now.getTime());
}

/**
 * Ekran açıkken gün değişirse yenilenen yerel gün: gece yarısı zamanlayıcısı + uygulama öne
 * gelince yeniden okuma (arka planda zamanlayıcı çalışmayabilir).
 */
export function useLocalDate(): string {
  const [day, setDay] = useState(() => localDateOf());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      setDay(localDateOf());
      if (timer) clearTimeout(timer);
      timer = setTimeout(refresh, msUntilNextDay());
    };
    timer = setTimeout(refresh, msUntilNextDay());
    const subscription = AppState.addEventListener('change', (status) => {
      if (status === 'active') refresh();
    });
    return () => {
      if (timer) clearTimeout(timer);
      subscription.remove();
    };
  }, []);
  return day;
}

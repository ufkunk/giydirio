// Çift dokunuşta iki ekran açılmasın (Kugisaki M6a K-6): ilk `push`'tan sonra ekran yeniden odak
// alana kadar (geri dönülene kadar) sonraki `push`'lar yok sayılır. Takılı kalmasın diye kilit
// en geç 1 sn sonra da kalkar (ör. gezinme gerçekleşmediyse).
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useCallback, useRef } from 'react';

const MAX_LOCK_MS = 1000;

export function useSinglePush(): (href: Href) => void {
  const router = useRouter();
  const lockedAt = useRef<number | null>(null);

  useFocusEffect(
    useCallback(() => {
      lockedAt.current = null;
    }, []),
  );

  return useCallback(
    (href: Href) => {
      const now = Date.now();
      if (lockedAt.current !== null && now - lockedAt.current < MAX_LOCK_MS) return;
      lockedAt.current = now;
      router.push(href);
    },
    [router],
  );
}

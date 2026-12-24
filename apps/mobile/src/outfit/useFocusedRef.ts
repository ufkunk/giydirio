// Ekran şu an odakta mı (ref; render tetiklemez). İstek sürerken kişi geri dönerse istek bitince
// yapılacak `router.back()` / `router.replace()` başka bir ekranı kapatmasın diye denetlenir.
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, type RefObject } from 'react';

export function useFocusedRef(): RefObject<boolean> {
  const focused = useRef(false);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      return () => {
        focused.current = false;
      };
    }, []),
  );
  return focused;
}

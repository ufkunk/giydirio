// Ana sekmeler (akis.md bölüm 2). Başlıklar sekme ekranlarının kendi üst barındadır. İlk sekme Akış;
// kayıt + doğrulama biter bitmez Gardırop açılır (KOMBIN-HESAP-01; authMemory.landingTab).
// Sekmeler açıldıktan hemen sonra, `me.pendingAlerts`'ta okunmamış "Paylaşımın kaldırıldı" varsa
// tek seferlik S-07 penceresi gösterilir (açılışta ve öne gelince `me` yenilenir; api/me.ts).
import { useQueryClient } from '@tanstack/react-query';
import type { Me } from '@kombin/contract';
import { useRouter } from 'expo-router';
import { Tabs } from 'expo-router/js-tabs';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { markNotificationsRead, removedShareAlertIds, useMe } from '../../api/me.ts';
import { useUpdateGate } from '../../api/updateGate.ts';
import { useLaunchDone } from '../../navigation/launch.ts';
import { takeLandingTab } from '../../auth/authMemory.ts';
import { openLegal } from '../../auth/legalLinks.ts';
import { RemovedSharesDialog } from '../../components/RemovedSharesDialog.tsx';
import { TabBar } from '../../components/TabBar.tsx';
import { TABS } from '../../navigation/tabs.ts';
import { patchQueryData } from '../../query/patchCache.ts';
import { ME_QUERY_KEY } from '../../session/userData.ts';
import { SOCIAL_KEYS } from '../../social/api.ts';
import { useBadgesPolling } from '../../social/badges.ts';
import { UploadStrip } from '../../upload/UploadStrip.tsx';

export default function TabsLayout() {
  const router = useRouter();
  // Rozet yoklaması (6.8): yalnız ana sekmeler açıkken ve ön planda; sekmelerin üstündeki ekranlar
  // açıkken de sürer (sekme yerleşimi takılı kalır).
  useBadgesPolling();

  useEffect(() => {
    const landing = takeLandingTab();
    if (landing !== null && landing !== 'index' && TABS.some((tab) => tab.name === landing)) {
      router.navigate(`/${landing}` as never);
    }
  }, [router]);

  return (
    <>
      <Tabs
        screenOptions={{ headerShown: false }}
        backBehavior="firstRoute"
        tabBar={(props) => (
          <>
            <UploadStrip />
            <TabBar {...props} />
          </>
        )}
      >
        {TABS.map((tab) => (
          <Tabs.Screen key={tab.name} name={tab.name} options={{ title: tab.title }} />
        ))}
      </Tabs>
      <RemovedSharesAlert />
    </>
  );
}

/**
 * S-07. "Tamam" bekleyenlerin hepsini birlikte okundu yapar (14.2 `ids`; `all: true` öbür
 * bildirimleri de okundu yapardı). Pencere hemen kapanır; istek sürerken gelen `me` yanıtı aynı
 * kimlikleri yeniden göstermez. İstek başarısız olursa (bağlantı yok) kimlikler okunmamış kalır ve
 * sonraki `me` yenilemesinde pencere yeniden çıkar.
 */
function RemovedSharesAlert() {
  const queryClient = useQueryClient();
  const me = useMe(true);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  // Pencere yalnız açılış bittikten sonra ve "Güncelle" ekranı yokken açılır (Kugisaki M2b K-1):
  // yerel Modal kök yerleşimdeki perdelerin üstünde çizilir.
  const launchDone = useLaunchDone();
  const gate = useUpdateGate();
  const ready = launchDone && !gate.required;
  const ids = useMemo(
    () => (ready ? removedShareAlertIds(me.data).filter((id) => !dismissed.has(id)) : []),
    [ready, me.data, dismissed],
  );

  const dismiss = useCallback(() => {
    if (ids.length === 0) return;
    setDismissed((current) => new Set([...current, ...ids]));
    patchQueryData<Me>(queryClient, ME_QUERY_KEY, (old) =>
      old && Array.isArray(old.pendingAlerts)
        ? {
            ...old,
            pendingAlerts: old.pendingAlerts.filter((a) => !ids.includes(a.notificationId)),
          }
        : old,
    );
    void markNotificationsRead(ids)
      .then(() => queryClient.invalidateQueries({ queryKey: SOCIAL_KEYS.badgesRoot }))
      .catch(() => {
        setDismissed((current) => {
          const next = new Set(current);
          for (const id of ids) next.delete(id);
          return next;
        });
      });
  }, [ids, queryClient]);

  return (
    <RemovedSharesDialog
      count={ids.length}
      onDismiss={dismiss}
      onOpenGuidelines={() => void openLegal(queryClient, 'COMMUNITY_GUIDELINES')}
    />
  );
}

// Sahibine bağlı kalıcı sorgu önbelleği (mimari 8.5 "Kullanıcıya bağlılık").
//
// Kayıt diske `{ owner, client }` olarak yazılır; `owner` = önbelleğin sahibi (`Me.id`).
// - Sahip, `persistClient` ÇAĞRILDIĞI ANDA kayda yazılır (gecikmeli yazma anındaki değil). Böylece
//   A'nın verisi gecikmeli olarak diske düşse bile sahip etiketi "A" olur.
// - Geri yüklemede kayıttaki sahip, güvenli depodaki sahiple (setPersistOwner) karşılaştırılır;
//   uyuşmazsa veya etiket yoksa kayıt silinir, hiçbir veri belleğe alınmaz.
// - `removeClient` bir "kuşak" sayacını artırır: temizlikten önce sıraya girmiş bekleyen yazma
//   düşürülür (Kugisaki M1 bulgu 1: throttle'lı yazma removeClient'tan sonra A'yı yazıyordu).
// - Sahip yokken (oturum hiç açılmadı, çıkış yapıldı) diske hiçbir şey yazılmaz.
// - Ömür sorgu başınadır (A18 K2): kütüphanenin `maxAge` denetimi kaydın son YAZILMA anına bakar ve
//   her yazmada yenilenir. Bu yüzden verisi (`dataUpdatedAt`) `maxAgeMs`'den eski sorgular hem
//   yazarken hem geri yüklerken elenir; geri yüklemede elenen veri diskten de hemen silinir.
//   Bellekteki sorgulara dokunulmaz. Geleceğe tarihli veri de elenir: telefonun saati ileriyken
//   alınıp saat düzeltildiyse yaşı bilinemez ve 7 günden uzun kalabilirdi.
// - Yenilemesi başarısız olmuş sorgu (hangileri: queryClient.ts) son başarılı hâliyle yazılır: hata
//   diske girmez, zamanı değişmez, bayat işaretli açılır (A19).
import type { PersistedClient, Persister } from '@tanstack/react-query-persist-client';

export interface KeyValueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

interface StoredRecord {
  owner: string;
  client: PersistedClient;
}

export interface OwnedPersister extends Persister {
  setOwner(owner: string | null): void;
  getOwner(): string | null;
  /** Bekleyen yazmayı hemen yapar (testler ve uygulama arka plana geçerken). */
  flush(): Promise<void>;
}

/** Saatin ağdan küçük düzeltmeleri veriyi düşürmesin diye geleceğe tanınan pay. */
export const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * Verisi `maxAgeMs`'den eski veya geleceğe tarihli sorgular çıkarılmış kayıt; elenen yoksa aynı
 * nesne döner.
 */
function withoutExpiredQueries(client: PersistedClient, maxAgeMs: number): PersistedClient {
  const now = Date.now();
  const oldest = now - maxAgeMs;
  const newest = now + FUTURE_TOLERANCE_MS;
  const { queries } = client.clientState;
  const kept = queries.filter(
    ({ state }) => state.dataUpdatedAt >= oldest && state.dataUpdatedAt <= newest,
  );
  if (kept.length === queries.length) return client;
  return { ...client, clientState: { ...client.clientState, queries: kept } };
}

/** Hatalı sorguları son başarılı hâllerine çevirir; ekran hatayla değil eldeki veriyle açılır. */
function withoutErrors(client: PersistedClient): PersistedClient {
  const queries = client.clientState.queries.map((query) =>
    query.state.status === 'error' && query.state.data !== undefined
      ? {
          ...query,
          state: {
            ...query.state,
            status: 'success' as const,
            error: null,
            fetchFailureCount: 0,
            fetchFailureReason: null,
            isInvalidated: true,
          },
        }
      : query,
  );
  return { ...client, clientState: { ...client.clientState, queries } };
}

export function createOwnedPersister(options: {
  storage: KeyValueStorage;
  key: string;
  /** Bir sorgunun verisi alındıktan sonra diskte en çok bu kadar kalır. */
  maxAgeMs: number;
  throttleMs?: number;
}): OwnedPersister {
  const { storage, key, maxAgeMs, throttleMs = 1000 } = options;
  let owner: string | null = null;
  let generation = 0;
  let pending: { record: StoredRecord; generation: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  async function write(): Promise<void> {
    timer = null;
    const job = pending;
    pending = null;
    if (!job || job.generation !== generation) return;
    try {
      const client = withoutErrors(withoutExpiredQueries(job.record.client, maxAgeMs));
      await storage.setItem(key, JSON.stringify({ owner: job.record.owner, client }));
    } catch {
      // Disk yazılamazsa önbellek yalnız bellekte kalır.
    }
  }

  return {
    setOwner(next) {
      owner = next;
    },
    getOwner() {
      return owner;
    },
    persistClient(client) {
      if (owner === null) return;
      pending = { record: { owner, client }, generation };
      timer ??= setTimeout(() => void write(), throttleMs);
    },
    async restoreClient() {
      const startedAt = generation;
      const raw = await storage.getItem(key).catch(() => undefined);
      if (raw === undefined) return undefined;
      if (raw === null) return undefined;
      // Okuma sürerken temizlik yapıldıysa (kuşak değişti) okunan kayıt artık geçersizdir; diskte
      // yeni sahibin kaydı olabilir, ona dokunulmaz.
      if (startedAt !== generation) return undefined;
      try {
        const record = JSON.parse(raw) as Partial<StoredRecord>;
        if (owner !== null && record.owner === owner && record.client) {
          const client = withoutExpiredQueries(record.client, maxAgeMs);
          if (client !== record.client) {
            // Yeniden yazılamazsa süresi geçen veri diskte kalmasın diye kayıt silinir.
            await storage
              .setItem(key, JSON.stringify({ owner, client }))
              .catch(() => (startedAt === generation ? storage.removeItem(key) : undefined))
              .catch(() => undefined);
            // Yazma sürerken temizlik yapıldıysa eski veri belleğe alınmaz.
            if (startedAt !== generation) return undefined;
          }
          return client;
        }
      } catch {
        // Okunamayan kayıt "farklı kullanıcı" gibi silinir.
      }
      await storage.removeItem(key).catch(() => undefined);
      return undefined;
    },
    async removeClient() {
      generation += 1;
      pending = null;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      await storage.removeItem(key);
    },
    async flush() {
      if (timer !== null) {
        clearTimeout(timer);
        await write();
      }
    },
  };
}

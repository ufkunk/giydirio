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

export function createOwnedPersister(options: {
  storage: KeyValueStorage;
  key: string;
  throttleMs?: number;
}): OwnedPersister {
  const { storage, key, throttleMs = 1000 } = options;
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
      await storage.setItem(key, JSON.stringify(job.record));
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
      const raw = await storage.getItem(key).catch(() => undefined);
      if (raw === undefined) return undefined;
      if (raw === null) return undefined;
      try {
        const record = JSON.parse(raw) as Partial<StoredRecord>;
        if (owner !== null && record.owner === owner && record.client) return record.client;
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

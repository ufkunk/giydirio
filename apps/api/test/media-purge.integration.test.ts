// `media.purge` gerçek Postgres ve gerçek dosyalarla (A31, Kugisaki Ö-1): satır dosyadan sonra silinir,
// yarıda kesilen tarama iz bırakır, silinemeyen dosya kuyrukta kalır, denemesi dolan satır seyrek denenir.
// A33: dosyası bulunamayan satır yalnız medya klasörü doğrulanınca düşer.
import { writeFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import type { PrismaClient } from '../src/db.ts';
import {
  mediaPurgeJob,
  PURGE_FAST_ATTEMPTS,
  PURGE_SLOW_INTERVAL_MS,
  purgeDeletedMedia,
} from '../src/jobs/media-purge.ts';
import { MediaStorage } from '../src/media/storage.ts';
import {
  FakeClock,
  K5_TABLES,
  createTestMediaStorage,
  createTestPrisma,
  describeDb,
  truncate,
} from './helpers.ts';
import { insertItem, silentLog } from './wardrobe-helpers.ts';

describeDb('media.purge (Postgres)', () => {
  let prisma: PrismaClient;
  let storage: MediaStorage;
  let ownerId: string | null = null;

  beforeAll(() => {
    prisma = createTestPrisma();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await truncate(prisma, K5_TABLES);
    ownerId = null;
    storage = createTestMediaStorage();
    await storage.init();
  });

  /** Kuyruk satırı ve üç dosyası (iki boyut + yüklenen dosya). */
  async function enqueue(attempts = 0) {
    const storageKey = storage.newStorageKey('items');
    const uploadKey = storage.newUploadKey();
    const files = [
      storage.variantPath(storageKey, 'large'),
      storage.variantPath(storageKey, 'small'),
      storage.uploadPath(uploadKey),
    ];
    for (const file of files) await writeFile(file, 'x');
    await prisma.mediaDeletionQueue.create({ data: { storageKey, uploadKey, attempts } });
    return { storageKey, files };
  }
  type Entry = Awaited<ReturnType<typeof enqueue>>;

  /** İşlenmiş medya satırı; `present` ise `storage` klasöründe dosyasıyla. */
  async function liveMedia(present = true, processedAt = new Date('2026-12-01T00:00:00.000Z')) {
    if (ownerId === null) {
      await prisma.$executeRaw`INSERT INTO usernames (username_key) VALUES ('purge_sahibi')`;
      const [user] = await prisma.$queryRaw<{ id: string }[]>`
        INSERT INTO users (email, username, username_key, display_name, password_hash,
                           email_verified_at, age_check_passed_at, updated_at)
        VALUES ('purge@ornek.test', 'purge_sahibi', 'purge_sahibi', 'Ad', 'x', now(), now(), now())
        RETURNING id`;
      ownerId = user!.id;
    }
    const item = await insertItem(prisma, ownerId);
    const storageKey = storage.newStorageKey('items');
    await prisma.$executeRaw`
      INSERT INTO media_files (owner_id, kind, wardrobe_item_id, storage_key, processed_at,
                               width, height, large_bytes, small_bytes)
      VALUES (${ownerId}::uuid, 'ITEM_PHOTO', ${item.id}::uuid, ${storageKey}, ${processedAt},
              10, 10, 1, 1)`;
    if (present) await writeFile(storage.variantPath(storageKey, 'small'), 'x');
  }

  const left = async ({ files }: Entry) =>
    (await Promise.all(files.map((f) => storage.exists(f)))).filter(Boolean).length;
  const queued = async () =>
    (await prisma.mediaDeletionQueue.findMany({ orderBy: { id: 'asc' } })).map((r) => [
      r.storageKey,
      r.attempts,
    ]);
  /** Aynı klasör; verilen anahtarların silinmesi `EBUSY` verir. */
  function failing(...entries: Entry[]): MediaStorage {
    const broken = new MediaStorage(storage.root);
    broken.purge = async (key, uploadKey) => {
      if (entries.some((e) => e.storageKey === key)) {
        throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      }
      return storage.purge(key, uploadKey);
    };
    return broken;
  }
  const purge = (s: MediaStorage = storage, includeSlow = false) =>
    purgeDeletedMedia({ prisma, storage: s, log: silentLog }, { includeSlow });

  it('A33: worker boş (yanlış) medya klasörüyle açılırsa satır düşmez; doğru klasörle dosya silinir', async () => {
    await liveMedia();
    const a = await enqueue();
    const wrong = createTestMediaStorage();
    await wrong.init();
    const warns: object[] = [];
    const log = { ...silentLog, warn: (obj: object) => void warns.push(obj) };
    expect(await purgeDeletedMedia({ prisma, storage: wrong, log })).toBe(0);
    expect(await queued()).toEqual([[a.storageKey, 1]]);
    expect(warns).toEqual([{ job: 'media.purge', reason: 'media_dir_unverified', rows: 1 }]);
    expect(await purge()).toBe(1);
    expect(await left(a)).toBe(0);
    expect(await queued()).toEqual([]);
  });

  it('A33: işlenmiş medya satırı yokken dosya yine silinir; dosyasız satır klasör doğrulanana kadar bekler', async () => {
    const a = await enqueue();
    const gone = await enqueue();
    for (const f of gone.files) await storage.remove(f);
    expect(await purge()).toBe(1);
    expect(await left(a)).toBe(0);
    expect(await queued()).toEqual([[gone.storageKey, 1]]);
    await liveMedia();
    expect(await purge()).toBe(1);
    expect(await queued()).toEqual([]);
  });

  it('A33: yanlış klasörde biriken yeni dosyalar yetmez; eskilerin çoğu diskteyse klasör doğrulanır', async () => {
    for (let i = 0; i < 3; i++) await liveMedia(false);
    const later = new Date('2026-12-02T00:00:00.000Z');
    for (let i = 0; i < 2; i++) await liveMedia(true, later); // 2 / 5
    const gone = await enqueue();
    for (const f of gone.files) await storage.remove(f);
    expect(await purge()).toBe(0);
    for (let i = 0; i < 2; i++) await liveMedia(true, later); // 4 / 7
    expect(await purge()).toBe(1);
  });

  it('A33: yalnız en eski 20 satıra bakılır; sonradan işlenen dosya sayısı sonucu değiştirmez', async () => {
    for (let i = 0; i < 20; i++) await liveMedia(false);
    for (let i = 0; i < 25; i++) await liveMedia(true, new Date('2026-12-02T00:00:00.000Z'));
    const gone = await enqueue();
    for (const f of gone.files) await storage.remove(f);
    expect(await purge()).toBe(0);
  });

  it('dosyalar silinir, satır kalkar; doğrulanan klasörde dosyası olmayan satır da kalkar', async () => {
    await liveMedia();
    const a = await enqueue();
    const gone = await enqueue();
    for (const f of gone.files) await storage.remove(f);
    expect(await purge()).toBe(2);
    expect(await left(a)).toBe(0);
    expect(await queued()).toEqual([]);
  });

  it('worker silmenin ortasında ölürse satırlar kuyrukta kalır, sonraki tarama hepsini siler', async () => {
    await liveMedia(); // dosyası silinmiş ilk satır, klasör doğrulanınca düşer
    const entries = [await enqueue(), await enqueue(), await enqueue()];
    // İkinci dosyada sonsuza dek asılı kalan tarama: ölen süreç gibi bir daha yazı yapmaz.
    const dying = new MediaStorage(storage.root);
    let calls = 0;
    await new Promise<void>((reached) => {
      dying.purge = async (key, uploadKey) => {
        if (++calls === 2) {
          reached();
          await new Promise(() => {});
        }
        return storage.purge(key, uploadKey);
      };
      void purge(dying);
    });
    expect(await left(entries[0]!)).toBe(0);
    expect(await left(entries[1]!)).toBe(3);
    expect(await queued()).toEqual(entries.map((e) => [e.storageKey, 0]));

    // Yarım kalan tarama satır kilidi de tutmaz.
    expect(await purge()).toBe(3);
    for (const e of entries) expect(await left(e)).toBe(0);
    expect(await queued()).toEqual([]);
  });

  it('satır silme yazısı düşerse satır kalır; dosyası gitmiş satır sonraki taramada kalkar', async () => {
    await liveMedia();
    const a = await enqueue();
    const broken = new Proxy(prisma, {
      get: (target, prop) =>
        prop === '$executeRaw'
          ? () => Promise.reject(new Error('bağlantı koptu'))
          : (Reflect.get(target, prop) as unknown),
    });
    await expect(purgeDeletedMedia({ prisma: broken, storage, log: silentLog })).rejects.toThrow(
      'bağlantı koptu',
    );
    expect(await left(a)).toBe(0);
    expect(await queued()).toEqual([[a.storageKey, 0]]);
    expect(await purge()).toBe(1);
    expect(await queued()).toEqual([]);
  });

  it('K-4: silinemeyen dosyanın satırı attempts + 1 ile kalır, taramada bir kez denenir, öbürleri silinir', async () => {
    await liveMedia();
    const bad = await enqueue();
    const good = await enqueue();
    // 200'lük partiyi aşan kuyruk: hatalı satır sonraki partide yeniden denenmez.
    await prisma.mediaDeletionQueue.createMany({
      data: Array.from({ length: 250 }, () => ({ storageKey: storage.newStorageKey('items') })),
    });
    const last = await enqueue();
    expect(await purge(failing(bad))).toBe(252);
    expect(await queued()).toEqual([[bad.storageKey, 1]]);
    expect(await left(bad)).toBe(3);
    expect(await left(good)).toBe(0);
    expect(await left(last)).toBe(0);
    expect(await purge()).toBe(1);
    expect(await left(bad)).toBe(0);
  });

  it('üst üste binen iki tarama: hata yok, dosyalar ve satırlar gider', async () => {
    const entries = [await enqueue(), await enqueue(), await enqueue()];
    const counts = await Promise.all([purge(), purge()]);
    expect(counts[0]! + counts[1]!).toBe(3);
    for (const e of entries) expect(await left(e)).toBe(0);
    expect(await queued()).toEqual([]);
  });

  it('attempts smallint sınırında taşmaz', async () => {
    const a = await enqueue(32_767);
    expect(await purge(failing(a), true)).toBe(0);
    expect(await queued()).toEqual([[a.storageKey, 32_767]]);
  });

  it('denemesi dolmuş satır: worker açılışında ve sonra saatte bir denenir, engel kalkınca silinir', async () => {
    const full = await enqueue(PURGE_FAST_ATTEMPTS);
    const clock = new FakeClock();
    let current = failing(full);
    const switching = new MediaStorage(storage.root);
    switching.purge = (key, uploadKey) => current.purge(key, uploadKey);
    const job = mediaPurgeJob({ prisma, storage: switching, clock, log: silentLog });
    const run = () => job.handler({} as Parameters<typeof job.handler>[0]);

    await run(); // açılış
    expect(await queued()).toEqual([[full.storageKey, PURGE_FAST_ATTEMPTS + 1]]);
    current = storage; // engel kalktı
    clock.advance(PURGE_SLOW_INTERVAL_MS - 60_000);
    const fresh = await enqueue();
    await run(); // dakikalık tarama yalnız yeni satırı siler
    expect(await left(fresh)).toBe(0);
    expect(await queued()).toEqual([[full.storageKey, PURGE_FAST_ATTEMPTS + 1]]);
    clock.advance(60_000);
    await run();
    expect(await left(full)).toBe(0);
    expect(await queued()).toEqual([]);
  });
});

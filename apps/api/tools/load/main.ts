// Kombin ölçüm yük aracının giriş noktası (K10; deploy.md 17, 18 A6). Ayrıntı ve güvenlik kuralları
// `lib.ts` başında. Üretim imajına girmez (`tsconfig.build.json` yalnız `src`); geliştirme
// bilgisayarında `npm run load:measure -w @kombin/api -- ...` ile çalışır.
import sharp from 'sharp';
import {
  formatReport,
  parseLoadConfig,
  photoSize,
  runLoad,
  USAGE,
  UsageError,
  type LoadDeps,
} from './lib.ts';

/**
 * Telefon fotoğrafına benzeyen JPEG: en uzun kenar 2048, renk geçişi + gürültü (dosya boyutu ve
 * çözümleme maliyeti gerçek fotoğrafa yakın olsun; her dosya farklı).
 */
async function makePhoto(index: number): Promise<Buffer> {
  const { width, height } = photoSize(index);
  const data = Buffer.alloc(width * height * 3);
  let seed = (index + 1) * 2654435761;
  const rand = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
  const base = [(index * 53) % 256, (index * 97) % 256, (index * 151) % 256];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const noise = (rand() - 0.5) * 40;
      data[i] = (base[0]! + (x * 255) / width + noise) & 255;
      data[i + 1] = (base[1]! + (y * 255) / height + noise) & 255;
      data[i + 2] = (base[2]! + noise) & 255;
    }
  }
  return sharp(data, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 85 })
    .toBuffer();
}

/** Saydam zeminde ortada elips (kaplama ~%60, 8.10 %5-%95 aralığı) saydam WebP. */
async function makeCutout(width: number, height: number, index: number): Promise<Buffer> {
  const data = Buffer.alloc(width * height * 4, 0);
  const cx = width / 2;
  const cy = height / 2;
  const rx = width * 0.45;
  const ry = height * 0.45;
  let seed = (index + 7) * 40503;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = (x - cx) / rx;
      const dy = (y - cy) / ry;
      if (dx * dx + dy * dy > 1) continue;
      // Kumaş dokusu gibi gürültü: dosya boyutu düz renkten gerçekçi olsun.
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const noise = (seed % 48) - 24;
      const i = (y * width + x) * 4;
      data[i] = (index * 37 + x + noise) & 255;
      data[i + 1] = (index * 71 + y + noise) & 255;
      data[i + 2] = (120 + noise) & 255;
      data[i + 3] = 255;
    }
  }
  return sharp(data, { raw: { width, height, channels: 4 } })
    .webp({ quality: 80, alphaQuality: 100 })
    .toBuffer();
}

const deps: LoadDeps = {
  fetch: (url, init) =>
    fetch(url, {
      method: init.method,
      headers: init.headers,
      body: init.body as RequestInit['body'],
      // Yönlendirme izlenmez (K10 K-3): jetonlu istek başka bir adrese taşınmasın.
      redirect: 'error',
      signal: AbortSignal.timeout(180_000),
    }),
  makePhoto,
  makeCutout,
  form: (field, filename, type, data) => {
    const form = new FormData();
    form.append(field, new Blob([new Uint8Array(data)], { type }), filename);
    return form;
  },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
  log: (line) => console.log(line),
};

async function main(): Promise<number> {
  let config;
  try {
    config = parseLoadConfig(process.env, process.argv.slice(2));
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(`HATA: ${err.message}`);
      console.error(USAGE);
      return 2;
    }
    throw err;
  }
  sharp.concurrency(1);
  if (config.dryRun) {
    const total = config.batches * config.perBatch;
    const photo = await makePhoto(0);
    const cutout = await makeCutout(810, 1080, 0);
    console.log(
      `Plan: ${config.batches} telefon × ${config.perBatch} fotoğraf (toplam ${total}), telefon başına ` +
        `${config.uploadConcurrency} eşzamanlı yükleme; kesik görüntü ${config.cutouts ? 'var' : 'yok'}`,
    );
    console.log(
      `Örnek fotoğraf ${photoSize(0).width}×${photoSize(0).height} JPEG ${(photo.length / 1024).toFixed(0)} KB, ` +
        `kesik görüntü 810×1080 WebP ${(cutout.length / 1024).toFixed(0)} KB. Hiçbir istek atılmadı.`,
    );
    return 0;
  }
  console.log(
    `Hedef ${new URL(config.baseUrl!).host}: ${config.batches} × ${config.perBatch} yükleme` +
      `${config.cutouts ? ' + kesik görüntüler' : ''}`,
  );
  const report = await runLoad(config, deps);
  for (const line of formatReport(report)) console.log(line);
  return report.fatal === null ? 0 : 1;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    // Yığın ve mesaj yazılmaz (adres/gövde parçası içerebilir); yalnız hata türü.
    console.error(`Beklenmeyen hata: ${(err as Error)?.name ?? 'Error'}`);
    process.exitCode = 1;
  },
);

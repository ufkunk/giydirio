// K5 medya birim testleri (veritabanısız): tür tanıma, saydam başlık okuma, en-boy toleransı, renk
// önerisi, görsel işleme ve SharpGate eşzamanlılığı.
import { readFileSync } from 'node:fs';
import { IMAGE_LIMITS } from '@kombin/contract';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { SharpGate } from '../src/jobs/sharp-gate.ts';
import { suggestColor } from '../src/media/color.ts';
import { aspectMatches, parseCutoutHeader, sniffImageType } from '../src/media/formats.ts';
import {
  configureSharp,
  ContentError,
  processCutout,
  processItemPhoto,
} from '../src/media/image.ts';
import { animatedWebpCutout, apngCutout, cutoutPng, solidJpeg } from './wardrobe-helpers.ts';

const tol = IMAGE_LIMITS.cutoutAspectTolerance;

describe('configureSharp (mimari 3.3; Kugisaki K5 Ö-1)', () => {
  it('tek libvips iş parçacığı ve kapalı önbellek; worker ve API açılışta çağırır', () => {
    configureSharp();
    expect(sharp.concurrency()).toBe(1);
    const cache = sharp.cache();
    expect(cache.memory.max).toBe(0);
    expect(cache.files.max).toBe(0);
    expect(cache.items.max).toBe(0);
    for (const entry of ['../src/worker.ts', '../src/server.ts']) {
      const source = readFileSync(new URL(entry, import.meta.url), 'utf8');
      expect(source, entry).toMatch(/^configureSharp\(\);$/m);
    }
  });
});

describe('sniffImageType', () => {
  it('JPEG, PNG, WebP tanınır; GIF, HEIC benzeri ve metin null', async () => {
    expect(sniffImageType(await solidJpeg(10, 10))).toBe('jpeg');
    expect(sniffImageType(await cutoutPng(10, 10))).toBe('png');
    const webp = await sharp({
      create: { width: 4, height: 4, channels: 3, background: '#fff' },
    })
      .webp()
      .toBuffer();
    expect(sniffImageType(webp)).toBe('webp');
    expect(sniffImageType(Buffer.from('GIF89a......'))).toBeNull();
    expect(sniffImageType(Buffer.from('\0\0\0\x18ftypheic'))).toBeNull();
    expect(sniffImageType(Buffer.from('merhaba dünya'))).toBeNull();
  });
});

describe('parseCutoutHeader', () => {
  it('PNG RGBA alfa var, RGB yok; WebP alfa ve boyut; JPEG null', async () => {
    expect(parseCutoutHeader(await cutoutPng(40, 60))).toMatchObject({
      type: 'png',
      width: 40,
      height: 60,
      hasAlpha: true,
      animated: false,
    });
    expect(parseCutoutHeader(await cutoutPng(40, 60, false))).toMatchObject({ hasAlpha: false });
    const webp = await sharp(await cutoutPng(40, 60))
      .webp({ lossless: true })
      .toBuffer();
    expect(parseCutoutHeader(webp)).toMatchObject({
      type: 'webp',
      width: 40,
      height: 60,
      hasAlpha: true,
    });
    expect(parseCutoutHeader(await solidJpeg(10, 10))).toBeNull();
    expect(parseCutoutHeader(Buffer.from('kısa'))).toBeNull();
  });
});

describe('parseCutoutHeader animasyon (8.10 (p), rev. 1.8.1)', () => {
  it('APNG acTL, WebP VP8X animasyon bayrağı, ANIM ve ANMF parçası animated; durağan görüntü değil', async () => {
    expect(parseCutoutHeader(await apngCutout(40, 60))).toMatchObject({
      type: 'png',
      width: 40,
      height: 60,
      hasAlpha: true,
      animated: true,
    });
    for (const mode of ['flag', 'anim', 'anmf'] as const) {
      expect(parseCutoutHeader(await animatedWebpCutout(40, 60, mode)), mode).toMatchObject({
        type: 'webp',
        width: 40,
        height: 60,
        hasAlpha: true,
        animated: true,
      });
    }
    expect(parseCutoutHeader(await cutoutPng(40, 60))).toMatchObject({ animated: false });
  });

  it("processCutout iki kareli WebP'den tek kare üretir (pages: 1)", async () => {
    const input = await animatedWebpCutout(200, 300, 'flag');
    expect((await sharp(input, { pages: -1 }).metadata()).pages).toBe(2);
    const out = await processCutout(input);
    expect(out).toMatchObject({ width: 104, height: 154 });
    const meta = await sharp(out.large, { pages: -1 }).metadata();
    expect(meta.pages ?? 1).toBe(1);
  });
});

describe('aspectMatches (rev. 1.8.1: %1 veya ±1 px)', () => {
  it('aynı oran, küçültülmüş oran ve 1 px yuvarlama kabul; farklı oran ret', () => {
    expect(aspectMatches({ width: 200, height: 300 }, { width: 200, height: 300 }, tol)).toBe(true);
    expect(aspectMatches({ width: 1080, height: 1440 }, { width: 810, height: 1080 }, tol)).toBe(
      true,
    );
    // Küçük görüntüde %1'den büyük ama 1 px içinde.
    expect(aspectMatches({ width: 1000, height: 1500 }, { width: 33, height: 51 }, tol)).toBe(true);
    expect(aspectMatches({ width: 200, height: 300 }, { width: 300, height: 300 }, tol)).toBe(
      false,
    );
    expect(aspectMatches({ width: 200, height: 300 }, { width: 200, height: 310 }, tol)).toBe(
      false,
    );
  });
});

describe('suggestColor', () => {
  const solid = (r: number, g: number, b: number) => {
    const data = Buffer.alloc(64 * 64 * 3);
    for (let i = 0; i < data.length; i += 3) {
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
    }
    return data;
  };
  it('düz renkler en yakın palet rengine; uzak tonda öneri yok; belirleyici', () => {
    expect(suggestColor(solid(200, 20, 30), 3)).toBe('RED');
    expect(suggestColor(solid(10, 10, 10), 3)).toBe('BLACK');
    expect(suggestColor(solid(250, 250, 250), 3)).toBe('WHITE');
    expect(suggestColor(solid(50, 100, 205), 3)).toBe('BLUE');
    // Paletten uzak ton (eşik 32): öneri yok, kullanıcı seçer.
    expect(suggestColor(solid(0, 255, 255), 3)).toBeNull();
    // Belirleyici: aynı girdi aynı sonuç.
    const mixed = Buffer.concat([
      solid(200, 20, 30).subarray(0, 6144),
      solid(20, 160, 40).subarray(6144),
    ]);
    expect(suggestColor(mixed, 3)).toBe(suggestColor(mixed, 3));
  });

  it('en büyük küme %35 altındaysa öneri yok (dört eşit renk); %35 üstünde öneri var', () => {
    const pixels = 64 * 64;
    const parts = (colors: [number, number, number][], shares: number[]) =>
      Buffer.concat(
        colors.map(([r, g, b], i) =>
          solid(r, g, b).subarray(0, Math.round(pixels * shares[i]!) * 3),
        ),
      );
    const four: [number, number, number][] = [
      [200, 20, 30],
      [45, 135, 65],
      [45, 95, 200],
      [240, 205, 45],
    ];
    // 64 × 64 içinde her renk 1024 piksel (%25).
    expect(suggestColor(parts(four, [0.25, 0.25, 0.25, 0.25]), 3)).toBeNull();
    // Kırmızı %40.
    expect(suggestColor(parts(four, [0.4, 0.2, 0.2, 0.2]), 3)).toBe('RED');
  });
});

describe('processItemPhoto / processCutout', () => {
  it('fotoğraf: büyütme yok, iki WebP, metadata yok; bozuk girdi ContentError', async () => {
    const out = await processItemPhoto(await solidJpeg(200, 300));
    expect(out).toMatchObject({ width: 200, height: 300, suggestedColor: 'RED' });
    expect(out.large.subarray(8, 12).toString('latin1')).toBe('WEBP');
    const meta = await sharp(out.large).metadata();
    expect(meta.exif).toBeUndefined();
    await expect(processItemPhoto(Buffer.from('bozuk'))).rejects.toBeInstanceOf(ContentError);
  });

  it('kesik görüntü: kırpma (2 px pay), saydam WebP; alfasız ve kaplama dışı ContentError', async () => {
    const out = await processCutout(await cutoutPng(200, 300));
    expect(out).toMatchObject({ width: 104, height: 154 });
    expect(out.coverage).toBeCloseTo(0.25, 2);
    expect((await sharp(out.large).metadata()).hasAlpha).toBe(true);
    await expect(processCutout(await cutoutPng(200, 300, false))).rejects.toBeInstanceOf(
      ContentError,
    );
    const empty = await sharp({
      create: { width: 50, height: 50, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    await expect(processCutout(empty)).rejects.toBeInstanceOf(ContentError);
  });
});

describe('SharpGate', () => {
  it('paylaşımlı en çok 2; özel kilit tek başına ve bekleyen özel varken yeni paylaşımlı verilmez', async () => {
    const gate = new SharpGate(2);
    const a = await gate.acquire(false);
    const b = await gate.acquire(false);
    expect(gate.activeCount).toBe(2);
    const order: string[] = [];
    const exclusive = gate.acquire(true).then((r) => {
      order.push('x');
      return r;
    });
    const shared = gate.acquire(false).then((r) => {
      order.push('s');
      return r;
    });
    a();
    await Promise.resolve();
    expect(order).toEqual([]);
    b();
    const x = await exclusive;
    expect(gate.isExclusive).toBe(true);
    expect(gate.activeCount).toBe(1);
    expect(order).toEqual(['x']);
    x();
    (await shared)();
    expect(order).toEqual(['x', 's']);
    expect(gate.maxObservedActive).toBe(2);
    expect(gate.activeCount).toBe(0);
  });
});

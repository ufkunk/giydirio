// Deneme hesabı örnek verisi (karar 49, KOMBIN-NFR-05; veritabanısız): içerik kuralları ve kodda
// çizilen görsellerin worker'ın işleme denetimlerinden (kesik görüntü kaplama oranı dahil) geçmesi.
import { captionSchema, displayNameSchema, ITEM_CATEGORIES, META_LIMITS } from '@kombin/contract';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  prepareSampleMedia,
  SAMPLE_FRIENDS,
  SAMPLE_ITEMS,
  SAMPLE_USERNAME_PREFIX,
} from '../src/cli/review-sample.ts';

describe('deneme hesabı örnek verisi (karar 49)', () => {
  it('8 parça, her kategoriden en az biri; her mevsimde üst + alt + ayakkabı var', () => {
    expect(SAMPLE_ITEMS).toHaveLength(8);
    expect(new Set(SAMPLE_ITEMS.map((i) => i.category))).toEqual(new Set(ITEM_CATEGORIES));
    for (const season of ['SUMMER', 'SPRING_AUTUMN', 'WINTER'] as const) {
      for (const category of ['TOP', 'BOTTOM', 'SHOES'] as const) {
        expect(
          SAMPLE_ITEMS.some((i) => i.category === category && i.seasons.includes(season)),
          `${category} ${season}`,
        ).toBe(true);
      }
    }
    for (const item of SAMPLE_ITEMS) {
      expect(item.colors.length).toBeGreaterThanOrEqual(1);
      expect(item.colors.length).toBeLessThanOrEqual(2);
    }
  });

  it('1-2 örnek arkadaş; adları geçerli ve "Örnek" ile başlar, açıklamalar geçerli', () => {
    expect(SAMPLE_FRIENDS.length).toBeGreaterThanOrEqual(1);
    expect(SAMPLE_FRIENDS.length).toBeLessThanOrEqual(2);
    for (const friend of SAMPLE_FRIENDS) {
      expect(displayNameSchema.safeParse(friend.displayName).success).toBe(true);
      expect(friend.displayName.startsWith('Örnek Arkadaş')).toBe(true);
      expect(captionSchema.safeParse(friend.caption).success).toBe(true);
    }
    expect(SAMPLE_USERNAME_PREFIX).toBe('ornek_');
  });

  it('görseller işleme denetimlerinden geçer: WebP, 1080/320 sınırı, kesik görüntü saydam', async () => {
    const { items, shares } = await prepareSampleMedia();
    expect(items).toHaveLength(8);
    expect(shares).toHaveLength(SAMPLE_FRIENDS.length);
    for (const item of items) {
      for (const v of [item.photo, item.cutout]) {
        expect(Math.max(v.width, v.height)).toBeLessThanOrEqual(META_LIMITS.cutoutMaxSide);
        const large = await sharp(v.large).metadata();
        const small = await sharp(v.small).metadata();
        expect(large.format).toBe('webp');
        expect(Math.max(small.width!, small.height!)).toBeLessThanOrEqual(320);
      }
      expect((await sharp(item.cutout.large).metadata()).hasAlpha).toBe(true);
    }
    for (const share of shares) {
      // 1080 × 1350 çizilir, paylaşım işlemesi gibi en uzun kenar 1080'e iner.
      expect(share.photo.width).toBe(864);
      expect(share.photo.height).toBe(1080);
    }
  }, 30_000);
});

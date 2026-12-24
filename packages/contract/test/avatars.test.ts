import { describe, expect, it } from 'vitest';
import {
  AVATAR_GROUPS,
  AVATAR_IDS,
  AVATARS_PER_GROUP,
  avatarIdFor,
  avatarIdSchema,
  avatarIdsOfGroup,
  avatarInfo,
  avatarName,
  isAvatarId,
} from '../src/index.ts';

describe('avatar kimlikleri (KOMBIN-AVATAR-01 "Kimlik ve sıra")', () => {
  it('kimlikler 1..20, iki grupta onar tane', () => {
    expect(AVATAR_IDS).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(AVATAR_GROUPS).toEqual(['MALE', 'FEMALE']);
    expect(AVATARS_PER_GROUP).toBe(10);
  });

  it('Erkek 1-10 → kimlik 1-10, Kadın 1-10 → kimlik 11-20', () => {
    expect(avatarIdsOfGroup('MALE')).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(avatarIdsOfGroup('FEMALE')).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    expect(avatarIdFor('MALE', 1)).toBe(1);
    expect(avatarIdFor('MALE', 10)).toBe(10);
    expect(avatarIdFor('FEMALE', 1)).toBe(11);
    expect(avatarIdFor('FEMALE', 4)).toBe(14);
    expect(avatarIdFor('FEMALE', 10)).toBe(20);
  });

  it('kimlikten grup ve sıra; gidiş-dönüş bütün kimliklerde tutarlı', () => {
    expect(avatarInfo(1)).toEqual({ id: 1, group: 'MALE', order: 1 });
    expect(avatarInfo(10)).toEqual({ id: 10, group: 'MALE', order: 10 });
    expect(avatarInfo(11)).toEqual({ id: 11, group: 'FEMALE', order: 1 });
    expect(avatarInfo(20)).toEqual({ id: 20, group: 'FEMALE', order: 10 });
    for (const id of AVATAR_IDS) {
      const { group, order } = avatarInfo(id);
      expect(avatarIdFor(group, order)).toBe(id);
    }
  });

  it('görünen adlar ("Erkek avatar 7", "Kadın avatar 4")', () => {
    expect(avatarName(7)).toBe('Erkek avatar 7');
    expect(avatarName(14)).toBe('Kadın avatar 4');
    expect(avatarName(11)).toBe('Kadın avatar 1');
    expect(new Set(AVATAR_IDS.map(avatarName)).size).toBe(20);
  });

  it('geçersiz kimlik ve sıra hata atar', () => {
    for (const bad of [0, 21, -1, 1.5, Number.NaN]) {
      expect(isAvatarId(bad)).toBe(false);
      expect(() => avatarInfo(bad)).toThrow(RangeError);
    }
    for (const bad of [0, 11, 1.5]) {
      expect(() => avatarIdFor('MALE', bad)).toThrow(RangeError);
    }
  });

  it('hata mesajı girilen değeri içermez (hata kaydına avatar kimliği düşmez)', () => {
    expect(() => avatarInfo(21)).toThrow(/^Geçersiz avatar kimliği\.$/);
    expect(() => avatarIdFor('FEMALE', 17)).toThrow(/^Geçersiz avatar sırası\.$/);
  });

  it('avatarIdSchema yalnız 1..20 tam sayıyı kabul eder (6.5 test (d))', () => {
    expect(avatarIdSchema.safeParse(1).success).toBe(true);
    expect(avatarIdSchema.safeParse(20).success).toBe(true);
    for (const bad of [0, 21, 1.5, '14', null, undefined, true]) {
      expect(avatarIdSchema.safeParse(bad).success).toBe(false);
    }
  });
});

import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { runBannedWords } from '../src/cli/banned-words.ts';
import { KNOWN_QUEUES, parseQueuesArgs } from '../src/cli/queues.ts';
import { COMMANDS, runCli, type CliDeps } from '../src/cli/run.ts';
import { decodeUtf8Strict, readStdinText, StdinError, UTF8_BOM } from '../src/cli/stdin.ts';
import { ConfigError } from '../src/config.ts';
import { JOBS } from '../src/jobs/queues.ts';

function deps(): CliDeps & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: { out: (l) => out.push(l), err: (l) => err.push(l) },
    loadConfig: () => {
      throw new ConfigError(['DATABASE_URL: DATABASE_URL zorunlu']);
    },
    createPrisma: () => {
      throw new Error('çağrılmamalı');
    },
  };
}

describe('cli iskeleti (sözleşme 19.1)', () => {
  it('help bütün komutları listeler, 0 döner; argümansız 2', async () => {
    const d = deps();
    expect(await runCli(['help'], d)).toBe(0);
    for (const command of Object.values(COMMANDS)) {
      expect(d.out.join('\n')).toContain(command.usage);
    }
    expect(await runCli([], deps())).toBe(2);
  });

  it('bilinmeyen komut 2; bütün komutlar yazılmış', async () => {
    const d = deps();
    expect(await runCli(['sil-her-seyi'], d)).toBe(2);
    expect(d.err[0]).toBe('Bilinmeyen komut: sil-her-seyi');
    for (const [name, command] of Object.entries(COMMANDS)) {
      if (name !== 'help') expect(command.run, name).toBeTypeOf('function');
    }
  });

  it('rol komutları: kullanım hatası 2 (veritabanına bağlanmadan)', async () => {
    for (const args of [
      ['grant-moderator'],
      ['revoke-moderator', 'a b'],
      ['set-owner', 'x', 'y'],
    ]) {
      const d = deps();
      expect(await runCli(args, d), args.join(' ')).toBe(2);
      expect(d.err[0]).toMatch(/^HATA: /);
    }
  });

  it('create-review-account: yapılandırma hatası yukarı iletilir; bilinmeyen argüman 2', async () => {
    await expect(runCli(['create-review-account'], deps())).rejects.toBeInstanceOf(ConfigError);
    const d = deps();
    d.loadConfig = () => ({ domain: 'kombin.test' }) as never;
    expect(await runCli(['create-review-account', '--kopya'], d)).toBe(2);
    expect(d.err[0]).toBe('HATA: Bilinmeyen argüman: --kopya');
    const bad = deps();
    bad.loadConfig = () => ({ domain: 'kombin.test' }) as never;
    expect(await runCli(['create-review-account', '--username', 'a b'], bad)).toBe(2);
    expect(bad.err[0]).toBe('HATA: Geçersiz kullanıcı adı');
    // Örnek arkadaşların öneki deneme hesabına verilmez (karar 49, ayırt edilebilirlik).
    const prefixed = deps();
    prefixed.loadConfig = () => ({ domain: 'kombin.test' }) as never;
    expect(await runCli(['create-review-account', '--username', 'Ornek_x'], prefixed)).toBe(2);
    expect(prefixed.err[0]).toBe('HATA: Geçersiz kullanıcı adı');
    // Örnek arkadaşların e-posta alanı da verilmez (büyük harfle yazılsa bile).
    for (const email of ['inceleme@ornek.invalid', 'Inceleme@ORNEK.Invalid']) {
      const sampleDomain = deps();
      sampleDomain.loadConfig = () => ({ domain: 'kombin.test' }) as never;
      expect(await runCli(['create-review-account', '--email', email], sampleDomain)).toBe(2);
      expect(sampleDomain.err[0]).toBe('HATA: Geçersiz e-posta adresi');
    }
  });

  it('queues: kullanım hatası ve bilinmeyen kuyruk 2 (veritabanına bağlanmadan; K10)', async () => {
    for (const args of [
      ['queues'],
      ['queues', 'delete'],
      ['queues', 'sil', 'item.process'],
      ['queues', 'delete', 'item.process', 'fazla'],
      ['queues', 'list', 'fazla'],
    ]) {
      const d = deps();
      expect(await runCli(args, d), args.join(' ')).toBe(2);
      expect(d.err[0]).toBe('HATA: Kullanım: queues list | queues delete <kuyruk adı>');
    }
    for (const name of ['pgboss.job', 'item.proces', 'ITEM.PROCESS', '__pgboss__send-it']) {
      const d = deps();
      expect(await runCli(['queues', 'delete', name], d), name).toBe(2);
      expect(d.err[0]).toMatch(/^HATA: Bilinmeyen kuyruk: /);
    }
    // Denetim karakteri terminale ham yazılmaz.
    const d = deps();
    expect(await runCli(['queues', 'delete', 'x\u001b[2J'], d)).toBe(2);
    expect(d.err[0]).toContain('Bilinmeyen kuyruk: x?[2J');
  });

  it('check yapılandırma hatasını yukarı iletir (giriş noktası mesajı yazıp 1 ile çıkar)', async () => {
    await expect(runCli(['check'], deps())).rejects.toBeInstanceOf(ConfigError);
  });

  it('sözleşme 19.1 komutlarının hepsi listede', () => {
    expect(Object.keys(COMMANDS)).toEqual(
      expect.arrayContaining([
        'grant-moderator',
        'revoke-moderator',
        'set-owner',
        'banned-words',
        'codes',
        'create-review-account',
        'queues',
      ]),
    );
  });
});

describe('queues: kuyruk listesi (K10)', () => {
  it('silinebilen adlar koddaki iş adlarıdır', () => {
    expect([...KNOWN_QUEUES].sort()).toEqual(Object.values(JOBS).sort());
    expect(parseQueuesArgs(['delete', JOBS.itemCutout])).toEqual({
      action: 'delete',
      name: 'item.cutout',
    });
    expect(parseQueuesArgs(['list'])).toEqual({ action: 'list' });
  });
});

describe('banned-words import - (standart girdi, K10)', () => {
  /** `importBannedWords`'ün kullandığı yüzey: transaction içinde satır başına bir INSERT. */
  function fakePrisma() {
    const inserted: unknown[][] = [];
    const tx = {
      $executeRaw: (_sql: TemplateStringsArray, ...values: unknown[]) => {
        inserted.push(values);
        return Promise.resolve(1);
      },
    };
    return {
      inserted,
      prisma: { $transaction: (fn: (t: typeof tx) => Promise<void>) => fn(tx) } as never,
    };
  }

  it('"-" standart girdiyi okur, dosya okumaz; BOM atılır', async () => {
    const { prisma, inserted } = fakePrisma();
    let fileRead = false;
    const out = await runBannedWords(prisma, ['import', '-'], {
      readStdin: () => Promise.resolve(`${UTF8_BOM}KÖTÜ söz\nçirkin --substring\n!!!\n`),
      readFile: () => {
        fileRead = true;
        return Promise.reject(new Error('çağrılmamalı'));
      },
    });
    expect(fileRead).toBe(false);
    expect(out).toEqual(['Kaydedildi: 2 terim', 'Atlanan geçersiz satırlar: 3']);
    expect(inserted).toEqual([
      ['kotu soz', 'WHOLE_WORD'],
      ['cirkin', 'SUBSTRING'],
    ]);
  });

  it('dosya yolu davranışı korunur; okuma hatası 1', async () => {
    const { prisma, inserted } = fakePrisma();
    const files: string[] = [];
    const out = await runBannedWords(prisma, ['import', '/tmp/liste.txt'], {
      readFile: (f) => {
        files.push(f);
        return Promise.resolve('tek\n');
      },
      readStdin: () => Promise.reject(new Error('çağrılmamalı')),
    });
    expect(files).toEqual(['/tmp/liste.txt']);
    expect(out).toEqual(['Kaydedildi: 1 terim']);
    expect(inserted).toHaveLength(1);
    await expect(
      runBannedWords(prisma, ['import', 'yok.txt'], {
        readFile: () => Promise.reject(new Error('ENOENT')),
      }),
    ).rejects.toMatchObject({ name: 'BannedWordsError', exitCode: 1 });
  });

  it('terminal (yönlendirme yok) ve 1 MB aşımı 1; hiçbir şey yazılmaz', async () => {
    const tty = Object.assign(Readable.from([]), { isTTY: true });
    await expect(readStdinText(tty)).rejects.toThrow(/yönlendirilmemiş/);
    const big = Readable.from([Buffer.alloc(600_000, 97), Buffer.alloc(600_000, 97)]);
    await expect(readStdinText(big)).rejects.toThrow(/baytı aşıyor/);
    expect(await readStdinText(Readable.from([Buffer.from('a\n'), Buffer.from('ç')]))).toBe('a\nç');

    const { prisma, inserted } = fakePrisma();
    await expect(
      runBannedWords(prisma, ['import', '-'], {
        readStdin: () => readStdinText(Object.assign(Readable.from([]), { isTTY: true })),
      }),
    ).rejects.toMatchObject({ exitCode: 1, message: expect.stringMatching(/yönlendirilmemiş/) });
    expect(inserted).toHaveLength(0);
  });

  it('Ö-3: bozuk UTF-8 (standart girdi ve dosya) 1; BOM atılır; hiçbir şey yazılmaz', async () => {
    const broken = Buffer.from([0x6b, 0xc3, 0x28, 0x0a]); // "k" + geçersiz 2 baytlık dizi
    await expect(readStdinText(Readable.from([broken]))).rejects.toThrow(/geçerli UTF-8 değil/);
    expect(() => decodeUtf8Strict(broken)).toThrow(StdinError);
    expect(UTF8_BOM.charCodeAt(0)).toBe(0xfeff);
    expect(decodeUtf8Strict(Buffer.from([0xef, 0xbb, 0xbf, 0x61]))).toBe('a'); // BOM + "a"
    // Parça sınırında bölünen çok baytlı karakter bozuk sayılmaz.
    const c = Buffer.from('ç', 'utf8');
    expect(
      await readStdinText(Readable.from([c.subarray(0, 1), c.subarray(1), Buffer.from('\n')])),
    ).toBe('ç\n');

    const { prisma, inserted } = fakePrisma();
    for (const source of ['-', 'liste.txt']) {
      await expect(
        runBannedWords(prisma, ['import', source], {
          readStdin: () => readStdinText(Readable.from([broken])),
          readFile: () => Promise.resolve(decodeUtf8Strict(broken)),
        }),
      ).rejects.toMatchObject({ exitCode: 1, message: expect.stringMatching(/UTF-8/) });
    }
    expect(inserted).toHaveLength(0);
  });

  it('Ö-6: boş girdi veya yalnız yorum/geçersiz satır 1; hiçbir şey yazılmaz', async () => {
    const { prisma, inserted } = fakePrisma();
    for (const [content, message] of [
      ['', /Girdi boş/],
      ['\n\n# yalnız yorum\n', /Girdi boş/],
      ['!!!\n???\n', /Geçerli terim yok \(geçersiz satırlar: 1, 2\)/],
    ] as const) {
      await expect(
        runBannedWords(prisma, ['import', '-'], { readStdin: () => Promise.resolve(content) }),
      ).rejects.toMatchObject({ exitCode: 1, message: expect.stringMatching(message) });
    }
    expect(await readStdinText(Readable.from([]))).toBe('');
    expect(inserted).toHaveLength(0);
  });
});

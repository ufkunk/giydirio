// Sunucu komutları (sözleşme 19.1; mimari 7.2): `docker compose run --rm --no-deps -T kombin-api
// node --conditions=kombin-dist dist/cli.js <komut>`. `exec` kullanılmaz: api'nin bellek sınırını
// paylaşır ve onu öldürebilir (deploy.md 12). K3'te iskelet + `check`; K8'de rol, yasaklı kelime,
// kod ve deneme hesabı komutları; K10'da `queues` ve `banned-words import -`.
import { CITY_LIST_COMPLETE } from '@kombin/contract';
import type { Config } from '../config.ts';
import type { PrismaClient, Tx } from '../db.ts';
import { systemClock, type Clock } from '../lib/clock.ts';
import { createPasswordHasher, type PasswordHasher } from '../lib/password.ts';
import { MediaStorage } from '../media/storage.ts';
import { ICU_COLLATION } from '../routes/health.ts';
import { loadLegalLibrary } from '../web/legal-loader.ts';
import { BannedWordsError, runBannedWords } from './banned-words.ts';
import { CodesCommandError, runCodes } from './codes.ts';
import {
  parseQueuesArgs,
  QueuesCommandError,
  runQueues,
  type QueueAdmin,
  type QueuesArgs,
} from './queues.ts';
import { createBoss } from '../jobs/queues.ts';
import { createReviewAccount, parseReviewArgs, ReviewAccountError } from './review-account.ts';
import {
  grantModerator,
  MAX_MODERATORS,
  parseUsernameArg,
  revokeModerator,
  RoleCommandError,
  setOwner,
  type RoleResult,
} from './roles.ts';

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
}

export interface CliDeps {
  io: CliIo;
  /** Yapılandırmayı yükler (hatada `ConfigError` atar). Yalnız ihtiyaç duyan komut çağırır. */
  loadConfig(): Config;
  createPrisma(config: Config): PrismaClient;
  /** Yasal metin kitaplığı; verilmezse `src/web/legal/` (testler sabit örnek klasör verir). */
  loadLegal?: typeof loadLegalLibrary;
  /** Şifre özeti; verilmezse üretim argon2id (testler hızlı parametre verir). */
  passwords?: PasswordHasher;
  /** Saat; verilmezse sistem saati (testler sabit saat verir). */
  clock?: Clock;
  /** Test kancası: `create-review-account` transaction'ı commit'ten hemen önce (geri alma denemesi). */
  reviewBeforeCommit?: (tx: Tx) => Promise<void>;
  /** `banned-words import -` için standart girdi; verilmezse `process.stdin` (K10). */
  readStdin?: () => Promise<string>;
  /** `queues delete` için pg-boss; verilmezse `createBoss(databaseUrl, 'cli')` (K10). */
  createBoss?: (config: Config) => QueueAdmin;
  /** `queues delete` testleri: bağlı api/worker süreçleri; verilmezse `pg_stat_activity`. */
  findBlockingConnections?: () => Promise<Map<string, number>>;
  /** `queues delete` testleri: canlı pg-boss örnekleri; verilmezse `pgboss.instance`. */
  findLiveInstances?: () => Promise<Map<string, number>>;
}

interface Command {
  usage: string;
  summary: string;
  run?(args: string[], deps: CliDeps): Promise<number>;
}

async function check(_args: string[], deps: CliDeps): Promise<number> {
  const config = deps.loadConfig();
  deps.io.out('Yapılandırma: tamam');
  const prisma = deps.createPrisma(config);
  try {
    const rows = await prisma.$queryRaw<{ icu: boolean; migrations: number }[]>`
      SELECT EXISTS (SELECT 1 FROM pg_collation WHERE collname = ${ICU_COLLATION}) AS icu,
             (SELECT count(*)::int FROM _prisma_migrations
               WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) AS migrations`;
    const row = rows[0];
    deps.io.out(`Veritabanı: bağlantı tamam, uygulanmış migration sayısı ${row?.migrations ?? 0}`);
    if (row?.icu !== true) {
      deps.io.err(`HATA: "${ICU_COLLATION}" harmanlaması yok (mimari 3.2)`);
      return 1;
    }
    deps.io.out(`ICU harmanlaması (${ICU_COLLATION}): var`);
  } catch {
    deps.io.err('HATA: veritabanına bağlanılamadı veya şema kurulmamış (db:migrate:deploy)');
    return 1;
  } finally {
    await prisma.$disconnect();
  }
  if (config.supportEmail === null) {
    deps.io.err('UYARI: KOMBIN_SUPPORT_EMAIL boş; sağlık ucu 503 döner (mimari 4.6)');
    return 1;
  }
  // Şehir listesi (KOMBIN-HAVA-02): GeoNames dökümünden üretilmediyse uyarı (çıkış kodu değişmez).
  if (!CITY_LIST_COMPLETE) {
    deps.io.err(
      'UYARI: şehir listesi tam değil (packages/contract scripts/build-cities.mjs ile GeoNames dökümünden üretilmeli)',
    );
  }
  // Yasal metinler: taslak veya doldurulmamış yer tutucu uyarıdır (çıkış kodunu değiştirmez).
  const legal = (deps.loadLegal ?? loadLegalLibrary)({
    supportEmail: config.supportEmail,
    domain: config.domain,
  });
  for (const page of legal.all()) {
    if (page.draft) deps.io.err(`UYARI: yasal metin taslak: ${page.title}`);
    if (page.unresolved.length > 0) {
      deps.io.err(
        `UYARI: yasal metinde doldurulmamış yer tutucu: ${page.title} (${page.unresolved.join(', ')})`,
      );
    }
  }
  return 0;
}

async function reviewAccount(args: string[], deps: CliDeps): Promise<number> {
  const config = deps.loadConfig();
  let input: { username: string; email: string };
  try {
    input = parseReviewArgs(args, config.domain);
  } catch (err) {
    if (err instanceof ReviewAccountError) {
      deps.io.err(`HATA: ${err.message}`);
      return 2;
    }
    throw err;
  }
  const prisma = deps.createPrisma(config);
  try {
    const account = await createReviewAccount(
      {
        prisma,
        passwords: deps.passwords ?? createPasswordHasher(),
        clock: deps.clock ?? systemClock,
        storage: new MediaStorage(config.mediaDir),
        ...(deps.reviewBeforeCommit ? { beforeCommit: deps.reviewBeforeCommit } : {}),
      },
      input,
    );
    deps.io.out(
      'Deneme hesabı oluşturuldu (şifre yalnız bu çıktıda; mağaza formuna gir, saklama):',
    );
    deps.io.out(`  Kullanıcı adı: ${account.username}`);
    deps.io.out(`  E-posta: ${account.email}`);
    deps.io.out(`  Şifre: ${account.password}`);
    deps.io.out(
      `  Örnek veri: ${account.sample.items} gardırop parçası, ${account.sample.friends.length} örnek ` +
        `arkadaş (gerçek kişi değil, giriş yapılamaz: ${account.sample.friends.join(', ')}), ` +
        `${account.sample.shares} paylaşım`,
    );
    return 0;
  } catch (err) {
    if (err instanceof ReviewAccountError) {
      deps.io.err(`HATA: ${err.message}`);
      return 1;
    }
    throw err;
  } finally {
    await prisma.$disconnect();
  }
}

/** Rol komutları: kullanım hatası 2, kural hatası (yok, sınır dolu, askıda) 1. */
function roleCommand(
  fn: (deps: { prisma: PrismaClient; clock: Clock }, username: string) => Promise<RoleResult>,
) {
  return async (args: string[], deps: CliDeps): Promise<number> => {
    let username: string;
    try {
      username = parseUsernameArg(args);
    } catch (err) {
      if (err instanceof RoleCommandError) {
        deps.io.err(`HATA: ${err.message}`);
        return 2;
      }
      throw err;
    }
    const prisma = deps.createPrisma(deps.loadConfig());
    try {
      const result = await fn({ prisma, clock: deps.clock ?? systemClock }, username);
      deps.io.out(result.message);
      return 0;
    } catch (err) {
      if (err instanceof RoleCommandError) {
        deps.io.err(`HATA: ${err.message}`);
        return 1;
      }
      throw err;
    } finally {
      await prisma.$disconnect();
    }
  };
}

async function bannedWords(args: string[], deps: CliDeps): Promise<number> {
  const prisma = deps.createPrisma(deps.loadConfig());
  try {
    const input = deps.readStdin ? { readStdin: deps.readStdin } : {};
    for (const line of await runBannedWords(prisma, args, input)) deps.io.out(line);
    return 0;
  } catch (err) {
    if (err instanceof BannedWordsError) {
      deps.io.err(`HATA: ${err.message}`);
      return err.exitCode;
    }
    throw err;
  } finally {
    await prisma.$disconnect();
  }
}

/** Kuyruk komutları (K10): kullanım hatası 2 (bağlanmadan), koşul tutmadı/hata 1. */
async function queues(args: string[], deps: CliDeps): Promise<number> {
  let parsed: QueuesArgs;
  try {
    parsed = parseQueuesArgs(args);
  } catch (err) {
    if (err instanceof QueuesCommandError) {
      deps.io.err(`HATA: ${err.message}`);
      return err.exitCode;
    }
    throw err;
  }
  const config = deps.loadConfig();
  const prisma = deps.createPrisma(config);
  try {
    const lines = await runQueues(
      {
        prisma,
        createBoss: () =>
          deps.createBoss ? deps.createBoss(config) : createBoss(config.databaseUrl, 'cli'),
        ...(deps.findBlockingConnections
          ? { findBlockingConnections: deps.findBlockingConnections }
          : {}),
        ...(deps.findLiveInstances ? { findLiveInstances: deps.findLiveInstances } : {}),
      },
      parsed,
    );
    for (const line of lines) deps.io.out(line);
    return 0;
  } catch (err) {
    if (err instanceof QueuesCommandError) {
      deps.io.err(`HATA: ${err.message}`);
      return err.exitCode;
    }
    throw err;
  } finally {
    await prisma.$disconnect();
  }
}

async function codes(args: string[], deps: CliDeps): Promise<number> {
  const config = deps.loadConfig();
  const prisma = deps.createPrisma(config);
  try {
    for (const line of await runCodes({ prisma, clock: deps.clock ?? systemClock, config }, args)) {
      deps.io.out(line);
    }
    return 0;
  } catch (err) {
    if (err instanceof CodesCommandError) {
      deps.io.err(`HATA: ${err.message}`);
      return err.exitCode;
    }
    throw err;
  } finally {
    await prisma.$disconnect();
  }
}

export const COMMANDS: Readonly<Record<string, Command>> = {
  help: { usage: 'help', summary: 'Komut listesi' },
  check: {
    usage: 'check',
    summary: 'Yapılandırma, veritabanı bağlantısı, migration ve ICU harmanlaması denetimi',
    run: check,
  },
  'grant-moderator': {
    usage: 'grant-moderator <kullanıcı adı>',
    summary: `Rol MODERATOR (sahip hariç en çok ${MAX_MODERATORS}); oturumlar en çok 14 güne çekilir`,
    run: roleCommand(grantModerator),
  },
  'revoke-moderator': {
    usage: 'revoke-moderator <kullanıcı adı>',
    summary: 'Rol USER',
    run: roleCommand(revokeModerator),
  },
  'set-owner': {
    usage: 'set-owner <kullanıcı adı>',
    summary: 'Tek sahip; eski sahip USER olur; oturumlar en çok 14 güne çekilir',
    run: roleCommand(setOwner),
  },
  'banned-words': {
    usage: 'banned-words import <dosya|-> | add <terim> [--substring] | remove <terim> | list',
    summary:
      'Yasaklı kelime listesi (dosyada satır başına bir terim, "<terim> --substring"; ' +
      '"-" standart girdiden okur)',
    run: bannedWords,
  },
  queues: {
    usage: 'queues list | queues delete <kuyruk adı>',
    summary:
      'pg-boss kuyrukları; delete yalnız koddaki kuyruğu, api/worker durmuşken ve kuyrukta ' +
      'bekleyen/süren iş yokken siler (deploy.md 14.2)',
    run: queues,
  },
  codes: {
    usage: 'codes list-capped | reset-limits <e-posta> | block-email <e-posta> --days <n>',
    summary: 'Kod sınırları (mimari 4.2, 4.3); --days 1-30',
    run: codes,
  },
  'create-review-account': {
    usage: 'create-review-account [--username <ad>] [--email <e-posta>]',
    summary:
      'Mağaza incelemesi için deneme hesabı (mimari 8.3): 8 örnek parça, 2 örnek arkadaş ve ' +
      'paylaşımları (karar 49); şifre bir kez yazılır',
    run: reviewAccount,
  },
};

function printHelp(io: CliIo): void {
  io.out('Kullanım: node --conditions=kombin-dist dist/cli.js <komut> [argümanlar]');
  io.out('');
  for (const command of Object.values(COMMANDS)) {
    io.out(`  ${command.usage}`);
    io.out(`      ${command.summary}`);
  }
}

/** Komutu çalıştırır ve çıkış kodunu döner (0 başarı, 1 hata, 2 kullanım hatası). */
export async function runCli(argv: readonly string[], deps: CliDeps): Promise<number> {
  const [name, ...args] = argv;
  if (name === undefined || name === 'help' || name === '--help' || name === '-h') {
    printHelp(deps.io);
    return name === undefined ? 2 : 0;
  }
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command) {
    deps.io.err(`Bilinmeyen komut: ${name}`);
    printHelp(deps.io);
    return 2;
  }
  if (!command.run) {
    printHelp(deps.io);
    return 0;
  }
  return command.run(args, deps);
}

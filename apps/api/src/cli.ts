// Sunucu komutlarının giriş noktası (sözleşme 19.1). Komutlar `cli/run.ts`'tedir.
import { runCli } from './cli/run.ts';
import { ConfigError, loadConfig } from './config.ts';
import { createPrisma } from './db.ts';

try {
  const code = await runCli(process.argv.slice(2), {
    io: { out: (line) => console.log(line), err: (line) => console.error(line) },
    loadConfig: () => loadConfig(),
    createPrisma: (config) => createPrisma(config.databaseUrl, 'cli'),
  });
  process.exitCode = code;
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(err.message);
  } else {
    console.error(`Beklenmeyen hata: ${(err as Error).name}`);
  }
  process.exitCode = 1;
}

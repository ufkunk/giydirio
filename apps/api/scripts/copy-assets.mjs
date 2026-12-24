// Derleme sonrası: TypeScript dışındaki çalışma dosyalarını `dist/`e kopyalar (yasal metinler ve web
// stil dosyası; sözleşme 18, 18.1). `build` betiğinin son adımıdır.
import { cpSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const assets = ['web/legal', 'web/static'];

for (const asset of assets) {
  const from = join(root, 'src', asset);
  const to = join(root, 'dist', asset);
  mkdirSync(to, { recursive: true });
  cpSync(from, to, { recursive: true });
}
console.log(`Kopyalandı: ${assets.join(', ')}`);

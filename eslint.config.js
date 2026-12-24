// Kombin ortak ESLint yapılandırması (flat config). Her workspace `eslint .` çalıştırır;
// ESLint bu dosyayı üst klasörlerde arayarak bulur. Kökteki yapılandırma dosyaları (bu dosya
// dahil) kök `lint:root` betiğiyle denetlenir (K-9). Tomodachi kökündeki yapılandırma
// `kombin/**`'ı dışlar (docs/kombin/architecture.md 2.2); bu dosya ondan bağımsızdır.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

export default tseslint.config(
  {
    // apps/api/src/generated: `prisma generate` çıktısı (K2/K3; repoya girmez).
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '**/*.d.ts',
      'apps/api/src/generated/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },

  // Tip bilgili kurallar (yalnız TS). Her dosya en yakın tsconfig.json'a `projectService`
  // ile bağlanır; bu yüzden lint edilen her TS dosyası bir tsconfig.json'ın kapsamında olmalı
  // (packages/contract/test kendi tsconfig.json'ına sahiptir).
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
    },
  },

  // Yapılandırma dosyaları ve API (Node ortamı)
  {
    files: [
      '*.js',
      '*.mjs',
      'apps/api/**/*.{ts,js,mjs}',
      'packages/*/test/**/*.ts',
      'packages/*/scripts/**/*.mjs',
    ],
    languageOptions: {
      globals: { ...globals.node },
    },
  },

  // packages/contract/src hem API'de (Node) hem mobilde (React Native) çalışır:
  // Node'a özgü modül kullanılamaz.
  {
    files: ['packages/contract/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['node:*'],
              message: 'packages/contract hem Node hem React Native içindir; Node modülü kullanma.',
            },
          ],
        },
      ],
    },
  },

  prettier,
);

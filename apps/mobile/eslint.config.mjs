// Mobil uygulamanın ESLint yapılandırması: kökteki ortak kurallar + React kancaları kuralları.
// ESLint `apps/mobile` içinden çalışınca önce bu dosyayı bulur; kök yapılandırma buradan alınır.
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import root from '../../eslint.config.js';

export default tseslint.config(
  { ignores: ['.expo/**', 'dist/**', 'android/**', 'ios/**', 'coverage/**'] },
  ...root,
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    // Yapılandırma dosyaları Node'da çalışır.
    files: ['*.js', '*.mjs', '*.cjs', 'scripts/**/*.mjs'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ['test/**/*.{ts,tsx}', 'src/**/*.test.{ts,tsx}'],
    languageOptions: { globals: { ...globals.jest } },
  },
);

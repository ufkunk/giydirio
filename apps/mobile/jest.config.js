// Jest + React Native Testing Library (mimari 8.1). `jest-expo` ön ayarı Expo modüllerinin
// sahtelerini yükler; ek sahteler `test/setup.ts`'tedir.
/** @type {import('jest').Config} */
module.exports = {
  preset: 'jest-expo',
  setupFiles: ['<rootDir>/test/setup.ts'],
  testMatch: ['<rootDir>/test/**/*.test.ts?(x)'],
  clearMocks: true,
  // Ekran testleri bütün uygulamayı çizer; çekirdek sayısı kadar işçide makine doyunca 5 sn'lik
  // test süreleri aşılıyordu (M6c, 27 dosya). Yarım çekirdek kararlı ve toplam süre aynı düzeyde.
  maxWorkers: '50%',
};

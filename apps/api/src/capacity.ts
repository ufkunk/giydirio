// KOMBIN-NFR-06 kapasite durumu (`GET /meta` `registrationOpen` / `uploadsOpen`, sözleşme 4.2).
// Gerçek hesap (medya kotası, boş alan; mimari 3.4) K8'de `ops/measure.ts` `createCapacityProvider`;
// `server.ts` onu verir. Kayıt e-posta payı kayıt ucunda ayrıca denetlenir (4.5). Testler ve
// `buildApp` varsayılanı her zaman açıktır. Kesin karar her zaman ilgili uçtadır (`503`).
export interface CapacityStatus {
  registrationOpen: boolean;
  uploadsOpen: boolean;
}

export interface CapacityProvider {
  current(): Promise<CapacityStatus>;
}

export const alwaysOpenCapacity: CapacityProvider = {
  current: async () => ({ registrationOpen: true, uploadsOpen: true }),
};

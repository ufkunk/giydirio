// Alt ekrandan Y-01'e dönerken gösterilecek kısa bildirim (Y-02 "Görünen adın değişti.", Y-03
// "Şifren değişti…"). Yalnız bellekte; Y-01 odaklanınca bir kez okunur.
let pending: string | null = null;

export function setSettingsFlash(message: string): void {
  pending = message;
}

export function takeSettingsFlash(): string | null {
  const value = pending;
  pending = null;
  return value;
}

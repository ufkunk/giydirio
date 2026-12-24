// Ekranlar arası kısa bildirim: G-08'de silinen parça G-01'e dönünce "Parça silindi." gösterir.
let pending: string | null = null;

export function setFlash(message: string): void {
  pending = message;
}

export function takeFlash(): string | null {
  const message = pending;
  pending = null;
  return message;
}

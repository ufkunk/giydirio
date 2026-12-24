// Başka ekrandan gardıroba bir süzgeçle geçiş: K-04 "Kirlileri gör" (SHOW_DIRTY) G-01'i "Kirliler"
// çipi seçili açar. G-01 odaklanınca bir kez okunur.
export type PendingWardrobeFilter = 'dirty';

let pending: PendingWardrobeFilter | null = null;

export function setPendingWardrobeFilter(filter: PendingWardrobeFilter): void {
  pending = filter;
}

export function takePendingWardrobeFilter(): PendingWardrobeFilter | null {
  const value = pending;
  pending = null;
  return value;
}

// Yükleme ve paylaşım kuyruklarının ortak kapısı (mimari 8.5): `403 LEGAL_ACCEPTANCE_REQUIRED` ve
// `426` kalıcı ret değildir. Yinelenen istek de aynı yanıtı alır; kullanıcının adımı (sözleşme
// kabulü, güncelleme) beklenir, o zamana kadar kuyruk ağa çıkmaz.
import { ApiError } from './errors.ts';

/** Yalnız bu iki yanıt; diğer `403`'ler (ör. askı) kapı değildir. */
export function isGateError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 426 || error.code === 'LEGAL_ACCEPTANCE_REQUIRED')
  );
}

export class QueueGate {
  private closed = false;
  private openings = 0;

  get isClosed(): boolean {
    return this.closed;
  }

  /** İstek yola çıkarken alınır, `close`'a verilir. */
  ticket(): number {
    return this.openings;
  }

  /**
   * Kapı yanıtı geldi. İstek son açılıştan önce yola çıktıysa yanıtı eskidir (ör. sözleşme bu arada
   * kabul edildi): kapı açık kalır, satır bir kez daha denenir.
   */
  close(ticket: number): void {
    if (ticket === this.openings) this.closed = true;
  }

  open(): void {
    this.closed = false;
    this.openings += 1;
  }
}

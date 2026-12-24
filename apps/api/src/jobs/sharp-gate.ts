// Worker'daki bellek içi okuyucu-yazıcı kilidi (sözleşme 8.1 "Yalıtım"): `item.process`,
// `share.process` ve `item.cutout` aynı havuzu paylaşır (toplam en çok 2 eşzamanlı sharp işi).
// Önceki denemesi kontrolsüz bitmiş iş **özel** kilitle tek başına çalışır; özel kilit bekleyen
// varken yeni paylaşımlı kilit verilmez (sıra korunur).
export type Release = () => void;

interface Waiter {
  exclusive: boolean;
  grant: (release: Release) => void;
}

export class SharpGate {
  private active = 0;
  private exclusiveActive = false;
  private readonly waiters: Waiter[] = [];
  /** Test ölçümü: aynı anda çalışan en çok iş ve özel kilit sırasında görülen en çok eşzamanlılık. */
  maxObservedActive = 0;

  constructor(readonly capacity = 2) {}

  acquire(exclusive: boolean): Promise<Release> {
    return new Promise((grant) => {
      this.waiters.push({ exclusive, grant });
      this.pump();
    });
  }

  get activeCount(): number {
    return this.active;
  }

  get isExclusive(): boolean {
    return this.exclusiveActive;
  }

  private pump(): void {
    while (this.waiters.length > 0) {
      const head = this.waiters[0]!;
      if (head.exclusive) {
        if (this.active > 0) return;
        this.waiters.shift();
        this.active = 1;
        this.exclusiveActive = true;
        this.maxObservedActive = Math.max(this.maxObservedActive, this.active);
        head.grant(this.releaser(true));
        return;
      }
      if (this.exclusiveActive || this.active >= this.capacity) return;
      this.waiters.shift();
      this.active++;
      this.maxObservedActive = Math.max(this.maxObservedActive, this.active);
      head.grant(this.releaser(false));
    }
  }

  private releaser(exclusive: boolean): Release {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      if (exclusive) this.exclusiveActive = false;
      this.pump();
    };
  }
}

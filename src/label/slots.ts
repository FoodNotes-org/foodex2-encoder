/** At most `size` calls at once; others wait their turn. */
export class Slots {
  private active = 0;
  private readonly queue: (() => void)[] = [];
  constructor(private readonly size: number) {}
  async run<T>(call: () => Promise<T>): Promise<T> {
    while (this.active >= this.size) await new Promise<void>((resolve) => this.queue.push(resolve));
    this.active++;
    try {
      return await call();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }
}

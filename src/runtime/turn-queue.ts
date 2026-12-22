/**
 * Serializes turns per session so concurrent messages to the same session
 * never race or corrupt transcript state, while different sessions execute
 * in parallel with zero contention.
 */
export class TurnQueue {
  private readonly tails = new Map<string, Promise<void>>();

  enqueue<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(sessionId) ?? Promise.resolve();
    let resolveNext!: () => void;
    const next = new Promise<void>((resolve) => {
      resolveNext = resolve;
    });

    const tail = prev.then(() => next);
    this.tails.set(sessionId, tail);

    return prev.then(async () => {
      try {
        return await task();
      } finally {
        resolveNext();
        if (this.tails.get(sessionId) === tail) {
          this.tails.delete(sessionId);
        }
      }
    });
  }

  activeSessions(): number {
    return this.tails.size;
  }
}

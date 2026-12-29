export class AgentRunQueue {
  private readonly tails = new Map<string, Promise<void>>();
  private readonly counts = new Map<string, number>();

  isBusy(key: string): boolean {
    return (this.counts.get(key) ?? 0) > 0;
  }

  claim(key: string): boolean {
    const busy = this.isBusy(key);
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    return busy;
  }

  release(key: string): void {
    const next = (this.counts.get(key) ?? 1) - 1;
    if (next <= 0) this.counts.delete(key);
    else this.counts.set(key, next);
  }

  enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(
      () => gate,
      () => gate,
    );
    this.tails.set(key, chained);
    return previous
      .catch(() => undefined)
      .then(async () => {
        try {
          return await task();
        } finally {
          const next = (this.counts.get(key) ?? 1) - 1;
          if (next <= 0) this.counts.delete(key);
          else this.counts.set(key, next);
          release();
          if (this.tails.get(key) === chained) this.tails.delete(key);
        }
      });
  }
}

export function agentRunQueueKey(roomId: string, target: { agentId?: string | null; handle: string }): string {
  return `${roomId}:${target.agentId?.trim() || target.handle}`;
}

export class LiveRunProgress {
  private readonly progress = new Map<string, string>();

  set(runId: string, text: string): void {
    const trimmed = text.trim();
    if (!trimmed) this.progress.delete(runId);
    else this.progress.set(runId, trimmed);
  }

  get(runId: string): string | null {
    return this.progress.get(runId) ?? null;
  }

  clear(runId: string): void {
    this.progress.delete(runId);
  }
}

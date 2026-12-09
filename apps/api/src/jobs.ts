// Work that outlives the HTTP request (proof generation, slip reading). The request answers at once and the
// web app polls while `needsUpdate` is true. Tests call `idle()` to wait for every job to finish.

/**
 * Runs tasks with the same key one after another. Actions on one invoice go through this, so a second request
 * (a double click, two tabs) starts only after the first finished and sees its result. One API process only:
 * with several instances this would have to become a database lock.
 */
export class KeyedLock {
  private readonly tails = new Map<string, Promise<void>>();

  async run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release = () => {};
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    this.tails.set(key, tail);
    try {
      await previous;
      return await task();
    } finally {
      release();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}

export class BackgroundJobs {
  private readonly running = new Set<Promise<void>>();

  run(name: string, task: () => Promise<void>): void {
    const job: Promise<void> = task()
      .catch((error: unknown) => console.error(`Background job "${name}" failed:`, error))
      .finally(() => this.running.delete(job));
    this.running.add(job);
  }

  /** Resolves once no job is running, including jobs started by jobs. */
  async idle(): Promise<void> {
    while (this.running.size > 0) await Promise.all([...this.running]);
  }
}

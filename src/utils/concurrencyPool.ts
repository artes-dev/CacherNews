export interface ConcurrencyPoolOptions {
  concurrency?: number;
  signal?: AbortSignal;
  waitIfPaused?: () => Promise<void>;
}

export class AbortError extends Error {
  constructor(message = 'Operation aborted') {
    super(message);
    this.name = 'AbortError';
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new AbortError(
      typeof signal.reason === 'string' ? signal.reason : 'Operation aborted'
    );
  }
}

export async function runWithConcurrency<T, R>(
  items: readonly T[],
  worker: (item: T, index: number) => Promise<R>,
  options: ConcurrencyPoolOptions = {}
): Promise<R[]> {
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? 6));
  const { signal, waitIfPaused } = options;

  throwIfAborted(signal);
  if (items.length === 0) return [];

  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const runner = async (): Promise<void> => {
    while (true) {
      throwIfAborted(signal);
      if (waitIfPaused) {
        await waitIfPaused();
        throwIfAborted(signal);
      }

      const currentIndex = nextIndex;
      if (currentIndex >= items.length) {
        return;
      }
      nextIndex++;

      const item = items[currentIndex]!;
      results[currentIndex] = await worker(item, currentIndex);
    }
  };

  const workerCount = Math.min(concurrency, items.length);
  const workers: Promise<void>[] = [];
  for (let i = 0; i < workerCount; i++) {
    workers.push(runner());
  }

  await Promise.all(workers);
  return results;
}

export interface ConcurrencyPool {
  readonly concurrency: number;
  run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T>;
  map<T, R>(
    items: readonly T[],
    worker: (item: T, index: number) => Promise<R>,
    options?: Omit<ConcurrencyPoolOptions, 'concurrency'>
  ): Promise<R[]>;
}

export function createConcurrencyPool(concurrency = 6): ConcurrencyPool {
  const limit = Math.max(1, Math.floor(concurrency));
  let active = 0;
  const waiters: (() => void)[] = [];

  const acquire = async (signal?: AbortSignal): Promise<void> => {
    throwIfAborted(signal);
    if (active < limit) {
      active++;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        const idx = waiters.indexOf(grant);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(new AbortError());
      };
      const grant = () => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        active++;
        resolve();
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      waiters.push(grant);
    });
  };

  const release = () => {
    active = Math.max(0, active - 1);
    const next = waiters.shift();
    if (next) next();
  };

  return {
    concurrency: limit,
    async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      await acquire(signal);
      try {
        throwIfAborted(signal);
        return await task();
      } finally {
        release();
      }
    },
    map<T, R>(
      items: readonly T[],
      worker: (item: T, index: number) => Promise<R>,
      options: Omit<ConcurrencyPoolOptions, 'concurrency'> = {}
    ): Promise<R[]> {
      return runWithConcurrency(items, worker, { ...options, concurrency: limit });
    },
  };
}

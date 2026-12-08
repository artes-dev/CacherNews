export const BackgroundFetchResult = {
  NoData: 1,
  NewData: 2,
  Failed: 3,
} as const;

export const BackgroundFetchStatus = {
  Restricted: 1,
  Denied: 2,
  Available: 3,
} as const;

const registered = new Set<string>();

export async function registerTaskAsync(
  taskName: string,
  _options?: { minimumInterval?: number; stopOnTerminate?: boolean; startOnBoot?: boolean }
): Promise<void> {
  registered.add(taskName);
}

export async function unregisterTaskAsync(taskName: string): Promise<void> {
  registered.delete(taskName);
}

export async function getStatusAsync(): Promise<number> {
  return BackgroundFetchStatus.Available;
}

export function __resetMockBackgroundFetch(): void {
  registered.clear();
}

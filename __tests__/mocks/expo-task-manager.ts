const tasks = new Map<string, (body: { data?: unknown; error?: unknown }) => Promise<unknown>>();

export function defineTask(
  taskName: string,
  taskExecutor: (body: { data?: unknown; error?: unknown }) => Promise<unknown>
): void {
  tasks.set(taskName, taskExecutor);
}

export async function isTaskRegisteredAsync(taskName: string): Promise<boolean> {
  return tasks.has(taskName);
}

export async function unregisterTaskAsync(taskName: string): Promise<void> {
  tasks.delete(taskName);
}

export async function getRegisteredTasksAsync(): Promise<{ taskName: string }[]> {
  return [...tasks.keys()].map((taskName) => ({ taskName }));
}

export function __resetMockTaskManager(): void {
  tasks.clear();
}

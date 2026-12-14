type TaskExecutor = (body: { data?: unknown; error?: unknown }) => Promise<unknown>;

const definedTasks = new Map<string, TaskExecutor>();
const registeredTasks = new Map<string, Record<string, unknown>>();
let mockAvailable = true;

export function defineTask(taskName: string, taskExecutor: TaskExecutor): void {
  definedTasks.set(taskName, taskExecutor);
}

export function isTaskDefined(taskName: string): boolean {
  return definedTasks.has(taskName);
}

export async function isAvailableAsync(): Promise<boolean> {
  return mockAvailable;
}

export async function isTaskRegisteredAsync(taskName: string): Promise<boolean> {
  return registeredTasks.has(taskName);
}

export async function getTaskOptionsAsync<T = Record<string, unknown>>(
  taskName: string
): Promise<T | null> {
  const opts = registeredTasks.get(taskName);
  return opts ? ({ ...opts } as T) : null;
}

export async function unregisterTaskAsync(taskName: string): Promise<void> {
  registeredTasks.delete(taskName);
}

export async function getRegisteredTasksAsync(): Promise<
  Array<{ taskName: string; options: Record<string, unknown> }>
> {
  return [...registeredTasks.entries()].map(([taskName, options]) => ({
    taskName,
    options: { ...options },
  }));
}

export function __setRegisteredTask(taskName: string, options: Record<string, unknown>): void {
  registeredTasks.set(taskName, { ...options });
}

export function __deleteRegisteredTask(taskName: string): void {
  registeredTasks.delete(taskName);
}

export function __setMockTaskManagerAvailable(available: boolean): void {
  mockAvailable = available;
}

export function __getDefinedTask(taskName: string): TaskExecutor | undefined {
  return definedTasks.get(taskName);
}

export async function __executeDefinedTask(
  taskName: string,
  body: { data?: unknown; error?: unknown } = {}
): Promise<unknown> {
  const executor = definedTasks.get(taskName);
  if (!executor) {
    throw new Error(`Mock TaskManager: task '${taskName}' is not defined`);
  }
  return await executor(body);
}

export function __resetMockTaskManager(options: { keepDefined?: boolean } = {}): void {
  if (!options.keepDefined) {
    definedTasks.clear();
  }
  registeredTasks.clear();
  mockAvailable = true;
}

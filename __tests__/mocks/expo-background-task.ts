export const BackgroundTaskResult = {
  Success: 1,
  Failed: 2,
} as const;

export const BackgroundTaskStatus = {
  Restricted: 1,
  Available: 2,
} as const;

import * as TaskManager from 'expo-task-manager';

interface TaskManagerMockInternals {
  __setRegisteredTask?: (taskName: string, options: Record<string, unknown>) => void;
  __deleteRegisteredTask?: (taskName: string) => void;
}

let mockStatus: number = BackgroundTaskStatus.Available;
let registerCalls: Array<{ taskName: string; options: Record<string, unknown> }> = [];
let unregisterCalls: string[] = [];
const expirationListeners = new Set<() => void>();

export async function getStatusAsync(): Promise<number> {
  return mockStatus;
}

export async function registerTaskAsync(
  taskName: string,
  options: { minimumInterval?: number } = {}
): Promise<void> {
  if (!TaskManager.isTaskDefined(taskName)) {
    throw new Error(`Task '${taskName}' is not defined.`);
  }
  if (mockStatus === BackgroundTaskStatus.Restricted) {
    return;
  }
  // Mirrors real expo-background-task: no-op if already registered
  if (await TaskManager.isTaskRegisteredAsync(taskName)) {
    return;
  }
  registerCalls.push({ taskName, options: { ...options } });
  (TaskManager as unknown as TaskManagerMockInternals).__setRegisteredTask?.(taskName, {
    ...options,
  });
}

export async function unregisterTaskAsync(taskName: string): Promise<void> {
  if (!(await TaskManager.isTaskRegisteredAsync(taskName))) {
    return;
  }
  unregisterCalls.push(taskName);
  (TaskManager as unknown as TaskManagerMockInternals).__deleteRegisteredTask?.(taskName);
}

export async function triggerTaskWorkerForTestingAsync(): Promise<boolean> {
  return true;
}

export function addExpirationListener(listener: () => void): { remove: () => void } {
  expirationListeners.add(listener);
  return {
    remove: () => {
      expirationListeners.delete(listener);
    },
  };
}

export function __setMockBackgroundTaskStatus(status: number): void {
  mockStatus = status;
}

export function __triggerMockExpiration(): void {
  for (const listener of [...expirationListeners]) {
    listener();
  }
}

export function __getMockRegisterCalls(): Array<{
  taskName: string;
  options: Record<string, unknown>;
}> {
  return [...registerCalls];
}

export function __getMockUnregisterCalls(): string[] {
  return [...unregisterCalls];
}

export function __resetMockBackgroundTask(): void {
  mockStatus = BackgroundTaskStatus.Available;
  registerCalls = [];
  unregisterCalls = [];
  expirationListeners.clear();
}

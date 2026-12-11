import { NativeModules, PermissionsAndroid, Platform } from 'react-native';

interface FlightSyncNativeModule {
  start(title: string, text: string, progress: number, max: number): Promise<boolean>;
  update(title: string, text: string, progress: number, max: number): Promise<boolean>;
  stop(): Promise<boolean>;
}

const UPDATE_THROTTLE_MS = 450;

let notificationPermissionRequested = false;
let lastUpdateAt = 0;
let lastStageKey = '';
let serviceActive = false;

function getNativeModule(): FlightSyncNativeModule | null {
  if (Platform.OS !== 'android') return null;
  const mod = (NativeModules as { FlightSyncService?: FlightSyncNativeModule } | undefined)
    ?.FlightSyncService;
  if (!mod || typeof mod.start !== 'function' || typeof mod.stop !== 'function') {
    return null;
  }
  return mod;
}

async function ensureNotificationPermissionBestEffort(): Promise<void> {
  if (Platform.OS !== 'android') return;
  const apiLevel = typeof Platform.Version === 'number' ? Platform.Version : Number(Platform.Version);
  if (!Number.isFinite(apiLevel) || apiLevel < 33) return;
  if (notificationPermissionRequested) return;

  notificationPermissionRequested = true;
  try {
    const perm = PermissionsAndroid?.PERMISSIONS?.POST_NOTIFICATIONS;
    if (!perm || typeof PermissionsAndroid?.check !== 'function') return;
    const alreadyGranted = await PermissionsAndroid.check(perm);
    if (!alreadyGranted && typeof PermissionsAndroid?.request === 'function') {
      await PermissionsAndroid.request(perm);
    }
  } catch {
    // Non-fatal: Android still allows FGS dataSync execution even if notification permission is declined
  }
}

export function isFlightForegroundServiceActive(): boolean {
  return serviceActive;
}

export async function startFlightForegroundService(
  title: string,
  text: string,
  progress = 0,
  max = 0
): Promise<boolean> {
  if (serviceActive) {
    await updateFlightForegroundService(title, text, progress, max, true);
    return true;
  }
  const mod = getNativeModule();
  if (!mod) return false;

  await ensureNotificationPermissionBestEffort();
  try {
    const started = await mod.start(title, text, Math.max(0, Math.floor(progress)), Math.max(0, Math.floor(max)));
    serviceActive = Boolean(started);
    lastUpdateAt = Date.now();
    lastStageKey = `${title}|${max}`;
    return serviceActive;
  } catch {
    serviceActive = false;
    return false;
  }
}

export async function updateFlightForegroundService(
  title: string,
  text: string,
  progress: number,
  max: number,
  force = false
): Promise<void> {
  if (!serviceActive) return;
  const mod = getNativeModule();
  if (!mod) return;

  const now = Date.now();
  const stageKey = `${title}|${max}`;
  if (!force && stageKey === lastStageKey && now - lastUpdateAt < UPDATE_THROTTLE_MS) {
    return;
  }

  lastUpdateAt = now;
  lastStageKey = stageKey;
  try {
    await mod.update(title, text, Math.max(0, Math.floor(progress)), Math.max(0, Math.floor(max)));
  } catch {
    // Ignore transient notification update errors
  }
}

export async function stopFlightForegroundService(): Promise<void> {
  const mod = getNativeModule();
  serviceActive = false;
  lastUpdateAt = 0;
  lastStageKey = '';
  if (!mod) return;

  try {
    await mod.stop();
  } catch {
    // Ignore stop errors
  }
}

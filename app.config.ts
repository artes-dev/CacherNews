import type { ConfigContext, ExpoConfig } from 'expo/config';

const appVersion = process.env.APP_VERSION?.trim() || '1.3.3';
const parsedVersionCode = Number.parseInt(process.env.ANDROID_VERSION_CODE ?? '1', 10);
const androidVersionCode =
  Number.isFinite(parsedVersionCode) && parsedVersionCode > 0 ? parsedVersionCode : 1;

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: 'CacherNews',
  slug: 'cachernews',
  scheme: 'cachernews',
  version: appVersion,
  icon: './assets/icon.png',
  orientation: 'default',
  userInterfaceStyle: 'light',
  android: {
    package: 'com.cachernews.app',
    versionCode: androidVersionCode,
    adaptiveIcon: {
      foregroundImage: './assets/adaptive-icon.png',
      backgroundColor: '#FF6D1A',
    },
    softwareKeyboardLayoutMode: 'resize',
    permissions: [
      'android.permission.INTERNET',
      'android.permission.ACCESS_NETWORK_STATE',
      'android.permission.RECEIVE_BOOT_COMPLETED',
      'android.permission.WAKE_LOCK',
      'android.permission.FOREGROUND_SERVICE',
      'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
      'android.permission.POST_NOTIFICATIONS',
    ],
  },
  experiments: {
    typedRoutes: true,
  },
  plugins: [
    'expo-router',
    ['expo-sqlite', { enableFTS: true }],
    ['expo-secure-store', { configureAndroidBackup: false }],
    'expo-background-task',
    './plugins/withWorkManagerKeepRules',
    './plugins/withFoldableAndroid',
    './plugins/withFlightSyncForegroundService',
    './plugins/withAndroidReleaseSigning',
  ],
});

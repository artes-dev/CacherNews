export const Platform = {
  OS: 'android' as const,
  Version: 36,
  select: <T>(specifics: { android?: T; ios?: T; default?: T }): T | undefined =>
    specifics.android ?? specifics.default,
};

export const StyleSheet = {
  create: <T extends Record<string, unknown>>(styles: T): T => styles,
  hairlineWidth: 0.5,
  flatten: <T>(style: T): T => style,
};

let windowDims = { width: 412, height: 915, scale: 2.625, fontScale: 1 };

export const Dimensions = {
  get: (_dim: 'window' | 'screen') => ({ ...windowDims }),
  addEventListener: () => ({ remove: () => {} }),
};

export function __setMockWindowDimensions(dims: Partial<typeof windowDims>): void {
  windowDims = { ...windowDims, ...dims };
}

export function useWindowDimensions() {
  return { ...windowDims };
}

export const PixelRatio = {
  get: () => windowDims.scale,
  getFontScale: () => windowDims.fontScale,
  roundToNearestPixel: (n: number) => Math.round(n),
};

export const Appearance = {
  getColorScheme: () => 'light' as 'light' | 'dark' | null,
  addChangeListener: () => ({ remove: () => {} }),
};

export const AppState = {
  currentState: 'active',
  addEventListener: () => ({ remove: () => {} }),
};

export const Linking = {
  openURL: async (_url: string) => true,
  canOpenURL: async (_url: string) => true,
};

export const Alert = {
  alert: () => {},
};

export const NativeModules: Record<string, unknown> = {};

export const PermissionsAndroid = {
  PERMISSIONS: {
    POST_NOTIFICATIONS: 'android.permission.POST_NOTIFICATIONS',
  },
  RESULTS: {
    GRANTED: 'granted',
    DENIED: 'denied',
    NEVER_ASK_AGAIN: 'never_ask_again',
  },
  check: async () => true,
  request: async () => 'granted',
};

export const View = 'View';
export const Text = 'Text';
export const Pressable = 'Pressable';
export const ScrollView = 'ScrollView';
export const TextInput = 'TextInput';
export const Switch = 'Switch';
export const ActivityIndicator = 'ActivityIndicator';

import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@': root('./src'),
      '@app': root('./app'),
      'react-native': root('./__tests__/mocks/react-native.ts'),
      'expo-sqlite': root('./__tests__/mocks/expo-sqlite.ts'),
      'expo-file-system': root('./__tests__/mocks/expo-file-system.ts'),
      'expo-secure-store': root('./__tests__/mocks/expo-secure-store.ts'),
      'expo-hinge': root('./__tests__/mocks/expo-hinge.ts'),
      'expo-task-manager': root('./__tests__/mocks/expo-task-manager.ts'),
      'expo-background-fetch': root('./__tests__/mocks/expo-background-fetch.ts'),
      '@react-native-community/netinfo': root('./__tests__/mocks/netinfo.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['__tests__/**/*.test.ts'],
  },
});

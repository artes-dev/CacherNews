// Define background tasks in the global scope BEFORE expo-router loads so
// Android WorkManager / iOS BGTaskScheduler headless wakes always find the task
// even when no React UI components mount.
import './src/sync/backgroundTask';
import 'expo-router/entry';

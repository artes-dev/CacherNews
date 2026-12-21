import fs from 'node:fs/promises';
import path from 'node:path';
import { withDangerousMod, type ConfigPlugin } from 'expo/config-plugins';

// Room looks up the implementation by name and calls getDeclaredConstructor()
// during WorkManager initialization, before the React Native runtime starts.
const rules = `# CacherNews WorkManager startup
-keepnames class androidx.work.impl.WorkDatabase
-keep class androidx.work.impl.WorkDatabase_Impl {
    <init>();
}`;

const withWorkManagerKeepRules: ConfigPlugin = (config) =>
  withDangerousMod(config, [
    'android',
    async (mod) => {
      const file = path.join(mod.modRequest.platformProjectRoot, 'app', 'proguard-rules.pro');
      const existing = await fs.readFile(file, 'utf8');
      if (!existing.includes(rules)) {
        await fs.appendFile(file, `\n${rules}\n`);
      }
      return mod;
    },
  ]);

export default withWorkManagerKeepRules;

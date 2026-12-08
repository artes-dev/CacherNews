import { withAppBuildGradle, type ConfigPlugin } from 'expo/config-plugins';

const RELEASE_SIGNING_CONFIG = `        release {
            def uploadStoreFile = (findProperty('CACHERNEWS_UPLOAD_STORE_FILE') ?: System.getenv('CACHERNEWS_UPLOAD_STORE_FILE') ?: '').toString().trim()
            if (uploadStoreFile) {
                storeFile file(uploadStoreFile)
                storePassword((findProperty('CACHERNEWS_UPLOAD_STORE_PASSWORD') ?: System.getenv('CACHERNEWS_UPLOAD_STORE_PASSWORD') ?: '').toString())
                keyAlias((findProperty('CACHERNEWS_UPLOAD_KEY_ALIAS') ?: System.getenv('CACHERNEWS_UPLOAD_KEY_ALIAS') ?: '').toString())
                keyPassword((findProperty('CACHERNEWS_UPLOAD_KEY_PASSWORD') ?: System.getenv('CACHERNEWS_UPLOAD_KEY_PASSWORD') ?: '').toString())
            }
        }`;

const RELEASE_SIGNING_ASSIGNMENT = `            def hasUploadSigning = !(findProperty('CACHERNEWS_UPLOAD_STORE_FILE') ?: System.getenv('CACHERNEWS_UPLOAD_STORE_FILE') ?: '').toString().trim().isEmpty()
            signingConfig hasUploadSigning ? signingConfigs.release : signingConfigs.debug`;

export function applyAndroidReleaseSigning(buildGradle: string): string {
  if (buildGradle.includes('CACHERNEWS_UPLOAD_STORE_FILE')) {
    return buildGradle;
  }

  let updated = buildGradle;

  const signingAnchor = /(signingConfigs\s*\{[\s\S]*?debug\s*\{[\s\S]*?\n\s*\})/;
  if (!signingAnchor.test(updated)) {
    throw new Error('withAndroidReleaseSigning: could not locate signingConfigs.debug block in android/app/build.gradle');
  }
  updated = updated.replace(signingAnchor, `$1\n${RELEASE_SIGNING_CONFIG}`);

  const releaseBuildTypeAnchor = /(buildTypes\s*\{[\s\S]*?release\s*\{[\s\S]*?)^\s*signingConfig\s+signingConfigs\.debug$/m;
  if (!releaseBuildTypeAnchor.test(updated)) {
    throw new Error('withAndroidReleaseSigning: could not locate release signingConfig in android/app/build.gradle');
  }
  updated = updated.replace(releaseBuildTypeAnchor, `$1${RELEASE_SIGNING_ASSIGNMENT}`);

  return updated;
}

const withAndroidReleaseSigning: ConfigPlugin = (config) => {
  return withAppBuildGradle(config, (modConfig) => {
    if (modConfig.modResults.language !== 'groovy') {
      throw new Error(
        `withAndroidReleaseSigning: expected Groovy build.gradle, got ${modConfig.modResults.language}`,
      );
    }
    modConfig.modResults.contents = applyAndroidReleaseSigning(modConfig.modResults.contents);
    return modConfig;
  });
};

export default withAndroidReleaseSigning;

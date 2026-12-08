import {
  withAndroidManifest,
  type ConfigPlugin,
  type AndroidManifest,
} from 'expo/config-plugins';

const CONFIG_CHANGES =
  'keyboard|keyboardHidden|orientation|screenSize|screenLayout|smallestScreenSize|uiMode|density';

function applyFoldableAttributes(manifest: AndroidManifest): AndroidManifest {
  const applications = manifest.manifest.application;
  if (!applications || applications.length === 0) {
    return manifest;
  }

  for (const application of applications) {
    application.$['android:resizeableActivity'] = 'true';

    const activities = application.activity ?? [];
    for (const activity of activities) {
      const name = activity.$['android:name'];
      if (name === '.MainActivity' || name.endsWith('.MainActivity')) {
        activity.$['android:resizeableActivity'] = 'true';
        activity.$['android:configChanges'] = CONFIG_CHANGES;
      }
    }
  }

  return manifest;
}

const withFoldableAndroid: ConfigPlugin = (config) => {
  return withAndroidManifest(config, (modConfig) => {
    modConfig.modResults = applyFoldableAttributes(modConfig.modResults);
    return modConfig;
  });
};

export default withFoldableAndroid;

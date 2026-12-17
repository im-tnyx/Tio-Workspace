import type { ConfigContext, ExpoConfig } from 'expo/config';
import { withProjectBuildGradle } from 'expo/config-plugins';

export default ({ config }: ConfigContext): ExpoConfig => {
  const local = process.env.EXPO_PUBLIC_AUTH_MODE === 'local-b2';
  const result: ExpoConfig = {
    ...config,
    name: local ? 'Tnyx Local Auth' : config.name!,
    slug: config.slug!,
    scheme: local ? 'tnyx-local-auth' : config.scheme,
    android: { ...config.android, package: local ? 'com.tnyx.tio.localauth' : config.android?.package },
    ios: { ...config.ios, bundleIdentifier: local ? 'com.tnyx.tio.localauth' : config.ios?.bundleIdentifier },
    // Local integration must never download or publish the release OTA channel.
    updates: local ? { ...config.updates, enabled: false } : config.updates,
    plugins: [...(config.plugins ?? []), 'expo-secure-store'],
  };
  if (!local || process.platform !== 'win32') return result;
  // Register before root plugins: ReactRootProjectPlugin eagerly evaluates :app.
  return withProjectBuildGradle(result, mod => {
    if (mod.modResults.language !== 'groovy') throw new Error('LOCAL_B2_GROOVY_BUILD_REQUIRED');
    const marker = '// B2 local Windows object paths';
    const block = [
      marker,
      'subprojects { subproject ->',
      "  ['com.android.application', 'com.android.library'].each { pluginId ->",
      '    subproject.plugins.withId(pluginId) {',
      "      def android = subproject.extensions.findByName('android')",
      "      android.defaultConfig.externalNativeBuild.cmake.arguments.add(pluginId == 'com.android.application' ? '-DCMAKE_OBJECT_PATH_MAX=256' : '-DCMAKE_OBJECT_PATH_MAX=240')",
      "      if (pluginId == 'com.android.application') {",
      "        android.externalNativeBuild.cmake.buildStagingDirectory = rootProject.file('../dist/c')",
      '      }',
      '    }',
      '  }',
      '}',
      '',
    ].join('\n');
    let contents = mod.modResults.contents.replace(/\r\n/g, '\n');
    if (contents.includes(marker)) {
      if (!contents.includes(block + '\n')) throw new Error('LOCAL_B2_BUILD_BLOCK_DRIFT');
      contents = contents.replace(block + '\n', '');
      if (contents.includes(marker)) throw new Error('LOCAL_B2_DUPLICATE_BUILD_BLOCK');
    }
    const anchor = 'apply plugin: "expo-root-project"';
    if (!contents.includes(anchor)) throw new Error('LOCAL_B2_BUILD_ANCHOR_MISSING');
    mod.modResults.contents = contents.replace(anchor, block + '\n' + anchor);
    return mod;
  });
};

import type { ConfigContext, ExpoConfig } from 'expo/config';
import { withProjectBuildGradle } from 'expo/config-plugins';

function requiredEnv(name: string, pattern: RegExp): string {
  const value = process.env[name]?.trim();
  if (!value || !pattern.test(value)) {
    throw new Error(`Missing or invalid Expo configuration: ${name}`);
  }
  return value;
}

export default ({ config }: ConfigContext): ExpoConfig => {
  const cardMode = process.env.TNYX_EXPO_GO_CARD;
  if (cardMode && cardMode !== '1') {
    throw new Error('Invalid Expo Go card mode');
  }
  const native = process.env.EXPO_PUBLIC_AUTH_MODE === 'local-native-b2';
  const local = native || process.env.EXPO_PUBLIC_AUTH_MODE === 'local-b2';
  const localId = native ? 'com.tnyx.tio.localnativeb2' : 'com.tnyx.tio.localauth';
  if (local && cardMode === '1') {
    throw new Error('Local Auth cannot be published on the Expo Go card');
  }
  const owner = requiredEnv('EXPO_OWNER', /^[a-zA-Z0-9][a-zA-Z0-9-]*$/);
  const slug = requiredEnv('EXPO_SLUG', /^[a-z0-9][a-z0-9-]*$/);
  const projectId = requiredEnv('EAS_PROJECT_ID',
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

  const result: ExpoConfig = {
    ...config,
    name: local ? 'Tnyx Local Auth' : config.name ?? 'Tnyx',
    owner,
    slug,
    scheme: native ? 'tnyx-local-native-b2' : local ? 'tnyx-local-auth' : config.scheme,
    android: { ...config.android, package: local ? localId : config.android?.package,
      ...(native && { allowBackup: false }) },
    ios: { ...config.ios, bundleIdentifier: local ? localId : config.ios?.bundleIdentifier },
    runtimeVersion: cardMode === '1' ? { policy: 'sdkVersion' } : config.runtimeVersion,
    updates: local
      ? { ...config.updates, url: `https://u.expo.dev/${projectId}`, enabled: false }
      : { ...config.updates, url: `https://u.expo.dev/${projectId}` },
    extra: { ...config.extra, eas: { ...config.extra?.eas, projectId } },
    plugins: [...(config.plugins ?? []), 'expo-secure-store'],
  };
  if (native) result.plugins?.push(['expo-sqlite', { useSQLCipher: true }]);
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

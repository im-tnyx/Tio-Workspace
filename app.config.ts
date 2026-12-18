import type { ConfigContext, ExpoConfig } from 'expo/config';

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
  const owner = requiredEnv('EXPO_OWNER', /^[a-zA-Z0-9][a-zA-Z0-9-]*$/);
  const slug = requiredEnv('EXPO_SLUG', /^[a-z0-9][a-z0-9-]*$/);
  const projectId = requiredEnv('EAS_PROJECT_ID', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

  return {
    ...config,
    name: config.name ?? 'Tnyx',
    owner,
    slug,
    runtimeVersion: cardMode === '1' ? { policy: 'sdkVersion' } : config.runtimeVersion,
    updates: { ...config.updates, url: `https://u.expo.dev/${projectId}` },
    extra: { ...config.extra, eas: { ...config.extra?.eas, projectId } },
  };
};

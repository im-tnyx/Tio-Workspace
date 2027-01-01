import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const identity = {
  EXPO_OWNER: 'example-owner',
  EXPO_SLUG: 'example-slug',
  EAS_PROJECT_ID: '11111111-2222-4333-8444-555555555555',
};

function resolve(overrides = {}) {
  return spawnSync(process.execPath, ['node_modules/expo/bin/cli', 'config', '--json'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      EXPO_NO_DOTENV: '1',
      EXPO_NO_TELEMETRY: '1',
      EXPO_OFFLINE: '1',
      ...identity,
      ...overrides,
    },
  });
}

test('Expo resolves identity only from supplied non-secret environment', () => {
  const result = resolve();
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(result.stdout);
  assert.equal(config.owner, identity.EXPO_OWNER);
  assert.equal(config.slug, identity.EXPO_SLUG);
  assert.equal(config.extra.eas.projectId, identity.EAS_PROJECT_ID);
  assert.equal(config.updates.url, `https://u.expo.dev/${identity.EAS_PROJECT_ID}`);
  assert.equal(config.runtimeVersion.policy, 'fingerprint');
});

test('Expo Go card mode selects SDK runtime without changing the normal preview', () => {
  const result = resolve({ TNYX_EXPO_GO_CARD: '1' });
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(result.stdout);
  assert.equal(config.runtimeVersion.policy, 'sdkVersion');
  assert.equal(config.extra.eas.projectId, identity.EAS_PROJECT_ID);
});

test('local Auth uses a separate native identity and cannot enter the Expo Go card', () => {
  const result = resolve({ EXPO_PUBLIC_AUTH_MODE: 'local-b2' });
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(result.stdout);
  assert.equal(config.owner, identity.EXPO_OWNER);
  assert.equal(config.slug, identity.EXPO_SLUG);
  assert.equal(config.extra.eas.projectId, identity.EAS_PROJECT_ID);
  assert.equal(config.android.package, 'com.tnyx.tio.localauth');
  assert.equal(config.ios.bundleIdentifier, 'com.tnyx.tio.localauth');
  assert.equal(config.updates.enabled, false);
  assert.equal(config.runtimeVersion.policy, 'fingerprint');
  const card = resolve({ EXPO_PUBLIC_AUTH_MODE: 'local-b2', TNYX_EXPO_GO_CARD: '1' });
  assert.notEqual(card.status, 0);
  assert.match(card.stderr, /Local Auth cannot be published/);
});

test('local native device proof isolates SQLCipher and forbids OTA and card publishing', () => {
  const env = { EXPO_PUBLIC_AUTH_MODE: 'local-native-b2' };
  const result = resolve(env);
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(result.stdout);
  assert.equal(config.android.package, 'com.tnyx.tio.localnativeb2');
  assert.equal(config.ios.bundleIdentifier, config.android.package);
  assert.equal(config.android.allowBackup, false);
  assert.equal(config.updates.enabled, false);
  assert.deepEqual(config.plugins.find(p => p[0] === 'expo-sqlite'), ['expo-sqlite', { useSQLCipher: true }]);
  assert.notEqual(resolve({ ...env, TNYX_EXPO_GO_CARD: '1' }).status, 0);
  assert.equal(JSON.parse(resolve({ EXPO_PUBLIC_AUTH_MODE: '' }).stdout).plugins
    .some(p => p[0] === 'expo-sqlite'), false);
});

test('Expo rejects an invalid card mode', () => {
  const result = resolve({ TNYX_EXPO_GO_CARD: 'true' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Invalid Expo Go card mode/);
});

for (const name of Object.keys(identity)) {
  test(`Expo rejects missing ${name}`, () => {
    const result = resolve({ [name]: '' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, new RegExp(name));
  });
}

test('Expo rejects a project ID that could change the update URL path', () => {
  const result = resolve({ EAS_PROJECT_ID: `${identity.EAS_PROJECT_ID}/other` });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /EAS_PROJECT_ID/);
});

test('both Codespaces sync paths accept only a valid EAS project UUID', () => {
  for (const path of ['.github/scripts/sync-expo-pr-live-preview.sh',
    'scripts/sync-codespace-expo-preview.sh']) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
    const pattern = source.match(/! "\$eas_project_id" =~ (\^[^\s]+) \]\];/)?.[1];
    assert.ok(pattern, `Missing project ID check in ${path}`);
    const accepted = new RegExp(pattern);
    assert.equal(accepted.test(identity.EAS_PROJECT_ID), true, path);
    assert.equal(accepted.test(`${identity.EAS_PROJECT_ID}/other`), false, path);
    assert.equal(accepted.test('11111111-2222-3333-4444-55555555555'), false, path);
  }
});

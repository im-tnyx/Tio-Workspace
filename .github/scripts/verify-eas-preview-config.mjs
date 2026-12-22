import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export function expectedExpoIdentity(environment = process.env) {
  const owner = environment.EXPO_OWNER?.trim();
  const slug = environment.EXPO_SLUG?.trim();
  const projectId = environment.EAS_PROJECT_ID?.trim();
  assert.match(owner ?? '', /^[a-zA-Z0-9][a-zA-Z0-9-]*$/, 'Missing or invalid EXPO_OWNER');
  assert.match(slug ?? '', /^[a-z0-9][a-z0-9-]*$/, 'Missing or invalid EXPO_SLUG');
  assert.match(projectId ?? '', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    'Missing or invalid EAS_PROJECT_ID');
  return { owner, slug, projectId };
}

export function verifyStaticExpoIdentity(app) {
  assert(!Object.hasOwn(app, 'owner') && !Object.hasOwn(app, 'slug'),
    'Static app.json must not bind an Expo owner or slug');
  assert(!app.updates?.url && !app.extra?.eas?.projectId,
    'Static app.json must not bind an EAS project');
}

export function verifyEasPreview({ app, eas, platform, manifest, lock, identity }) {
  assert(['android', 'ios', 'all'].includes(platform), 'Unsupported EAS preview platform');
  assert(identity?.owner && identity.slug && identity.projectId, 'Missing trusted Expo identity');
  if (app) {
    assert.equal(app.owner, identity.owner, 'Unexpected Expo owner');
    assert.equal(app.slug, identity.slug, 'Unexpected Expo slug');
    assert.equal(app.extra?.eas?.projectId, identity.projectId, 'Unexpected EAS project');
    assert.equal(app.updates?.url, 'https://u.expo.dev/' + identity.projectId, 'Unexpected update URL');
    assert.equal(app.runtimeVersion?.policy, 'fingerprint', 'Unexpected runtime policy');
  }

  assert.deepEqual(Object.keys(eas.build ?? {}), ['development', 'preview'],
    'Expected only the local development and preview build profiles');
  assert.deepEqual(eas.build.development, {
    developmentClient: true,
    distribution: 'internal',
    channel: 'auth-local-development',
    android: { buildType: 'apk' },
  }, 'Local Auth development profile changed');
  const profile = eas.build.preview;
  assert.equal(profile.android?.buildType, 'apk', 'Expected an Android preview APK');
  for (const config of [profile, profile.android, profile.ios]) {
    assert([undefined, 'remote'].includes(config?.credentialsSource), 'Expected preconfigured remote signing');
    assert(!config?.extends && !config?.withoutCredentials, 'Unexpected preview signing configuration');
  }
  for (const overrides of [profile.android, profile.ios]) {
    // EAS merges platform properties over the shared profile.
    const effective = { ...profile, ...overrides };
    assert.equal(effective.distribution, 'internal', 'Expected internal distribution');
    assert.equal(effective.channel, 'pr-preview', 'Unexpected preview channel');
    assert.equal(effective.environment, 'preview',
      'Expected the preview EAS environment');
    assert(!effective.developmentClient,
      'Expected the preview EAS environment and an internal preview client');
  }
  if (app && platform !== 'ios') assert.equal(app.android?.package, 'com.tnyx.tio', 'Unexpected Android identifier');
  if (app && platform !== 'android') assert.equal(app.ios?.bundleIdentifier, 'com.tnyx.tio', 'Unexpected iOS identifier');

  const easCliVersion = '27.4.1';
  assert.equal(manifest.dependencies?.['eas-cli'], easCliVersion, 'Unpinned EAS CLI manifest');
  assert.equal(lock.packages?.['']?.dependencies?.['eas-cli'], easCliVersion, 'Unpinned EAS CLI lock');
  assert.equal(lock.packages?.['node_modules/eas-cli']?.version, easCliVersion, 'Incorrect EAS CLI version');
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path) continue;
    assert(entry.resolved?.startsWith('https://registry.npmjs.org/') &&
      entry.integrity?.startsWith('sha512-'), 'Unverified EAS CLI dependency: ' + path);
  }
}

export function verifyPreviewChannels(channels) {
  const expectedName = 'pr-preview';
  const matches = channels.filter((channel) => channel.name === expectedName);
  assert.equal(matches.length, 1, 'Expected one EAS preview channel');
  const [preview] = matches;
  assert.equal(preview.isPaused, false, 'EAS preview channel is paused');
  const branches = preview.updateBranches.filter((branch) => branch.name === expectedName);
  assert.equal(branches.length, 1, 'Link the preview channel to the preview branch before publishing');
  const [{ id }] = branches;
  assert(typeof id === 'string' && id.length > 0, 'Missing preview branch ID');

  for (const channel of channels) {
    const mapping = JSON.parse(channel.branchMapping);
    assert.equal(mapping.version, 0, 'Unexpected EAS channel mapping version');
    assert(Array.isArray(mapping.data) && mapping.data.every((entry) => typeof entry.branchId === 'string'),
      'Invalid EAS channel routing data');
    if (channel === preview) {
      assert.deepEqual(mapping.data, [{ branchId: id, branchMappingLogic: 'true' }],
        'Expected one exclusive route from the preview channel');
    } else {
      assert(!mapping.data.some((entry) => entry.branchId === id),
        'Another EAS channel routes to the preview branch');
    }
  }
}

if (process.argv[1] === import.meta.filename) {
  const read = (name) => JSON.parse(readFileSync(name, 'utf8'));
  if (process.argv[2] === '--channels') {
    verifyPreviewChannels(read(0));
  } else {
    const mode = process.argv[2];
    assert(['--source', '--resolved'].includes(mode), 'Select --source or --resolved');
    verifyStaticExpoIdentity(read('app.json').expo);
    const identity = expectedExpoIdentity();
    const app = mode === '--resolved'
      ? JSON.parse(execFileSync(process.execPath, ['node_modules/expo/bin/cli', 'config', '--json'], {
          encoding: 'utf8', env: { ...process.env, EXPO_NO_DOTENV: '1' },
        }))
      : null;
    verifyEasPreview({
      app,
      eas: read('eas.json'),
      platform: process.env.PREVIEW_PLATFORM,
      manifest: read('.github/preview-eas-cli/package.json'),
      lock: read('.github/preview-eas-cli/package-lock.json'),
      identity,
    });
  }
}

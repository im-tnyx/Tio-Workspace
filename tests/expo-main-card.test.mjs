import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  assertMainSource, assertUnrouted, requireCardConfig, selectCardBranch, verifyCardLaunch,
} from '../.github/scripts/expo-main-card.mjs';
import { verifyOtaBundle } from '../.github/scripts/verify-expo-ota-bundle.mjs';

const head = 'a'.repeat(40);
const id = '11111111-2222-4333-8444-555555555555';
const group = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const branch = 'expo-go-main-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const identity = { owner: 'example-owner', slug: 'example-slug', projectId: id };
const source = {
  repository: 'im-tnyx/Tio-Workspace', event: 'push', ref: 'refs/heads/main',
  sha: head, head, remoteHead: head, origin: 'https://github.com/im-tnyx/Tio-Workspace.git', dirty: '',
};

test('only the exact clean latest main push may own the card', () => {
  assert.equal(assertMainSource(source), head);
  assert.throws(() => assertMainSource({ ...source, event: 'pull_request' }), /main push/);
  assert.throws(() => assertMainSource({ ...source, dirty: ' M app.config.ts' }), /dirty/);
  assert.throws(() => assertMainSource({ ...source, remoteHead: 'b'.repeat(40) }),
    error => error.code === 'STALE_MAIN');
});

test('card runtime is SDK-specific and project-bound', () => {
  const config = {
    ...identity, extra: { eas: { projectId: id } }, updates: { url: `https://u.expo.dev/${id}` },
    runtimeVersion: { policy: 'sdkVersion' }, sdkVersion: '58.0.0',
    android: { package: 'com.tnyx.tio' }, ios: { bundleIdentifier: 'com.tnyx.tio' },
  };
  assert.equal(requireCardConfig(config, identity), '58.0.0');
  assert.throws(() => requireCardConfig({ ...config, runtimeVersion: { policy: 'fingerprint' } }, identity),
    /SDK runtime/);
  assert.throws(() => requireCardConfig({ ...config, extra: { eas: { projectId: group } } }, identity),
    /Unexpected EAS project/);
});

test('a non-card first branch gets a fresh isolated first branch', () => {
  const inventory = [{ name: 'pr-preview', updates: [] }];
  assert.equal(selectCardBranch(inventory, () => branch), branch);
  assert.equal(selectCardBranch([{ name: branch, updates: [] }]), branch);
  assert.throws(() => selectCardBranch(inventory, () => 'pr-preview'), /Invalid new card branch/);
});

test('card branch cannot be routed to an installed native channel', () => {
  assert.doesNotThrow(() => assertUnrouted([{ updateBranches: [{ name: 'pr-preview' }] }], branch));
  assert.throws(() => assertUnrouted([{ updateBranches: [{ name: branch }] }], branch),
    /native channel/);
  assert.throws(() => assertUnrouted([{ name: 'incomplete' }], branch), /Incomplete/);
});

test('both latest first-branch updates must be clean SDK updates from the selected main', () => {
  const updates = ['android', 'ios'].map(platform => ({
    platform, id, group, runtime: { version: 'exposdk:58.0.0' },
    gitCommitHash: head, isGitWorkingTreeDirty: false,
  }));
  const inventory = [{ name: branch, updates }];
  assert.deepEqual(verifyCardLaunch(inventory, branch, '58.0.0', head).map(u => u.platform),
    ['android', 'ios']);
  assert.throws(() => verifyCardLaunch([{ name: 'pr-preview', updates }, ...inventory],
    branch, '58.0.0', head), /first/);
  assert.throws(() => verifyCardLaunch([{ name: branch, updates: [updates[0]] }],
    branch, '58.0.0', head), /ios/);
  assert.throws(() => verifyCardLaunch([{ name: branch, updates: [updates[0],
    { ...updates[1], gitCommitHash: 'b'.repeat(40) }] }], branch, '58.0.0', head), /source commit/);
});

test('Windows Metro asset paths remain confined to hash-only files',
  { skip: process.platform !== 'win32' }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'tnyx-card-assets-'));
    try {
      mkdirSync(join(dir, '_expo/static/js/ios'), { recursive: true });
      mkdirSync(join(dir, 'assets'));
      const bundle = '_expo/static/js/ios/entry-ab12.hbc';
      writeFileSync(join(dir, bundle), 'bundle');
      writeFileSync(join(dir, 'assets/ac47'), 'asset');
      const metadata = { bundler: 'metro', version: 0, fileMetadata: {
        ios: { bundle, assets: [{ path: 'assets\\ac47', ext: 'png' }] },
      } };
      const save = () => writeFileSync(join(dir, 'metadata.json'), JSON.stringify(metadata));
      save();
      verifyOtaBundle(dir, 'ios');
      metadata.fileMetadata.ios.assets[0].path = 'assets\\..\\outside';
      save();
      assert.throws(() => verifyOtaBundle(dir, 'ios'), /asset path/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

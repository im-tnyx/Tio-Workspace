import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyOtaBundle } from './verify-expo-ota-bundle.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const shaPattern = /^[0-9a-f]{40}$/;
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const cardBranch = /^expo-go-main(?:-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})?$/;

export function assertMainSource({ repository, event, ref, sha, head, remoteHead, origin, dirty }) {
  assert.equal(repository, 'im-tnyx/Tio-Workspace', 'Unexpected source repository');
  assert.equal(event, 'push', 'Expo Go card publication requires a main push');
  assert.equal(ref, 'refs/heads/main', 'Expo Go card publication requires main');
  assert.match(sha ?? '', shaPattern, 'Invalid event SHA');
  assert.equal(head, sha, 'Checkout differs from the main push');
  assert.equal(dirty, '', 'Expo Go card checkout is dirty');
  assert([
    'https://github.com/im-tnyx/Tio-Workspace',
    'git@github.com:im-tnyx/Tio-Workspace',
    'ssh://git@github.com/im-tnyx/Tio-Workspace',
  ].includes(origin?.replace(/\.git$/, '')), 'Unexpected origin');
  assert.match(remoteHead ?? '', shaPattern, 'Unable to verify remote main');
  if (remoteHead !== sha) {
    const error = new Error('A newer main push owns the Expo Go card');
    error.code = 'STALE_MAIN';
    throw error;
  }
  return head;
}

function verifyMainSource(latest = true) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  delete env.EXPO_TOKEN;
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  const git = (...args) => execFileSync('git', args, {
    cwd: root, env, encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const head = git('rev-parse', 'HEAD');
  const remote = latest
    ? git('ls-remote', '--refs', 'origin', 'refs/heads/main').split(/\s+/)
    : [head, 'refs/heads/main'];
  assert.equal(remote[1], 'refs/heads/main', 'Unexpected remote main ref');
  return assertMainSource({
    repository: process.env.GITHUB_REPOSITORY,
    event: process.env.GITHUB_EVENT_NAME,
    ref: process.env.GITHUB_REF,
    sha: process.env.GITHUB_SHA,
    head,
    remoteHead: remote[0],
    origin: git('remote', 'get-url', 'origin'),
    dirty: git('status', '--porcelain=v1', '--untracked-files=normal'),
  });
}

export function requireCardConfig(config, identity) {
  assert.match(identity.owner ?? '', /^[a-zA-Z0-9][a-zA-Z0-9-]*$/, 'Missing EXPO_OWNER');
  assert.match(identity.slug ?? '', /^[a-z0-9][a-z0-9-]*$/, 'Missing EXPO_SLUG');
  assert.match(identity.projectId ?? '', /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i,
    'Missing EAS_PROJECT_ID');
  assert.equal(config.owner, identity.owner, 'Unexpected Expo owner');
  assert.equal(config.slug, identity.slug, 'Unexpected Expo slug');
  assert.equal(config.extra?.eas?.projectId, identity.projectId, 'Unexpected EAS project');
  assert.equal(config.updates?.url, `https://u.expo.dev/${identity.projectId}`,
    'Unexpected update URL');
  assert.equal(config.android?.package, 'com.tnyx.tio', 'Unexpected Android application ID');
  assert.equal(config.ios?.bundleIdentifier, 'com.tnyx.tio', 'Unexpected iOS bundle ID');
  assert.equal(config.runtimeVersion?.policy, 'sdkVersion', 'Expected SDK runtime for Expo Go');
  assert(!config.ios?.runtimeVersion && !config.android?.runtimeVersion,
    'Platform runtime overrides are not allowed for the Expo Go card');
  assert.match(config.sdkVersion ?? '', /^\d+\.\d+\.\d+$/, 'Missing Expo SDK version');
  return config.sdkVersion;
}

function publicConfig() {
  const env = { ...process.env, TNYX_EXPO_GO_CARD: '1', EXPO_NO_DOTENV: '1' };
  delete env.EXPO_TOKEN;
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  const output = execFileSync(process.execPath,
    [join(root, 'node_modules/expo/bin/cli'), 'config', '--type', 'public', '--json'],
    { cwd: root, env, encoding: 'utf8', timeout: 30_000 });
  const config = JSON.parse(output);
  const sdkVersion = requireCardConfig(config, {
    owner: process.env.EXPO_OWNER,
    slug: process.env.EXPO_SLUG,
    projectId: process.env.EAS_PROJECT_ID,
  });
  return { config, sdkVersion };
}

export function selectCardBranch(branches, fresh = () => `expo-go-main-${randomUUID()}`) {
  assert(Array.isArray(branches) && branches.every(b => b && typeof b.name === 'string' &&
    Array.isArray(b.updates)), 'Invalid EAS branch inventory');
  if (cardBranch.test(branches[0]?.name ?? '')) return branches[0].name;
  const name = fresh();
  assert(cardBranch.test(name) && !branches.some(b => b.name === name), 'Invalid new card branch');
  return name;
}

export function assertUnrouted(channels, branch) {
  assert(cardBranch.test(branch), 'Invalid card branch');
  assert(Array.isArray(channels), 'Invalid EAS channel inventory');
  for (const channel of channels) {
    assert(Array.isArray(channel?.updateBranches), 'Incomplete EAS channel inventory');
    assert(!channel.updateBranches.some(b => b?.name === branch),
      'Expo Go card branch is routed to a native channel');
  }
}

export function verifyCardLaunch(branches, branch, sdkVersion, head) {
  assert(Array.isArray(branches) && branches[0]?.name === branch && cardBranch.test(branch),
    'Expo Go card does not select the SDK branch first');
  return ['android', 'ios'].map(platform => {
    const update = branches[0].updates?.find(u => String(u?.platform).toLowerCase() === platform);
    assert(uuidPattern.test(update?.id) && uuidPattern.test(update?.group),
      `Missing ${platform} update identity`);
    assert.equal(update.runtime?.version, `exposdk:${sdkVersion}`,
      `Wrong ${platform} Expo Go runtime`);
    assert.equal(update.gitCommitHash, head, `Wrong ${platform} source commit`);
    assert.equal(update.isGitWorkingTreeDirty, false, `Dirty ${platform} source`);
    return { platform, runtime: update.runtime.version, id: update.id, group: update.group };
  });
}

function requireArtifact(dir, head, sdkVersion, projectId) {
  verifyOtaBundle(dir, 'all');
  const source = JSON.parse(readFileSync(join(dir, 'source.json'), 'utf8'));
  assert.deepEqual(source, { head, sdkVersion, runtimeVersion: `exposdk:${sdkVersion}`, projectId },
    'Prepared bundle differs from the selected main source');
}

function easCli() {
  const eas = join(root, '.github/preview-eas-cli/node_modules/.bin/eas');
  assert(existsSync(eas), 'Pinned EAS CLI is not installed');
  return eas;
}

function easJson(args) {
  return JSON.parse(execFileSync(easCli(), args, {
    cwd: root, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'],
  }));
}

function branches() {
  return easJson(['branch:list', '--limit', '2', '--json', '--non-interactive']);
}

function channels() {
  const result = [];
  for (let offset = 0; offset < 400; offset += 25) {
    const page = easJson(['channel:list', '--limit', '25', '--offset', String(offset), '--json']);
    assert(Array.isArray(page?.currentPage), 'Invalid EAS channel page');
    result.push(...page.currentPage);
    if (page.currentPage.length < 25) return result;
  }
  throw new Error('EAS channel inventory exceeded the review bound');
}

function prepare(dir) {
  const head = verifyMainSource(false);
  const { config, sdkVersion } = publicConfig();
  assert(!existsSync(dir), 'Prepared bundle directory already exists');
  const result = spawnSync(process.execPath,
    [join(root, 'node_modules/expo/bin/cli'), 'export', '--platform', 'android',
      '--platform', 'ios', '--output-dir', dir],
    { cwd: root, env: { ...process.env, TNYX_EXPO_GO_CARD: '1', EXPO_NO_DOTENV: '1' },
      stdio: 'inherit', timeout: 600_000 });
  assert(!result.error && result.status === 0, 'Expo Go card export failed');
  verifyOtaBundle(dir, 'all');
  assert.equal(verifyMainSource(false), head, 'Checkout changed during card preparation');
  writeFileSync(join(dir, 'source.json'), JSON.stringify({ head, sdkVersion,
    runtimeVersion: `exposdk:${sdkVersion}`, projectId: config.extra.eas.projectId }) + '\n');
}

function sourcePreflight() {
  try {
    verifyMainSource();
    appendFileSync(process.env.GITHUB_OUTPUT, 'publish=true\n');
  } catch (error) {
    if (error.code !== 'STALE_MAIN') throw error;
    appendFileSync(process.env.GITHUB_OUTPUT, 'publish=false\n');
    appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      'Skipped an obsolete main push; a newer main revision owns the Expo Go card.\n');
  }
}

function publish(dir) {
  assert(process.env.EXPO_TOKEN, 'Missing EAS preview token');
  const head = verifyMainSource();
  const { config, sdkVersion } = publicConfig();
  requireArtifact(dir, head, sdkVersion, config.extra.eas.projectId);
  const before = branches();
  const branch = selectCardBranch(before);
  assertUnrouted(channels(), branch);
  let updates;
  try { updates = verifyCardLaunch(before, branch, sdkVersion, head); }
  catch { /* A missing or stale SDK update requires one publication. */ }
  verifyMainSource();
  if (!updates) {
    const result = spawnSync(easCli(), ['update', '--branch', branch, '--platform', 'all',
      '--environment', 'preview', '--non-interactive', '--skip-bundler', '--input-dir', dir,
      '--message', `Tnyx main ${head} Expo Go`],
    { cwd: root, env: { ...process.env, TNYX_EXPO_GO_CARD: '1', EXPO_NO_DOTENV: '1' },
      stdio: 'inherit' });
    assert(!result.error && result.status === 0,
      `Publication failed or was partial; inspect ${branch} before any retry`);
    try {
      updates = verifyCardLaunch(branches(), branch, sdkVersion, head);
      assertUnrouted(channels(), branch);
    } catch {
      throw new Error(`Publication may have succeeded but readback failed; inspect ${branch} before any retry`);
    }
  }
  verifyMainSource();
  const summary = ['### Tnyx Expo Go Projects card aligned with main', '',
    `Commit: \`${head}\`. Branch: \`${branch}\`. ${updates ? 'Both SDK updates verified.' : ''}`, '',
    '| Platform | Runtime | Update ID | Group ID |', '|---|---|---|---|',
    ...updates.map(u => `| ${u.platform} | ${u.runtime} | ${u.id} | ${u.group} |`), '',
    'Refresh or reopen Expo Go to load the main preview. Native builds and PR previews are separate.', '',
  ].join('\n');
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [operation, dir] = process.argv.slice(2);
    if (operation === 'source' && !dir) sourcePreflight();
    else if (operation === 'prepare' && dir) prepare(resolve(dir));
    else if (operation === 'publish' && dir) publish(resolve(dir));
    else throw new Error('Expected source, prepare <dir> or publish <dir>');
  } catch (error) {
    console.error('Expo Go main card: ' + error.message);
    process.exitCode = 1;
  }
}

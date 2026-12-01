import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { RECOVERY_PROJECT, createOfflineRecoveryJournal, inspectSessionResetEvidenceJournal,
  requireOfflineRecoveryJournal } from './offline-recovery-journal.mjs';
import { TEMP_AUTH_SESSION_RESET_PURPOSE } from './temp-auth-pilot-contract.mjs';

const linux = process.platform === 'linux';
const python = '/usr/bin/python3';
const sourceHash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const hotJournalMagic = Buffer.from('d9d505f920a163d7', 'hex');

function fixture(t, retention = true) {
  const previousTmpdir = process.env.TMPDIR;
  const inspectionTemporary = mkdtempSync(join(tmpdir(), 'session-reset-inspection-test-'));
  chmodSync(inspectionTemporary, 0o700);
  const directory = mkdtempSync(join(inspectionTemporary, 'source-'));
  chmodSync(directory, 0o700);
  process.env.TMPDIR = inspectionTemporary;
  t.after(() => {
    if (previousTmpdir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previousTmpdir;
    rmSync(inspectionTemporary, { recursive: true, force: true });
  });
  const runId = 'h4-' + randomUUID();
  const admission = { operator: 'node', wire: 'inert', authorizationDigest: 'a'.repeat(64) };
  const journal = createOfflineRecoveryJournal({ directory, projectRef: RECOVERY_PROJECT, runId,
    mode: 'standard', liveAdmission: admission });
  if (retention) {
    requireOfflineRecoveryJournal(journal).startSessionResetRetention({ version: 1,
      projectRef: RECOVERY_PROJECT, purpose: TEMP_AUTH_SESSION_RESET_PURPOSE, runId,
      baseHead: '1'.repeat(40), reviewedHead: '2'.repeat(40), mergedHead: '3'.repeat(40),
      runtimeDigest: '4'.repeat(64), tree: '5'.repeat(40), authorizationDigest: admission.authorizationDigest,
      wire: 'inert' });
  }
  journal.close();
  const path = join(directory, runId + '.sqlite');
  return { directory, runId, path, options: { directory, projectRef: RECOVERY_PROJECT, runId } };
}

function snapshotSource(path) {
  return { database: { sha256: sourceHash(path), size: lstatSync(path).size },
    rollback: existsSync(path + '-journal')
      ? { sha256: sourceHash(path + '-journal'), size: lstatSync(path + '-journal').size } : null };
}

function tempInspectionNames() {
  return readdirSync(tmpdir()).filter(name => name.startsWith('tio-retained-copy-')).sort();
}

// This opt-in belongs exclusively to the synthetic regression. Runtime code
// never reads this environment variable or accepts fixture-export operations.
function exportInterruptedCommitFixture(fixture, interrupted) {
  const requested = process.env.TIO_RETENTION_HOT_FIXTURE_DIRECTORY;
  if (requested === undefined) return;
  assert.ok(isAbsolute(requested), 'Synthetic export requires an absolute private directory');
  const destination = realpathSync(requested);
  const sourceRoot = fileURLToPath(new URL('../../', import.meta.url));
  const fromRepository = relative(resolve(sourceRoot), destination);
  assert.ok(fromRepository && (isAbsolute(fromRepository) || fromRepository === '..' || fromRepository.startsWith('..' + sep)),
    'Synthetic hot artifacts must remain outside the repository');
  const info = lstatSync(destination);
  assert.ok(info.isDirectory() && !info.isSymbolicLink() && info.uid === process.getuid() && (info.mode & 0o077) === 0,
    'Synthetic export directory must be private and owned by the test operator');
  const exported = join(destination, 'hot-interrupted-commit');
  mkdirSync(exported, { mode: 0o700 });
  const databaseName = fixture.runId + '.sqlite';
  const rollbackName = databaseName + '-journal';
  copyFileSync(fixture.path, join(exported, databaseName));
  copyFileSync(fixture.path + '-journal', join(exported, rollbackName));
  chmodSync(join(exported, databaseName), 0o600);
  chmodSync(join(exported, rollbackName), 0o600);
  assert.deepEqual(snapshotSource(join(exported, databaseName)), interrupted);
  const manifest = { runId: fixture.runId, projectRef: RECOVERY_PROJECT,
    originalDB: { file: databaseName, ...interrupted.database },
    sidecar: { file: rollbackName, ...interrupted.rollback },
    sourceArtifactHashes: interrupted, evidenceClass: 'OFFLINE_SYNTHETIC_INTERRUPTED_COMMIT',
    faultBoundary: 'SQLITE_COMMIT_AUTHORIZER' };
  writeFileSync(join(exported, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}

async function interruptedCommit(t, path) {
  const program = `
import sqlite3, sys, time
connection = sqlite3.connect(sys.argv[1], timeout=0, isolation_level=None)
connection.execute('PRAGMA journal_mode=DELETE')
connection.execute('PRAGMA synchronous=FULL')
connection.execute('PRAGMA cache_size=1')
connection.execute('PRAGMA cache_spill=ON')
connection.execute('BEGIN IMMEDIATE')
connection.execute('UPDATE journal SET payload=? WHERE id=1', ('x' * (700 * 1024),))
def authorizer(action, argument1, argument2, database, trigger):
    if action == sqlite3.SQLITE_TRANSACTION and argument1 == 'COMMIT':
        print('COMMIT_AUTHORIZER_ENTERED_AFTER_SPILL', flush=True)
        while True:
            time.sleep(0.05)
    return sqlite3.SQLITE_OK
connection.set_authorizer(authorizer)
connection.execute('COMMIT')
raise RuntimeError('Commit fault boundary was not entered')
`;
  const child = spawn(python, ['-I', '-S', '-c', program, path], {
    stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: '/usr/bin:/bin' }
  });
  const closed = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  });
  await new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Interrupted COMMIT child readiness deadline exceeded'));
    }, 10_000);
    const finish = error => {
      clearTimeout(timer);
      child.stdout.off('data', readOutput);
      child.off('error', failed);
      child.off('exit', exited);
      error ? reject(error) : resolve();
    };
    const failed = error => finish(error);
    const exited = () => finish(new Error('Interrupted COMMIT child exited before readiness: ' + stderr));
    const readOutput = chunk => {
      stdout += chunk.toString();
      if (stdout.length > 4096) return finish(new Error('Unexpected interrupted COMMIT child output'));
      if (stdout.includes('COMMIT_AUTHORIZER_ENTERED_AFTER_SPILL')) finish();
    };
    child.stdout.on('data', readOutput);
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(0, 4096); });
    child.once('error', failed);
    child.once('exit', exited);
  });
  return { child, closed };
}

test('inspection recovers actual interrupted COMMIT only in a private copy and preserves source bytes',
  { skip: !linux, timeout: 25_000 }, async t => {
    const f = fixture(t);
    const original = snapshotSource(f.path);
    const temporaryBefore = tempInspectionNames();
    const { child, closed } = await interruptedCommit(t, f.path);
    assert.equal(child.exitCode, null);
    assert.ok(existsSync(f.path + '-journal'));
    assert.ok(readFileSync(f.path + '-journal').subarray(0, 8).equals(hotJournalMagic),
      'Cache-spilled real SQLite transaction must have a nonzero rollback journal header');
    const activeSnapshot = snapshotSource(f.path);
    assert.throws(() => inspectSessionResetEvidenceJournal(f.options), /SOURCE_NOT_QUIESCENT/);
    assert.deepEqual(snapshotSource(f.path), activeSnapshot);

    // The child is inside execute(COMMIT), blocked by its transaction COMMIT
    // authorizer after SQLite has spilled dirty pages. No sidecar is fabricated.
    assert.equal(child.kill('SIGKILL'), true);
    const [, signal] = await closed;
    assert.equal(signal, 'SIGKILL');
    const interrupted = snapshotSource(f.path);
    assert.notEqual(interrupted.database.sha256, original.database.sha256,
      'The transaction must have spilled dirty pages into the original database');
    assert.ok(interrupted.rollback && interrupted.rollback.size > 512);
    const readonly = new DatabaseSync(f.path, { readOnly: true, allowExtension: false });
    try {
      assert.throws(() => readonly.prepare('SELECT payload FROM journal WHERE id=1').get(), /readonly|read-only/i,
        'The original read-only first query must reproduce SQLite hot-journal recovery failure');
    } finally { readonly.close(); }
    assert.deepEqual(snapshotSource(f.path), interrupted);
    exportInterruptedCommitFixture(f, interrupted);

    const result = inspectSessionResetEvidenceJournal(f.options);
    assert.equal(result.runId, f.runId);
    assert.equal(result.inspectionMethod, 'private-consistent-copy');
    assert.equal(result.status, 'RECOVERY_REQUIRED');
    assert.equal(result.evidenceStatus, 'INCOMPLETE');
    assert.equal(result.packet.records.length, 0);
    assert.equal(result.packet.header.runId, f.runId);
    assert.equal(result.journalSha256, interrupted.database.sha256);
    assert.deepEqual(result.sourceArtifactHashes, interrupted);
    assert.match(result.recoveredJournalSha256, /^[a-f0-9]{64}$/);
    assert.deepEqual(snapshotSource(f.path), interrupted,
      'Inspector must preserve both original database and required rollback sidecar bytes');
    assert.deepEqual(tempInspectionNames(), temporaryBefore);
  });

test('inspection preserves ordinary source bytes and removes its private copy on success',
  { skip: !linux }, t => {
    const f = fixture(t);
    const before = snapshotSource(f.path);
    const temporaryBefore = tempInspectionNames();
    const result = inspectSessionResetEvidenceJournal(f.options);
    assert.equal(result.inspectionMethod, 'private-consistent-copy');
    assert.equal(result.evidenceStatus, 'INCOMPLETE');
    assert.equal(result.packet.records.length, 0);
    assert.equal(result.journalSha256, before.database.sha256);
    assert.deepEqual(result.sourceArtifactHashes, before);
    assert.deepEqual(snapshotSource(f.path), before);
    assert.deepEqual(tempInspectionNames(), temporaryBefore);
  });

test('legacy journal inspection never upgrades evidence claims', { skip: !linux }, t => {
  const f = fixture(t, false);
  const before = snapshotSource(f.path);
  const result = inspectSessionResetEvidenceJournal(f.options);
  assert.equal(result.evidenceStatus, 'LEGACY_EVIDENCE_INSUFFICIENT');
  assert.equal(result.packet, null);
  assert.deepEqual(snapshotSource(f.path), before);
});

test('inspection removes private copy on corrupt copied journal validation error', { skip: !linux }, t => {
  const f = fixture(t);
  const db = new DatabaseSync(f.path);
  try { db.prepare('UPDATE journal SET digest=? WHERE id=1').run('0'.repeat(64)); }
  finally { db.close(); }
  const before = snapshotSource(f.path);
  const temporaryBefore = tempInspectionNames();
  assert.throws(() => inspectSessionResetEvidenceJournal(f.options), /CORRUPT|INVALID/);
  assert.deepEqual(snapshotSource(f.path), before);
  assert.deepEqual(tempInspectionNames(), temporaryBefore);
});

const unsafe = {
  'symlink database': f => {
    renameSync(f.path, f.path + '.target');
    symlinkSync(f.path + '.target', f.path);
  },
  'hardlinked database': f => linkSync(f.path, f.path + '.linked'),
  'oversized database': f => truncateSync(f.path, 1024 * 1024 + 1),
  'group-or-world-readable source permissions': f => chmodSync(f.path, 0o644),
  'symlink rollback sidecar': f => symlinkSync(f.path, f.path + '-journal'),
  'hardlinked rollback sidecar': f => linkSync(f.path, f.path + '-journal')
};
for (const [name, mutate] of Object.entries(unsafe)) {
  test('inspection rejects ' + name + ' before recovery', { skip: !linux }, t => {
    const f = fixture(t);
    mutate(f);
    const before = snapshotSource(f.path);
    const temporaryBefore = tempInspectionNames();
    assert.throws(() => inspectSessionResetEvidenceJournal(f.options), /UNSAFE|UNAVAILABLE|PERMISSION|SOURCE_/);
    assert.deepEqual(snapshotSource(f.path), before);
    assert.deepEqual(tempInspectionNames(), temporaryBefore);
  });
}

import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync, constants } from 'node:fs';
import { userInfo } from 'node:os';
import { types as utilTypes } from 'node:util';
import { validateSessionResetEvidencePacket } from './session-revocation-evidence.mjs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createOfflineRecoveryJournal, recoveryOptions, requireOfflineRecoveryJournal } from './offline-recovery-journal.mjs';
import { runTempAuthBypassRehearsal, runTempAuthLivePilot, runTempAuthNativeRejection } from './hosted-probe-runner.mjs';
import { readTempAuthRuntimeIdentity } from './temp-auth-launcher.mjs';
import { TEMP_AUTH_PROJECT, TEMP_AUTH_ORIGINAL_PURPOSE, TEMP_AUTH_REFRESH_PURPOSE,
  TEMP_AUTH_SESSION_RESET_PURPOSE, TEMP_AUTH_RESET_OBSERVATIONS, classifyTempAuthResetIdentity,
  classifyTempAuthBypassIdentity, isTempAuthBypassRehearsal, isTempAuthNativeRejection,
  tempAuthBypassRehearsalPlan, tempAuthRequestPlan } from './temp-auth-pilot-contract.mjs';
import { parseTempAuthResponseJson } from './temp-auth-response-json.mjs';
import { assertRunRequestNotAborted } from './run-request-budget.mjs';
import { useTempAuthOperatorKey, withTempAuthOperatorKeys } from './temp-auth-operator-credentials.mjs';
import { readAuthenticatedTempAuthBypassIdentity } from './temp-auth-hosted-transport.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const ownerTrustPath = '/etc/tio-workspace/temp-auth-live-trust.json';
const installationReceiptPath = '/etc/tio-workspace/temp-auth-install-receipt.json';
const installationAcknowledgementPath = '/etc/tio-workspace/temp-auth-install-ack.json';
const hash = value => createHash('sha256').update(value).digest('hex');
const sha40 = /^[a-f0-9]{40}$/;
const sha64 = /^[a-f0-9]{64}$/;
const uuidV4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const unsignedDecimal = /^(?:0|[1-9][0-9]*)$/;
const runIdPattern = /^h4-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const historical = new Set([
  '91e16b73cec9829e04cdac3cb0155b926f549737', '38f1f697dad9026c7d5a588376bddfe503a21477a7833c582c60575be943f6a4',
  '2e6e256e3c6a780fc7cbd8615aee6b8f6af81c5d', '932ab774e75280c9696fb793633d9ca16d705fb7',
  '6546741a8f0387530750b386b4636d29860c22c8dda61f60cf9f8895dac5f8f9',
  '6dd39aac198cbd0f83bafe50f1a21d66c95f6af8', '86f648a3726691aff6c9c99fb8c3c85514ce7b322326f20edb7a7381f59fbdc1',
  'b78fd38e51a886749fd983fd3efd3705fb6fa060', '0781a9e70840b686daaa34c4da733461214868f8',
  '8262d08316f6e367da39d92616a52ffd15e0fa74da42af21be38f3980a7c0979'
]);
const trustFields = ['ownerPublicKey', 'ownerKeySha256', 'operator', 'journalDirectory', 'baseHead',
  'reviewedHead', 'mergedHead', 'runtimeDigest', 'tree'];
const statementFields = ['projectRef', 'purpose', 'operator', 'runId', 'baseHead', 'reviewedHead', 'mergedHead',
  'runtimeDigest', 'tree', 'journalDirectoryDigest', 'issuedAt', 'expiresAt', 'preflightAt', 'preflightDigest',
  'publishableDigest', 'secretDigest'];
const evidenceStatementFields = [...statementFields, 'evidenceDigest'];
const installedStatementFields = [...statementFields, 'installationDigest'];
const installedEvidenceStatementFields = [...evidenceStatementFields, 'installationDigest'];
const identityFreshnessMs = 10_000;
const config = Object.freeze({
  disable_signup: true, external_email_magic_link_disabled: true, jwt_exp: 300,
  hook_custom_access_token_enabled: true, hook_send_email_enabled: true,
  hook_custom_access_token_uri: 'pg-functions://postgres/private_auth/custom_access_token_hook',
  hook_send_email_uri: 'pg-functions://postgres/private_auth/send_email_hook'
});
const liveRuns = new WeakMap();
const fail = code => new Error('TEMP_AUTH_LIVE_' + code);

// Each store owns its capability namespace. Only this module's private store
// is connected to the native adapter.
export function createTempAuthDispatchReceiptStore() {
  const receipts = new WeakMap();
  return Object.freeze({
    issue(entry) {
      const receipt = Object.freeze(Object.create(null));
      receipts.set(receipt, entry);
      return receipt;
    },
    consume(receipt) {
      const entry = receipts.get(receipt);
      if (!entry) throw fail('BLOCKED');
      receipts.delete(receipt);
      return entry;
    }
  });
}

const dispatchReceipts = createTempAuthDispatchReceiptStore();
const evidenceReceipts = createTempAuthDispatchReceiptStore();

function exact(raw, fields) {
  const record = recoveryOptions(raw, fields);
  if (Object.keys(record).length !== fields.length) throw fail('SCHEMA_MISMATCH');
  return record;
}

function utc(value) {
  if (typeof value !== 'string') throw fail('INVALID_UTC');
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== value) throw fail('INVALID_UTC');
  return time;
}

export function tempAuthLivePayload(rawStatement) {
  const fields = payloadFields(rawStatement);
  const statement = exact(rawStatement, fields);
  if (fields.some(key => typeof statement[key] !== 'string' || statement[key].length > 128)) throw fail('SCHEMA_MISMATCH');
  return Buffer.from(JSON.stringify(fields.map(key => statement[key])));
}

function payloadFields(raw) {
  const evidence = raw && Object.hasOwn(raw, 'evidenceDigest');
  const installed = raw && Object.hasOwn(raw, 'installationDigest');
  return installed ? (evidence ? installedEvidenceStatementFields : installedStatementFields)
    : (evidence ? evidenceStatementFields : statementFields);
}
export function tempAuthPreflightDigest(raw) {
  const keys = ['projectRef', 'observedAt', 'catalogEvidenceDigest', 'authConfig'];
  const preflight = exact(raw, keys);
  const settings = exact(preflight.authConfig, Object.keys(config));
  if (preflight.projectRef !== TEMP_AUTH_PROJECT || !sha64.test(preflight.catalogEvidenceDigest) ||
      Object.keys(config).some(key => settings[key] !== config[key])) throw fail('PREFLIGHT_MISMATCH');
  utc(preflight.observedAt);
  return hash(JSON.stringify([preflight.projectRef, preflight.observedAt, preflight.catalogEvidenceDigest,
    Object.keys(config).map(key => settings[key])]));
}

export function verifyTempAuthLiveAuthorization(raw, rawTrust, observed, now, requiredInstallationDigest = null) {
  return verifyAuthorization(raw, rawTrust, observed, now, false, requiredInstallationDigest);
}

/**
 * Accept a retained local attestation only against separately established owner
 * trust and runtime provenance. Artifact-contained trust is an input to inspect,
 * never an implicit trust anchor. This function grants no live capability.
 */
export function verifySessionResetRetainedAuthorization(rawOptions) {
  const optionFields = ['inspection', 'envelope', 'trustedTrust',
    'trustedOwnerKeySha256', 'trustedExecution', 'expectedWire'];
  const options = exact(rawOptions, Object.hasOwn(rawOptions ?? {}, 'trustedInstallationDigest')
    ? [...optionFields, 'trustedInstallationDigest'] : optionFields);
  const rawInspection = options.inspection;
  if (!rawInspection || typeof rawInspection !== 'object' || utilTypes.isProxy(rawInspection) ||
      Array.isArray(rawInspection)) throw fail('RETAINED_INSPECTION');
  // Inspection metadata can include source-copy hashes. Reject accessors and
  // proxies while allowing that read-only inspector to add provenance fields.
  const inspection = recoveryOptions(rawInspection, Object.getOwnPropertyNames(rawInspection));
  if (inspection.status !== 'CLEANUP_VERIFIED_SUCCESS' ||
      inspection.evidenceStatus !== 'COMPLETE_RUNTIME_ATTESTATION' ||
      !sha64.test(inspection.journalSha256) || !['hosted', 'inert'].includes(options.expectedWire) ||
      typeof options.trustedOwnerKeySha256 !== 'string' || !sha64.test(options.trustedOwnerKeySha256)) {
    throw fail('RETAINED_INSPECTION');
  }
  const packet = exact(inspection.packet, ['header', 'records', 'journal']);
  const consistency = validateSessionResetEvidencePacket(packet);
  const { header, records, journal } = packet;
  const envelope = exact(options.envelope, ['statement', 'signature', 'preflight']);
  const statement = exact(envelope.statement, payloadFields(envelope.statement));
  const pinned = Object.hasOwn(options, 'trustedInstallationDigest');
  const bound = Object.hasOwn(statement, 'installationDigest');
  if (!Object.hasOwn(statement, 'evidenceDigest') || pinned !== bound ||
      (pinned && (!sha64.test(options.trustedInstallationDigest) ||
        options.trustedInstallationDigest !== statement.installationDigest))) {
    throw fail('RETAINED_AUTHORIZATION_SCOPE');
  }
  const trust = exact(options.trustedTrust, trustFields);
  const execution = exact(options.trustedExecution, ['operator', 'head', 'digest',
    'reviewedTree', 'mergedTree', 'mergeParent']);
  if (typeof trust.ownerPublicKey !== 'string' || trust.ownerPublicKey.length > 256) {
    throw fail('RETAINED_TRUST_ANCHOR');
  }
  const key = createPublicKey(trust.ownerPublicKey);
  const ownerKeySha256 = hash(key.export({ format: 'der', type: 'spki' }));
  if (key.asymmetricKeyType !== 'ed25519' || ownerKeySha256 !== options.trustedOwnerKeySha256 ||
      trust.ownerKeySha256 !== options.trustedOwnerKeySha256 ||
      header.wire !== options.expectedWire || journal.liveAdmission.wire !== options.expectedWire ||
      inspection.runId !== header.runId || statement.purpose !== TEMP_AUTH_SESSION_RESET_PURPOSE ||
      ['projectRef', 'purpose', 'runId', 'baseHead', 'reviewedHead', 'mergedHead', 'runtimeDigest', 'tree']
        .some(field => header[field] !== statement[field]) ||
      journal.liveAdmission.operator !== statement.operator || statement.operator !== trust.operator ||
      header.authorizationDigest !== hash(tempAuthLivePayload(statement)) ||
      journal.liveAdmission.authorizationDigest !== header.authorizationDigest) {
    throw fail('RETAINED_AUTHORIZATION_SCOPE');
  }
  // All retained execution boundaries must fit the original signed window.
  // Current wall-clock time is intentionally irrelevant to offline acceptance.
  const times = journal.attempts.flatMap(attempt => [attempt.reservedAt, attempt.dispatchedAt]);
  for (const record of records) {
    times.push(record.recordedAt);
    if (record.kind === 'management') times.push(record.details.startedAt, record.details.receivedAt);
  }
  for (const entry of journal.sessionResetEvidence) times.push(entry.startedAt, entry.completedAt);
  for (const entry of journal.sessionResetRejections) times.push(entry.at);
  if (times.some(time => !Number.isSafeInteger(time) || time <= 0)) throw fail('RETAINED_EXECUTION_TIME');
  const firstExecutionAt = Math.min(...times);
  const lastExecutionAt = Math.max(...times);
  const verified = verifyTempAuthLiveAuthorization(envelope, trust, execution, firstExecutionAt);
  verifyTempAuthLiveAuthorization(envelope, trust, execution, lastExecutionAt);
  if (verified.authorizationDigest !== header.authorizationDigest || !verified.independentEvidence) {
    throw fail('RETAINED_AUTHORIZATION_SCOPE');
  }
  return Object.freeze({ status: 'SIGNED_RUNTIME_ATTESTATION_VERIFIED', authority: 'runtime-attested',
    runId: header.runId, wire: options.expectedWire, ownerKeySha256, authorizationDigest: verified.authorizationDigest,
    packetDigest: consistency.packetDigest, firstExecutionAt, lastExecutionAt });
}

function verifyAuthorization(raw, rawTrust, observed, now, allowInertBypass, requiredInstallationDigest) {
  const trust = exact(rawTrust, trustFields);
  const { statement: rawStatement, signature, preflight } = exact(raw, ['statement', 'signature', 'preflight']);
  const payload = tempAuthLivePayload(rawStatement);
  const s = exact(rawStatement, payloadFields(rawStatement));
  const independentEvidence = Object.hasOwn(s, 'evidenceDigest');
  const installed = Object.hasOwn(s, 'installationDigest');
  const requiredDigests = [s.publishableDigest, s.secretDigest];
  if (independentEvidence) requiredDigests.push(s.evidenceDigest);
  const issued = utc(s.issuedAt);
  const expiresAt = utc(s.expiresAt);
  const observedAt = utc(s.preflightAt);
  if (s.projectRef !== TEMP_AUTH_PROJECT ||
      !(independentEvidence ? isTempAuthNativeRejection(s.purpose) || s.purpose === TEMP_AUTH_SESSION_RESET_PURPOSE :
        [TEMP_AUTH_ORIGINAL_PURPOSE, TEMP_AUTH_REFRESH_PURPOSE].includes(s.purpose) ||
        (allowInertBypass && isTempAuthBypassRehearsal(s.purpose))) ||
      !runIdPattern.test(s.runId) || !/^[A-Za-z0-9_.-]{1,80}$/.test(s.operator) ||
      s.operator !== trust.operator || s.operator !== observed.operator ||
      ![s.reviewedHead, s.mergedHead, s.baseHead, s.tree].every(value => sha40.test(value)) ||
      ![s.runtimeDigest, ...requiredDigests, ...(installed ? [s.installationDigest] : [])]
        .every(value => sha64.test(value)) ||
      (requiredInstallationDigest !== null &&
        (!installed || s.installationDigest !== requiredInstallationDigest)) ||
      [s.reviewedHead, s.mergedHead, s.runtimeDigest].some(value => historical.has(value)) ||
      s.reviewedHead === s.mergedHead || new Set(requiredDigests).size !== requiredDigests.length ||
      ['baseHead', 'reviewedHead', 'mergedHead', 'runtimeDigest', 'tree'].some(field => s[field] !== trust[field]) ||
      s.mergedHead !== observed.head || s.tree !== observed.reviewedTree || s.tree !== observed.mergedTree ||
      s.baseHead !== observed.mergeParent || s.runtimeDigest !== observed.digest ||
      s.journalDirectoryDigest !== hash(trust.journalDirectory) ||
      !Number.isSafeInteger(now) || observedAt > issued || issued > now || expiresAt <= now ||
      expiresAt - issued > 15 * 60_000 || now - observedAt >= 5 * 60_000 ||
      s.preflightAt !== preflight.observedAt || s.preflightDigest !== tempAuthPreflightDigest(preflight) ||
      typeof signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(signature) ||
      typeof trust.ownerPublicKey !== 'string' || trust.ownerPublicKey.length > 256) throw fail('AUTHORIZATION_SCOPE');
  const key = createPublicKey(trust.ownerPublicKey);
  const signed = Buffer.from(signature, 'base64url');
  if (key.asymmetricKeyType !== 'ed25519' || hash(key.export({ format: 'der', type: 'spki' })) !== trust.ownerKeySha256 ||
      signed.toString('base64url') !== signature || !verify(null, payload, key, signed)) throw fail('OWNER_SIGNATURE');
  return Object.freeze({ runId: s.runId, purpose: s.purpose, operator: s.operator,
    expiresAt: Math.min(expiresAt, observedAt + 5 * 60_000),
    authorizationDigest: hash(payload), independentEvidence,
    installationDigest: installed ? s.installationDigest : null,
    bindings: Object.freeze({ publishable: s.publishableDigest, secret: s.secretDigest,
      ...(independentEvidence ? { evidence: s.evidenceDigest } : {}) }) });
}

function currentExecution(trust) {
  const git = (...args) => execFileSync('git', ['-C', root, '--no-replace-objects', '--no-optional-locks', ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 5_000
  }).trim();
  if (![trust.baseHead, trust.mergedHead, trust.reviewedHead].every(value => typeof value === 'string' && sha40.test(value)) ||
      git('status', '--porcelain=v1', '--untracked-files=all') !== '') throw fail('REVIEW_CHECKOUT_REQUIRED');
  const { runtimeHead: head, runtimeDigest: digest } = readTempAuthRuntimeIdentity();
  const mergedTree = git('rev-parse', trust.mergedHead + '^{tree}');
  const reviewedTree = git('rev-parse', trust.reviewedHead + '^{tree}');
  const mergeParent = git('show', '-s', '--format=%P', trust.mergedHead);
  if (git('merge-base', trust.baseHead, trust.reviewedHead) !== trust.baseHead) throw fail('REVIEW_BASE_MISMATCH');
  return { head, digest, mergedTree, reviewedTree, mergeParent, operator: userInfo().username };
}

// The independent owner trust document is supplied through the operator's
// private local custody channel, separately from the run envelope.
function readLocalDocument(path, ownerUid, forbiddenMode) {
  if (process.platform !== 'linux' || realpathSync.native(path) !== path) throw fail('PRIVATE_INPUT_REQUIRED');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const bytes = Buffer.alloc(8193);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== ownerUid || stat.nlink !== 1 ||
        (stat.mode & forbiddenMode) !== 0 || stat.size > 8192) throw fail('PRIVATE_INPUT_REQUIRED');
    let read = 0;
    while (read < bytes.length) {
      const count = readSync(fd, bytes, read, bytes.length - read, null);
      if (count === 0) break;
      read += count;
    }
    if (read !== stat.size) throw fail('PRIVATE_INPUT_CHANGED');
    return parseTempAuthResponseJson(bytes.subarray(0, read));
  } finally {
    bytes.fill(0);
    closeSync(fd);
  }
}

function canonicalInstallationArray(bytes, tag) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > 2048) throw fail('INSTALLATION_INCOMPLETE');
  let fields;
  try { fields = JSON.parse(bytes.toString('utf8')); } catch { throw fail('INSTALLATION_INCOMPLETE'); }
  if (!Array.isArray(fields) || fields.length !== 16 || fields[0] !== tag ||
      fields.some(value => typeof value !== 'string' || value.length > 256) ||
      !Buffer.from(JSON.stringify(fields)).equals(bytes)) throw fail('INSTALLATION_INCOMPLETE');
  return fields;
}

/** Checks canonical public installation evidence; it does not grant LIVE capability. */
export function verifyTempAuthTrustInstallation(trustBytes, receiptBytes, acknowledgementBytes, rawIdentity) {
  if (!Buffer.isBuffer(trustBytes) || trustBytes.length === 0 || trustBytes.length > 8192) {
    throw fail('INSTALLATION_INCOMPLETE');
  }
  const trust = exact(parseTempAuthResponseJson(trustBytes), trustFields);
  const identity = exact(rawIdentity, ['dev', 'ino']);
  if (!unsignedDecimal.test(identity.dev) || !unsignedDecimal.test(identity.ino) ||
      !sha64.test(trust.ownerKeySha256) || !sha64.test(trust.runtimeDigest) ||
      ![trust.baseHead, trust.reviewedHead, trust.mergedHead, trust.tree].every(value => sha40.test(value)) ||
      typeof trust.ownerPublicKey !== 'string' || trust.ownerPublicKey.length > 256 ||
      typeof trust.journalDirectory !== 'string' || !trust.journalDirectory.startsWith('/') ||
      typeof trust.operator !== 'string' || !/^[A-Za-z0-9_.-]{1,80}$/.test(trust.operator)) {
    throw fail('INSTALLATION_INCOMPLETE');
  }
  let ownerKey;
  try { ownerKey = createPublicKey(trust.ownerPublicKey); } catch { throw fail('INSTALLATION_INCOMPLETE'); }
  if (ownerKey.asymmetricKeyType !== 'ed25519' ||
      hash(ownerKey.export({ format: 'der', type: 'spki' })) !== trust.ownerKeySha256) {
    throw fail('INSTALLATION_INCOMPLETE');
  }
  const receipt = canonicalInstallationArray(receiptBytes, 'tio-temp-trust-receipt-v2');
  const acknowledgement = canonicalInstallationArray(acknowledgementBytes, 'tio-temp-trust-install-v2');
  const trustSha256 = hash(trustBytes);
  const tail = [TEMP_AUTH_PROJECT, trust.ownerKeySha256, trust.operator, trust.journalDirectory,
    trust.baseHead, trust.reviewedHead, trust.mergedHead, trust.tree, trust.runtimeDigest];
  if (!uuidV4.test(receipt[1]) || !uuidV4.test(acknowledgement[2]) ||
      ![receipt[2], receipt[3], receipt[4], acknowledgement[3], acknowledgement[4]].every(value => sha64.test(value)) ||
      ![receipt[5], receipt[6], acknowledgement[5], acknowledgement[6]].every(value => unsignedDecimal.test(value)) ||
      receipt[2] !== trustSha256 || receipt[5] !== identity.dev || receipt[6] !== identity.ino ||
      receipt.slice(7).some((value, index) => value !== tail[index]) ||
      acknowledgement[1] !== receipt[1] || acknowledgement[3] !== trustSha256 ||
      acknowledgement[4] !== hash(receiptBytes) ||
      acknowledgement[5] !== identity.dev || acknowledgement[6] !== identity.ino ||
      acknowledgement.slice(7).some((value, index) => value !== tail[index])) {
    throw fail('INSTALLATION_INCOMPLETE');
  }
  return Object.freeze({ trust, installationDigest: hash(acknowledgementBytes),
    transactionId: receipt[1], receiptDigest: hash(receiptBytes) });
}

function readPinnedRootFile(path, maxBytes) {
  if (realpathSync.native(path) !== path) throw fail('INSTALLATION_INCOMPLETE');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const bytes = Buffer.alloc(maxBytes + 1);
  try {
    const before = fstatSync(fd, { bigint: true });
    if (!before.isFile() || before.uid !== 0n || before.gid !== 0n || before.nlink !== 1n ||
        (before.mode & 0o777n) !== 0o644n || before.size < 1n || before.size > BigInt(maxBytes)) {
      throw fail('INSTALLATION_INCOMPLETE');
    }
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (count === 0) break;
      length += count;
    }
    const after = fstatSync(fd, { bigint: true });
    if (BigInt(length) !== before.size || before.dev !== after.dev || before.ino !== after.ino ||
        before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
      throw fail('INSTALLATION_INCOMPLETE');
    }
    return { bytes: Buffer.from(bytes.subarray(0, length)), identity: {
      dev: before.dev.toString(), ino: before.ino.toString() } };
  } finally {
    bytes.fill(0);
    closeSync(fd);
  }
}

function readOwnerTrust() {
  for (let path = dirname(ownerTrustPath); ; path = dirname(path)) {
    const stat = lstatSync(path);
    if (!stat.isDirectory() || stat.uid !== 0 || (stat.mode & 0o022) !== 0) throw fail('INDEPENDENT_TRUST_REQUIRED');
    if (dirname(path) === path) break;
  }
  const expected = ['temp-auth-install-ack.json', 'temp-auth-install-receipt.json',
    'temp-auth-live-trust.json'];
  if (JSON.stringify(readdirSync(dirname(ownerTrustPath)).sort()) !== JSON.stringify(expected)) {
    throw fail('INSTALLATION_INCOMPLETE');
  }
  const trustFile = readPinnedRootFile(ownerTrustPath, 8192);
  const receiptFile = readPinnedRootFile(installationReceiptPath, 2048);
  const acknowledgementFile = readPinnedRootFile(installationAcknowledgementPath, 2048);
  const installation = verifyTempAuthTrustInstallation(trustFile.bytes, receiptFile.bytes,
    acknowledgementFile.bytes, trustFile.identity);
  if (JSON.stringify(readdirSync(dirname(ownerTrustPath)).sort()) !== JSON.stringify(expected)) {
    throw fail('INSTALLATION_INCOMPLETE');
  }
  return installation;
}

function assertFresh(run) {
  if (Date.now() >= run.expiresAt || performance.now() >= run.monotonicExpiresAt) throw fail('DEADLINE');
  if (run.installationDigest !== null &&
      run.readInstallation().installationDigest !== run.installationDigest) throw fail('INSTALLATION_CHANGED');
  const observed = run.readExecution();
  if (observed.head !== run.trust.mergedHead || observed.digest !== run.trust.runtimeDigest ||
      observed.mergedTree !== run.trust.tree || observed.reviewedTree !== run.trust.tree ||
      observed.mergeParent !== run.trust.baseHead || observed.operator !== run.operator) throw fail('RUNTIME_CHANGED');
  if (Date.now() >= run.expiresAt || performance.now() >= run.monotonicExpiresAt) throw fail('DEADLINE');
}

export function inspectTempAuthLiveRun(capability) {
  const run = liveRuns.get(capability);
  if (!run) throw fail('BLOCKED');
  return Object.freeze({ journal: run.journal, purpose: run.purpose,
    expiresAt: run.expiresAt, monotonicExpiresAt: run.monotonicExpiresAt,
    fixtureFault: run.fixtureFault });
}

function checkDispatch(run, ordinal, seed, method, url, bearer) {
  assertFresh(run);
  const journal = requireOfflineRecoveryJournal(run.journal);
  const state = journal.state;
  const attempt = state.attempts[ordinal - 1];
  const admission = state.liveAdmission;
  if (isTempAuthNativeRejection(run.purpose) && run.independentEvidence) {
    const { userId, email } = rejectionIdentity(run);
    const [route] = tempAuthBypassRehearsalPlan(run.purpose, seed);
    if (ordinal !== 1 || seed.userId !== userId || seed.email !== email ||
        method !== route.method || url !== route.url || admission?.operator !== run.operator ||
        admission.authorizationDigest !== run.authorizationDigest ||
        admission.wire !== (run.fixtureFault === null ? 'hosted' : 'inert') ||
        state.recovery || state.terminal || state.attempts.length !== 1 ||
        attempt?.kind !== 'auth_effect' || attempt.category !== 'probe' ||
        attempt.resourceKey !== hash('auth:native-rejection:' + run.purpose + ':' + email) ||
        state.obligations.get(attempt.resourceKey) !== 'auth' ||
        attempt.dispatchedAt === null || attempt.outcome !== 'pending' ||
        state.bypassEvidence.get('before')?.outcome !== 'identity_absent' ||
        !Number.isFinite(run.beforeExpiresAt) || performance.now() >= run.beforeExpiresAt) throw fail('DISPATCH_SCOPE');
    return;
  }
  const plan = tempAuthRequestPlan(seed.userId, run.purpose);
  const route = plan[ordinal - 1];
  const key = hash('auth:user:' + seed.userId);
  const ownedSeed = state.seeds.get(key);
  const reset = run.purpose === TEMP_AUTH_SESSION_RESET_PURPOSE;
  const kind = (reset
    ? ['read', 'seed_create', 'read', 'auth_effect', 'read', 'auth_effect', 'read', 'read', 'auth_delete', 'read']
    : run.purpose === TEMP_AUTH_REFRESH_PURPOSE
    ? ['read', 'seed_create', 'read', 'auth_effect', 'auth_effect', 'read', 'auth_effect', 'auth_delete', 'read']
    : ['read', 'seed_create', 'read', 'auth_effect', 'read', 'auth_effect', 'auth_delete', 'read'])[ordinal - 1];
  if (admission?.operator !== run.operator || admission.authorizationDigest !== run.authorizationDigest ||
      admission.wire !== (run.fixtureFault === null ? 'hosted' : 'inert') ||
      !route || route.method !== method || route.url !== url || !ownedSeed || ownedSeed.operation !== seed.operationHash ||
      state.recovery || state.terminal || state.attempts.length !== ordinal ||
      attempt?.kind !== kind || attempt.dispatchedAt === null || attempt.outcome !== 'pending' ||
      ((ordinal === 2 || ordinal === plan.length - 1) && (attempt.resourceKey !== key ||
        attempt.operationHash !== seed.operationHash))) throw fail('DISPATCH_SCOPE');
  if (reset && (
      state.sessionResetEvidence.get('before_create')?.seedKey !== key ||
      state.sessionResetEvidence.get('before_create')?.outcome !== 'matched' ||
      (ordinal <= 2 && performance.now() >= run.beforeCreateExpiry) ||
      (ordinal >= 4 && !ownedSeed.verified) ||
      (ordinal >= 6 && state.sessionResetEvidence.get('before_reset')?.outcome !== 'matched') ||
      (ordinal === 6 && (attempt.resourceKey !== key || performance.now() >= run.beforeResetExpiry ||
        !resetSessionIsCurrent(run.resetSession) || state.attempts[4]?.httpStatus !== 200)) ||
      ([7, 8].includes(ordinal) && (!resetSessionIsCurrent(run.resetSession) ||
        typeof bearer !== 'string' || hash(bearer) !== run.resetSession.tokenDigest || state.attempts[5]?.httpStatus !== 200)) ||
      (ordinal >= 8 && (!state.sessionResetRejections.has(7) || state.attempts[6]?.httpStatus !== 403)) ||
      (ordinal >= 9 && (!state.sessionResetRejections.has(8) || state.attempts[7]?.httpStatus !== 403)))) {
    throw fail('RESET_DISPATCH_SCOPE');
  }
}

function resetSessionIsCurrent(session) {
  return session && Date.now() < session.expiresAt && performance.now() < session.monotonicExpiresAt;
}

export async function observeTempAuthResetIdentity(capability, phase, seed, session, signal) {
  const run = liveRuns.get(capability);
  if (run?.purpose !== TEMP_AUTH_SESSION_RESET_PURPOSE || !Object.hasOwn(TEMP_AUTH_RESET_OBSERVATIONS, phase)) {
    throw fail('BLOCKED');
  }
  const journal = requireOfflineRecoveryJournal(run.journal);
  const seedKey = hash('auth:user:' + seed.userId);
  const owned = journal.state.seeds.get(seedKey);
  if (!owned || owned.operation !== seed.operationHash ||
      (phase !== 'before_create' && (!owned.verified || !session ||
        (run.resetSession && session !== run.resetSession)))) throw fail('RESET_EVIDENCE_SCOPE');
  const sessionKey = session ? hash('auth:session:' + session.id) : null;
  const check = () => {
    if (liveRuns.get(capability) !== run) throw fail('BLOCKED');
    assertRunRequestNotAborted(signal);
    assertFresh(run);
    assertRunRequestNotAborted(signal);
  };
  check();
  const scope = Object.freeze({ projectRef: TEMP_AUTH_PROJECT, purpose: run.purpose, runId: run.runId,
    email: seed.email, userId: seed.userId, phase, nonce: randomUUID(), sessionId: session?.id ?? null });
  const startedAt = Date.now();
  const startedMonotonic = performance.now();
  journal.recordSessionResetEvidence(phase, startedAt, 'pending', seedKey, sessionKey);
  let digest = null;
  try {
    const result = run.fixtureFault === null
      ? await readAuthenticatedTempAuthBypassIdentity(evidenceReceipts.issue({ run, scope, startedAt, signal, check }))
      : observeFixtureResetIdentity(scope, startedAt, run.fixtureFault, observation =>
        journal.recordSessionResetRetention(observation));
    check();
    if (performance.now() - startedMonotonic >= identityFreshnessMs ||
        (session && phase !== 'after_delete' && !resetSessionIsCurrent(session))) throw fail('EVIDENCE_DEADLINE');
    digest = hash(JSON.stringify([scope, startedAt, result]));
    if (phase === 'before_create') run.beforeCreateExpiry = startedMonotonic + identityFreshnessMs;
    if (phase === 'before_reset') {
      run.beforeResetExpiry = startedMonotonic + identityFreshnessMs;
      run.resetSession = session;
    }
  } finally {
    journal.recordSessionResetEvidence(phase, Date.now(), digest ? 'matched' : 'unproven', seedKey, sessionKey, digest);
  }
}

function observeFixtureResetIdentity(scope, startedAt, fault, retain) {
  const exactUser = ['before_reset', 'after_reset'].includes(scope.phase);
  const exactSession = scope.phase === 'before_reset';
  const otherSession = scope.phase === 'after_reset' && fault === 'reset-surviving-session';
  const row = { ...scope, authoritative: true, observedAt: startedAt, users: Number(exactUser), exactUser,
    foreignUser: false, sessions: exactSession || otherSession, exactSession, otherSession };
  const bytes = Buffer.from(JSON.stringify([row]));
  try {
    const receivedAt = Date.now();
    const result = classifyTempAuthResetIdentity(bytes, scope, startedAt, receivedAt);
    retain?.({ version: 1, kind: 'management', ordinal: TEMP_AUTH_RESET_OBSERVATIONS[scope.phase], recordedAt: receivedAt,
      details: { scope, startedAt, receivedAt, row, result, observationDigest: hash(JSON.stringify([scope, startedAt, result])) } });
    return result;
  }
  finally { bytes.fill(0); }
}

function rejectionIdentity(run) {
  const userId = run.runId.slice(3);
  return { projectRef: TEMP_AUTH_PROJECT, purpose: run.purpose, runId: run.runId, userId,
    email: 'tio-test-h5-' + userId + '@proof.invalid' };
}

export async function observeTempAuthBypassIdentity(capability, phase, signal) {
  const run = liveRuns.get(capability);
  if (!run?.independentEvidence) throw fail('BLOCKED');
  const check = () => {
    if (liveRuns.get(capability) !== run) throw fail('BLOCKED');
    assertRunRequestNotAborted(signal);
    assertFresh(run);
    assertRunRequestNotAborted(signal);
  };
  check();
  const durable = requireOfflineRecoveryJournal(run.journal);
  const scope = Object.freeze({ ...rejectionIdentity(run), phase, nonce: randomUUID() });
  const startedAt = Date.now();
  const startedMonotonic = performance.now();
  durable.recordBypassEvidence(phase, startedAt, 'pending');
  let outcome = 'unproven';
  let observation = null;
  try {
    const result = run.fixtureFault === null
      ? await readAuthenticatedTempAuthBypassIdentity(evidenceReceipts.issue({ run, scope, startedAt, signal, check }))
      : observeFixtureIdentity(scope, startedAt, run.fixtureFault);
    check();
    if (performance.now() - startedMonotonic >= identityFreshnessMs) throw fail('EVIDENCE_DEADLINE');
    observation = result;
    outcome = result.users === 0 && !result.foreignUser && !result.sessions ? 'identity_absent' : 'identity_present';
    if (phase === 'before' && outcome === 'identity_absent') run.beforeExpiresAt = startedMonotonic + identityFreshnessMs;
    return outcome === 'identity_absent';
  } finally {
    durable.recordBypassEvidence(phase, Date.now(), outcome, observation);
  }
}

export function consumeTempAuthBypassEvidenceDispatch(receipt) {
  const { run, scope, startedAt, signal, check } = evidenceReceipts.consume(receipt);
  check();
  return { scope, startedAt, signal, expiresAt: run.expiresAt, monotonicExpiresAt: run.monotonicExpiresAt,
    check, retain: run.purpose === TEMP_AUTH_SESSION_RESET_PURPOSE
      ? record => requireOfflineRecoveryJournal(run.journal).recordSessionResetRetention(record) : null,
    withKey: operation => useTempAuthOperatorKey(run.keyLease, 'evidence', operation) };
}

function observeFixtureIdentity(scope, startedAt, fault) {
  const row = { ...scope, authoritative: true, observedAt: startedAt, users: 0, foreignUser: false, sessions: false };
  if (scope.phase === 'before') {
    if (fault === 'wrong-project') row.projectRef = 'offline-other';
    if (fault === 'wrong-purpose') row.purpose = 'offline-other';
    if (fault === 'wrong-run') row.runId = 'offline-other';
    if (fault === 'wrong-identity') row.email = 'other@proof.invalid';
    if (fault === 'forged-evidence') row.authoritative = false;
    if (fault === 'stale') row.observedAt -= 1;
    if (fault === 'preexisting') row.users = 1;
  } else {
    if (fault === 'replay-evidence') row.phase = 'before';
    if (fault === 'unexpected-user') Object.assign(row, { users: 1, foreignUser: true });
    if (fault === 'unexpected-session') row.sessions = true;
  }
  const bytes = Buffer.from(JSON.stringify(fault === 'missing-evidence' ? [] : [row]));
  try { return classifyTempAuthBypassIdentity(bytes, scope, startedAt, Date.now()); }
  finally { bytes.fill(0); }
}

export function issueTempAuthLiveDispatch(capability, ordinal, seed, method, url, body, sessionBearer, signal) {
  const run = liveRuns.get(capability);
  if (!run || run.lastOrdinal + 1 !== ordinal) throw fail('BLOCKED');
  assertRunRequestNotAborted(signal);
  checkDispatch(run, ordinal, seed, method, url, sessionBearer);
  run.lastOrdinal = ordinal;
  return dispatchReceipts.issue({ capability, ordinal, seed, method, url, body,
    purpose: run.purpose, sessionBearer, signal });
}

export function consumeTempAuthLiveDispatch(receipt, mode = 'https') {
  const entry = dispatchReceipts.consume(receipt);
  const run = liveRuns.get(entry.capability);
  if (!run || entry.ordinal !== run.lastOrdinal ||
      mode !== (run.fixtureFault === null ? 'https' : 'inert')) throw fail('BLOCKED');
  function assertReceiptCurrent() {
    if (liveRuns.get(entry.capability) !== run || entry.ordinal !== run.lastOrdinal) throw fail('BLOCKED');
    assertRunRequestNotAborted(entry.signal);
    checkDispatch(run, entry.ordinal, entry.seed, entry.method, entry.url, entry.sessionBearer);
    assertRunRequestNotAborted(entry.signal);
  }
  assertReceiptCurrent();
  run.dispatched += 1;
  return { ...entry, keyLease: run.keyLease, expiresAt: run.expiresAt, monotonicExpiresAt: run.monotonicExpiresAt,
    retain: run.purpose === TEMP_AUTH_SESSION_RESET_PURPOSE
      ? record => requireOfflineRecoveryJournal(run.journal).recordSessionResetRetention(record) : null,
    assertReceiptCurrent };
}

async function executeAdmittedRun(raw, trust, options) {
  const now = Date.now();
  const monotonic = performance.now();
  const requiredInstallationDigest = options.installationDigest ?? null;
  const verified = verifyAuthorization(raw, trust, options.readExecution(), now,
    options.fixtureFault !== null, requiredInstallationDigest);
  const state = { ...verified, installationDigest: requiredInstallationDigest,
    trust, readExecution: options.readExecution, fixtureFault: options.fixtureFault,
    readInstallation: options.readInstallation ?? null,
    monotonicExpiresAt: monotonic + (verified.expiresAt - now), lastOrdinal: 0, dispatched: 0 };
  assertFresh(state);
  // Exclusive creation consumes the signed run ID before asking for secrets.
  const journal = createOfflineRecoveryJournal({ directory: trust.journalDirectory, projectRef: TEMP_AUTH_PROJECT,
    mode: 'standard', runId: verified.runId, liveAdmission: {
      operator: verified.operator, wire: state.fixtureFault === null ? 'hosted' : 'inert',
      authorizationDigest: verified.authorizationDigest
    } });
  const capability = Object.freeze(Object.create(null));
  try {
    if (state.purpose === TEMP_AUTH_SESSION_RESET_PURPOSE) {
      const statement = raw.statement;
      requireOfflineRecoveryJournal(journal).startSessionResetRetention({ version: 1,
        projectRef: statement.projectRef, purpose: statement.purpose, runId: statement.runId,
        baseHead: statement.baseHead, reviewedHead: statement.reviewedHead, mergedHead: statement.mergedHead,
        runtimeDigest: statement.runtimeDigest, tree: statement.tree, authorizationDigest: verified.authorizationDigest,
        wire: state.fixtureFault === null ? 'hosted' : 'inert' });
    }

    const inputBudget = Math.min(state.expiresAt - Date.now(), state.monotonicExpiresAt - performance.now());
    const passed = inputBudget > 0 && await withTempAuthOperatorKeys(verified.bindings, async keyLease => {
      assertFresh(state);
      liveRuns.set(capability, Object.assign(state, { journal, keyLease }));
      if (state.independentEvidence && isTempAuthNativeRejection(state.purpose)) return runTempAuthNativeRejection(capability);
      return isTempAuthBypassRehearsal(state.purpose)
        ? runTempAuthBypassRehearsal(capability)
        : runTempAuthLivePilot(capability);
    }, options.input, options.output, AbortSignal.timeout(Math.max(1, Math.floor(inputBudget)))).catch(() => false);
    let report;
    try { report = journal.report(); } catch { report = null; }
    const clean = passed && report?.status === 'CLEANUP_VERIFIED_SUCCESS';
    return { runId: verified.runId, recoveryOperator: verified.operator,
      status: clean ? (state.fixtureFault === null
        ? (state.purpose === TEMP_AUTH_SESSION_RESET_PURPOSE ? 'TEMP_AUTH_SESSION_RESET_PILOT_PASS' :
          state.independentEvidence ? 'TEMP_AUTH_NATIVE_REJECTION_PASS' :
          state.purpose === TEMP_AUTH_REFRESH_PURPOSE ? 'TEMP_AUTH_REFRESH_PILOT_PASS' : 'TEMP_AUTH_PILOT_PASS')
        : (state.purpose === TEMP_AUTH_SESSION_RESET_PURPOSE ? 'OFFLINE_SESSION_RESET_PASS' :
          isTempAuthBypassRehearsal(state.purpose) ? 'OFFLINE_BYPASS_PASS' :
          state.purpose === TEMP_AUTH_REFRESH_PURPOSE ? 'OFFLINE_HOOK02_PASS' : 'OFFLINE_GATE3A_PASS')) : 'RECOVERY_REQUIRED',
      dispatchesAdmitted: isTempAuthBypassRehearsal(state.purpose) && !state.independentEvidence
        ? (report?.attempts ?? []).filter(attempt => attempt.dispatchedAt !== null).length
        : state.dispatched,
      consumed: report?.consumed ?? null,
      ...(state.independentEvidence ? { evidenceRequestsAdmitted:
        (report?.bypassEvidence ?? report?.sessionResetEvidence)?.length ?? 0 } : {}) };
  } finally {
    liveRuns.delete(capability);
    journal.close();
  }
}

export async function launchTempAuthLiveRun(authorizationPath) {
  if (process.platform !== 'linux' || process.getuid() === 0 || process.execArgv.length !== 0 || Object.keys(process.env).some(
    name => /^(?:GIT_|NODE_|SSL_CERT_)/.test(name) || name === 'SSLKEYLOGFILE'
  )) throw fail('INDEPENDENT_TRUST_REQUIRED');
  const installation = readOwnerTrust();
  const raw = readLocalDocument(authorizationPath, process.getuid(), 0o077);
  return executeAdmittedRun(raw, installation.trust, {
    readExecution: () => currentExecution(installation.trust), readInstallation: readOwnerTrust,
    installationDigest: installation.installationDigest, fixtureFault: null
  });
}

/** Runs the same admission and journal against a built-in fixture. Its
 * receipts are structurally excluded from the native HTTPS adapter. */
export function rehearseTempAuthLiveAdmission(raw, rawTrust, observed, fault, input, output) {
  if (typeof fault !== 'string') throw fail('INERT_FIXTURE_REQUIRED');
  const trust = exact(rawTrust, trustFields);
  return executeAdmittedRun(raw, trust, { readExecution: () => observed, fixtureFault: fault, input, output });
}

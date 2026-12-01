import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { verifySessionResetRetainedAuthorization, tempAuthLivePayload, tempAuthPreflightDigest } from './temp-auth-live-admission.mjs';
import { validateSessionResetEvidencePacket } from './session-revocation-evidence.mjs';
import { TEMP_AUTH_PROJECT, TEMP_AUTH_ORIGIN, TEMP_AUTH_SESSION_RESET_PURPOSE,
  classifyTempAuthResetIdentity } from './temp-auth-pilot-contract.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const clone = value => JSON.parse(JSON.stringify(value));
const start = 1_800_000_000_000;
const userId = 'bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb';
const sessionId = 'cccccccc-cccc-4ccc-accc-cccccccccccc';
const email = 'tio-test-h5-' + userId + '@proof.invalid';
const runId = 'h4-aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const tokenDigest = hash('synthetic-access-token-fingerprint-input');
const seedKey = hash('auth:user:' + userId);
const sessionKey = hash('auth:session:' + sessionId);
const fail = /TEMP_AUTH_.*(?:INVALID|UNPROVEN|SCOPE)/;

function packetFixture() {
  const header = { version: 1, projectRef: TEMP_AUTH_PROJECT, purpose: TEMP_AUTH_SESSION_RESET_PURPOSE,
    runId, baseHead: '1'.repeat(40), reviewedHead: '2'.repeat(40), mergedHead: '3'.repeat(40),
    runtimeDigest: '4'.repeat(64), tree: '5'.repeat(40), authorizationDigest: '6'.repeat(64), wire: 'inert' };
  const kinds = ['read', 'seed_create', 'read', 'auth_effect', 'read', 'auth_effect', 'read', 'read', 'auth_delete', 'read'];
  const statuses = [404, 200, 200, 200, 200, 200, 403, 403, 200, 404];
  const attempts = kinds.map((kind, index) => ({ ordinal: index + 1, kind,
    reservedAt: start + 900 + index * 2000, dispatchedAt: start + 1000 + index * 2000,
    outcome: [404, 403].includes(statuses[index]) ? 'failed' : 'success', httpStatus: statuses[index],
    resourceKey: [1, 8].includes(index) ? seedKey : sessionKey }));
  const records = [];
  const evidence = [];
  function management(phase, ordinal, time, nonceDigit) {
    const scope = { projectRef: TEMP_AUTH_PROJECT, purpose: TEMP_AUTH_SESSION_RESET_PURPOSE, runId,
      email, userId, phase, nonce: nonceDigit.repeat(8) + '-dddd-4ddd-addd-dddddddddddd',
      sessionId: phase === 'before_create' ? null : sessionId };
    const expectUser = phase === 'before_reset' || phase === 'after_reset';
    const expectSession = phase === 'before_reset';
    const row = { ...scope, authoritative: true, observedAt: time + 25, users: Number(expectUser),
      exactUser: expectUser, foreignUser: false, sessions: expectSession, exactSession: expectSession, otherSession: false };
    const receivedAt = time + 100;
    const result = classifyTempAuthResetIdentity(Buffer.from(JSON.stringify([row])), scope, time, receivedAt);
    const observationDigest = hash(JSON.stringify([scope, time, result]));
    records.push({ version: 1, kind: 'management', ordinal, recordedAt: time + 110,
      details: { scope, startedAt: time, receivedAt, row, result, observationDigest } });
    evidence.push({ phase, startedAt: time, completedAt: time + 120, outcome: 'matched',
      seedKey, sessionKey: scope.sessionId === null ? null : sessionKey, digest: observationDigest });
  }
  function native(ordinal, kind, time) {
    const reset = ordinal === 6;
    const send = kind === 'native-send';
    records.push({ version: 1, kind, ordinal, recordedAt: time,
      details: { method: reset ? 'PUT' : 'GET', path: reset ? '/auth/v1/admin/users/' + userId : '/auth/v1/user',
        userId, credentialClass: reset ? 'secret' : 'publishable', tokenDigest: reset ? null : tokenDigest,
        requestFieldNames: reset && send ? ['password'] : null,
        replacementProvenance: reset && send ? 'run-owned-reset-password' : null,
        status: send ? null : ordinal <= 6 ? 200 : 403,
        identity: !send && ordinal <= 6 ? { userId, email } : null,
        providerCode: !send && ordinal >= 7 ? 'session_not_found' : null } });
  }
  management('before_create', 0, start + 100, '1');
  records.push({ version: 1, kind: 'session', ordinal: 4, recordedAt: start + 7200,
    details: { userId, email, sessionId, issuer: TEMP_AUTH_ORIGIN + '/auth/v1',
      issuedAt: start / 1000, expiresAt: start / 1000 + 300,
      amr: [{ method: 'password', timestamp: start / 1000 }], amrAuthenticated: true, tokenDigest } });
  native(5, 'native-send', start + 9010);
  native(5, 'native-response', start + 9200);
  management('before_reset', 5, start + 9300, '2');
  native(6, 'native-send', start + 11010);
  native(6, 'native-response', start + 11200);
  native(7, 'native-send', start + 13010);
  native(7, 'native-response', start + 13200);
  management('after_reset', 7, start + 13300, '3');
  native(8, 'native-send', start + 15010);
  native(8, 'native-response', start + 15200);
  management('after_delete', 10, start + 19300, '4');
  const journal = { runId, liveAdmission: { operator: 'node', wire: 'inert', authorizationDigest: header.authorizationDigest },
    attempts, sessionResetEvidence: evidence,
    sessionResetRejections: [
      { ordinal: 7, at: start + 13430, status: 403, providerCode: 'session_not_found' },
      { ordinal: 8, at: start + 15230, status: 403, providerCode: 'session_not_found' }
    ], seeds: [{ userId, cleaned: true, verified: true }],
    residual: { storage: 0, other: 0, volatileInventory: false } };
  return { header, records, journal };
}


const signer = generateKeyPairSync('ed25519');
const spki = key => key.export({ format: 'der', type: 'spki' });
const iso = value => new Date(value).toISOString();

function authorizationFixture(wire = 'hosted') {
  const packet = packetFixture();
  packet.header.wire = wire;
  packet.journal.liveAdmission.wire = wire;
  const header = packet.header;
  const ownerKeySha256 = hash(spki(signer.publicKey));
  const trustedTrust = { ownerPublicKey: signer.publicKey.export({ format: 'pem', type: 'spki' }),
    ownerKeySha256, operator: 'node', journalDirectory: '/synthetic/private/journal',
    baseHead: header.baseHead, reviewedHead: header.reviewedHead, mergedHead: header.mergedHead,
    runtimeDigest: header.runtimeDigest, tree: header.tree };
  const trustedExecution = { operator: 'node', head: header.mergedHead, digest: header.runtimeDigest,
    reviewedTree: header.tree, mergedTree: header.tree, mergeParent: header.baseHead };
  const preflight = { projectRef: TEMP_AUTH_PROJECT, observedAt: iso(start - 2000), catalogEvidenceDigest: 'a'.repeat(64),
    authConfig: { disable_signup: true, external_email_magic_link_disabled: true, jwt_exp: 300,
      hook_custom_access_token_enabled: true, hook_send_email_enabled: true,
      hook_custom_access_token_uri: 'pg-functions://postgres/private_auth/custom_access_token_hook',
      hook_send_email_uri: 'pg-functions://postgres/private_auth/send_email_hook' } };
  const statement = { projectRef: header.projectRef, purpose: header.purpose, operator: 'node', runId: header.runId,
    baseHead: header.baseHead, reviewedHead: header.reviewedHead, mergedHead: header.mergedHead,
    runtimeDigest: header.runtimeDigest, tree: header.tree, journalDirectoryDigest: hash(trustedTrust.journalDirectory),
    issuedAt: iso(start - 1000), expiresAt: iso(start + 90000), preflightAt: preflight.observedAt,
    preflightDigest: tempAuthPreflightDigest(preflight), publishableDigest: 'b'.repeat(64),
    secretDigest: 'c'.repeat(64), evidenceDigest: 'd'.repeat(64) };
  const envelope = { statement, preflight, signature: sign(null, tempAuthLivePayload(statement), signer.privateKey).toString('base64url') };
  header.authorizationDigest = hash(tempAuthLivePayload(statement));
  packet.journal.liveAdmission.authorizationDigest = header.authorizationDigest;
  const inspection = { runId: header.runId, journalSha256: 'e'.repeat(64), status: 'CLEANUP_VERIFIED_SUCCESS',
    evidenceStatus: 'COMPLETE_RUNTIME_ATTESTATION', packet, validation: validateSessionResetEvidencePacket(packet) };
  return { inspection, envelope, trustedTrust, trustedOwnerKeySha256: ownerKeySha256, trustedExecution, expectedWire: wire };
}

function resign(options) {
  const { statement } = options.envelope;
  options.envelope.signature = sign(null, tempAuthLivePayload(statement), signer.privateKey).toString('base64url');
  options.inspection.packet.header.authorizationDigest = hash(tempAuthLivePayload(statement));
  options.inspection.packet.journal.liveAdmission.authorizationDigest = hash(tempAuthLivePayload(statement));
}

test('offline acceptance verifies original signed runtime at retained historical execution time', t => {
  const options = authorizationFixture();
  t.mock.method(Date, 'now', () => start + 86_400_000);
  assert.ok(Date.now() > Date.parse(options.envelope.statement.expiresAt));
  const result = verifySessionResetRetainedAuthorization(options);
  assert.equal(result.status, 'SIGNED_RUNTIME_ATTESTATION_VERIFIED');
  assert.equal(result.authority, 'runtime-attested');
  assert.equal(result.runId, runId);
  assert.equal(result.ownerKeySha256, options.trustedOwnerKeySha256);
  assert.equal(result.authorizationDigest, hash(tempAuthLivePayload(options.envelope.statement)));
  assert.ok(result.firstExecutionAt >= start);
  assert.ok(result.lastExecutionAt < start + 90000);
  assert.equal(verifySessionResetRetainedAuthorization(authorizationFixture('inert')).wire, 'inert');
});

for (const field of ['projectRef', 'purpose', 'runId', 'baseHead', 'reviewedHead', 'mergedHead', 'runtimeDigest', 'tree']) {
  test('signed acceptance rejects substituted retained header ' + field, () => {
    const options = authorizationFixture();
    const value = options.inspection.packet.header[field];
    options.inspection.packet.header[field] = field === 'runId' ? 'h4-ffffffff-ffff-4fff-afff-ffffffffffff'
      : field.endsWith('Head') || field === 'tree' ? 'f'.repeat(40)
      : field === 'runtimeDigest' ? 'f'.repeat(64) : value + '-changed';
    assert.throws(() => verifySessionResetRetainedAuthorization(options));
  });
}

for (const field of ['operator', 'head', 'digest', 'reviewedTree', 'mergedTree', 'mergeParent']) {
  test('signed acceptance rejects untrusted runtime provenance ' + field, () => {
    const options = authorizationFixture();
    options.trustedExecution[field] = field === 'operator' ? 'foreign-operator' : 'f'.repeat(field === 'digest' ? 64 : 40);
    assert.throws(() => verifySessionResetRetainedAuthorization(options));
  });
}

const substitutions = {
  'missing pinned public fingerprint': options => { delete options.trustedOwnerKeySha256; },
  'changed pinned public fingerprint': options => { options.trustedOwnerKeySha256 = 'f'.repeat(64); },
  'wrong signature': options => { options.envelope.signature = Buffer.alloc(64).toString('base64url'); },
  'substituted artifact trust': options => {
    const foreign = generateKeyPairSync('ed25519');
    options.trustedTrust.ownerPublicKey = foreign.publicKey.export({ format: 'pem', type: 'spki' });
    options.trustedTrust.ownerKeySha256 = hash(spki(foreign.publicKey));
    options.envelope.signature = sign(null, tempAuthLivePayload(options.envelope.statement), foreign.privateKey).toString('base64url');
  },
  'wrong admission digest': options => { options.inspection.packet.journal.liveAdmission.authorizationDigest = 'f'.repeat(64); },
  'changed header admission digest': options => { options.inspection.packet.header.authorizationDigest = 'f'.repeat(64); },
  'wrong admission operator': options => { options.inspection.packet.journal.liveAdmission.operator = 'foreign-operator'; },
  'inert evidence represented as hosted': options => {
    options.inspection.packet.header.wire = 'inert';
    options.inspection.packet.journal.liveAdmission.wire = 'inert';
  },
  'hosted evidence represented as inert': options => { options.expectedWire = 'inert'; },
  'missing original envelope': options => { options.envelope = null; },
  'incomplete original inspection': options => { options.inspection.evidenceStatus = 'INCOMPLETE'; },
  'forged prior consistency flag': options => { options.inspection.packet.records.pop(); options.inspection.validation = { complete: true }; },
  'signed runtime replacement with old header': options => { options.envelope.statement.runtimeDigest = 'f'.repeat(64); resign(options); },
  'wrong signed project': options => { options.envelope.statement.projectRef = 'foreign-project'; resign(options); },
  'wrong signed purpose': options => { options.envelope.statement.purpose = 'TEMP_AUTH_HOOK_02_REFRESH_01'; resign(options); },
  'wrong signed run': options => { options.envelope.statement.runId = 'h4-ffffffff-ffff-4fff-afff-ffffffffffff'; resign(options); },
  'late execution after original expiry': options => { options.envelope.statement.expiresAt = iso(start + 15000); resign(options); },
  'execution before original issuance': options => { options.envelope.statement.issuedAt = iso(start + 5000); resign(options); },
  'original preflight stale by final execution': options => {
    options.envelope.preflight.observedAt = iso(start - 290000);
    options.envelope.statement.preflightAt = options.envelope.preflight.observedAt;
    options.envelope.statement.preflightDigest = tempAuthPreflightDigest(options.envelope.preflight);
    resign(options);
  }
};
for (const [label, mutate] of Object.entries(substitutions)) {
  test('offline signed acceptance rejects ' + label, () => {
    const options = authorizationFixture(); mutate(options);
    assert.throws(() => verifySessionResetRetainedAuthorization(options));
  });
}

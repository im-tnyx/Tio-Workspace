import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  canonicalSessionResetHeader, parseSessionResetHeader, canonicalSessionResetRecord,
  parseSessionResetRecord, sessionResetEvidenceDigest, validateSessionResetEvidencePacket
} from './session-revocation-evidence.mjs';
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

function fixture() {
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

test('retention packet reconstructs a complete synthetic run without tokens or credentials', () => {
  const packet = fixture();
  const result = validateSessionResetEvidencePacket(packet);
  assert.equal(result.complete, true);
  assert.equal(result.records, 13);
  assert.equal(result.authority, 'runtime-attested');
  assert.equal(result.wire, 'inert');
  assert.deepEqual(parseSessionResetHeader(canonicalSessionResetHeader(packet.header)), packet.header);
  for (const record of packet.records) {
    const canonical = canonicalSessionResetRecord(record);
    assert.deepEqual(parseSessionResetRecord(canonical), record);
    assert.match(sessionResetEvidenceDigest(packet.header, record), /^[a-f0-9]{64}$/);
  }
  const serialized = packet.records.map(canonicalSessionResetRecord).join('');
  assert.ok(!serialized.includes('synthetic-access-token-fingerprint-input'));
  assert.ok(!serialized.includes('sb_secret_'));
});

test('retention canonicalization rejects unknown, accessor and noncanonical data', () => {
  const packet = fixture();
  assert.throws(() => canonicalSessionResetHeader({ ...packet.header, unknown: true }), fail);
  assert.throws(() => canonicalSessionResetRecord({ ...packet.records[1], access_token: 'forbidden' }), fail);
  assert.throws(() => parseSessionResetRecord(' ' + canonicalSessionResetRecord(packet.records[1])), fail);
  assert.throws(() => parseSessionResetHeader(canonicalSessionResetHeader(packet.header) + '\n'), fail);
  let reads = 0;
  const amr = [];
  Object.defineProperty(amr, '0', { enumerable: true, get() { reads++; return { method: 'password', timestamp: null }; } });
  const record = clone(packet.records[1]);
  record.details.amr = amr;
  assert.throws(() => canonicalSessionResetRecord(record), fail);
  assert.equal(reads, 0);
  const proxy = new Proxy(packet.records[1], { get() { throw new Error('proxy accessed'); } });
  assert.throws(() => canonicalSessionResetRecord(proxy), fail);
});

test('retention admits configured synthetic operator and avoids inferring wire pacing from journal timestamps', () => {
  const packet = fixture();
  packet.journal.liveAdmission.operator = 'synthetic-operator';
  packet.journal.attempts[1].reservedAt = packet.journal.attempts[0].dispatchedAt + 998;
  packet.journal.attempts[1].dispatchedAt = packet.journal.attempts[0].dispatchedAt + 999;
  assert.equal(validateSessionResetEvidencePacket(packet).complete, true);
  packet.journal.attempts[1].reservedAt = packet.journal.attempts[0].dispatchedAt - 2;
  packet.journal.attempts[1].dispatchedAt = packet.journal.attempts[0].dispatchedAt - 1;
  assert.throws(() => validateSessionResetEvidencePacket(packet), fail);
});

test('retention allows same-millisecond proof and later reservation when journal event order is separately replayed', () => {
  const packet = fixture();
  packet.journal.attempts[8].reservedAt = packet.journal.sessionResetRejections[1].at;
  assert.equal(validateSessionResetEvidencePacket(packet).complete, true);
});

test('retention record digests bind original authorization and runtime header', () => {
  const packet = fixture();
  const digest = sessionResetEvidenceDigest(packet.header, packet.records[1]);
  assert.notEqual(sessionResetEvidenceDigest({ ...packet.header, authorizationDigest: 'a'.repeat(64) }, packet.records[1]), digest);
  assert.notEqual(sessionResetEvidenceDigest({ ...packet.header, runtimeDigest: 'b'.repeat(64) }, packet.records[1]), digest);
});

const adverse = {
  'missing record': packet => packet.records.pop(),
  'duplicate record': packet => { packet.records[8] = clone(packet.records[7]); },
  'reordered native boundaries': packet => { [packet.records[5], packet.records[6]] = [packet.records[6], packet.records[5]]; },
  'wrong session identity': packet => { packet.records[1].details.sessionId = 'eeeeeeee-eeee-4eee-aeee-eeeeeeeeeeee'; },
  'foreign native target': packet => { packet.records[5].details.userId = 'eeeeeeee-eeee-4eee-aeee-eeeeeeeeeeee'; },
  'wrong token fingerprint': packet => { packet.records[10].details.tokenDigest = 'a'.repeat(64); },
  'expired session at rejection': packet => { packet.records[1].details.expiresAt = start / 1000 + 14; },
  'incorrect AMR': packet => { packet.records[1].details.amr[0].method = 'otp'; },
  'wrong issuer': packet => { packet.records[1].details.issuer = 'https://foreign.invalid/auth/v1'; },
  'raw password extra field': packet => { packet.records[5].details.password = 'must-never-retain'; },
  'non-password update field': packet => { packet.records[5].details.requestFieldNames = ['email']; },
  'incorrect Admin response': packet => { packet.records[6].details.identity.email = 'foreign@proof.invalid'; },
  'generic rejection': packet => { packet.records[8].details.providerCode = 'unauthorized'; },
  'missing authority': packet => { packet.records[4].details.row.authoritative = false; },
  'wrong Management digest': packet => { packet.records[4].details.observationDigest = 'a'.repeat(64); },
  'replayed Management nonce': packet => {
    const details = packet.records[4].details;
    details.scope.nonce = packet.records[0].details.scope.nonce;
    details.row.nonce = details.scope.nonce;
    details.observationDigest = hash(JSON.stringify([details.scope, details.startedAt, details.result]));
    packet.journal.sessionResetEvidence[1].digest = details.observationDigest;
  },
  'stale Management observation': packet => { packet.records[4].details.row.observedAt = start; },
  'wrong classified result': packet => { packet.records[4].details.result.exactSession = false; },
  'foreign run with otherwise valid observation': packet => {
    const details = packet.records[4].details;
    details.scope.runId = 'h4-eeeeeeee-eeee-4eee-aeee-eeeeeeeeeeee';
    details.row.runId = details.scope.runId;
    details.observationDigest = hash(JSON.stringify([details.scope, details.startedAt, details.result]));
    packet.journal.sessionResetEvidence[1].digest = details.observationDigest;
  },
  'deletion before second proof': packet => { packet.journal.attempts[8].reservedAt = start + 15100; },
  'missing proof marker': packet => packet.journal.sessionResetRejections.pop(),
  'wrong admitted digest': packet => { packet.journal.liveAdmission.authorizationDigest = 'a'.repeat(64); },
  'uncleaned seed': packet => { packet.journal.seeds[0].cleaned = false; },
  'residual obligation': packet => { packet.journal.residual.other = 1; },
  'ambiguous Auth request': packet => { packet.journal.attempts[5].outcome = 'pending'; },
  'unaccounted additional Auth request': packet => packet.journal.attempts.push(clone(packet.journal.attempts[9]))
};
for (const [name, mutate] of Object.entries(adverse)) {
  test('retention rejects ' + name, () => {
    const packet = clone(fixture());
    mutate(packet);
    assert.throws(() => validateSessionResetEvidencePacket(packet), fail);
  });
}


for (const [name, ordinal, status, outcome, accepted] of [
  ['creation 201', 2, 201, 'success', true],
  ['deletion 204', 9, 204, 'success', true],
  ['deletion other successful 2xx', 9, 202, 'success', true],
  ['creation unsupported 202', 2, 202, 'success', false],
  ['creation failed outcome', 2, 201, 'failed', false],
  ['deletion failed outcome', 9, 204, 'failed', false],
  ['deletion redirect', 9, 300, 'success', false],
  ['baseline strict 201 rejection', 5, 201, 'success', false],
  ['password update strict 201 rejection', 6, 201, 'success', false]
]) {
  test('retention lifecycle contract ' + name, () => {
    const packet = fixture();
    Object.assign(packet.journal.attempts[ordinal - 1], { httpStatus: status, outcome });
    if (accepted) assert.equal(validateSessionResetEvidencePacket(packet).complete, true);
    else assert.throws(() => validateSessionResetEvidencePacket(packet));
  });
}

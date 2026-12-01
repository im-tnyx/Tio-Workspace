import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, copyFileSync, mkdirSync,
  statSync, chownSync, chmodSync, unlinkSync, readdirSync, linkSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { registerHooks } from 'node:module';
import { socketScenario } from './temp-auth-management-socket.fixture.mjs';
import { assertTempAuthBypassFixtureRequest, dispatchTempAuthHostedRequest,
  prepareTempAuthHostedRequest, readAuthenticatedTempAuthBypassIdentity } from './temp-auth-hosted-transport.mjs';
import { createTempAuthPilotFixture, readTempAuthRuntimeIdentity } from './temp-auth-launcher.mjs';
import { reopenOfflineRecoveryJournal, inspectSessionResetEvidenceJournal } from './offline-recovery-journal.mjs';
import {
  createTempAuthDispatchReceiptStore, rehearseTempAuthLiveAdmission, tempAuthLivePayload, verifySessionResetRetainedAuthorization,
  tempAuthPreflightDigest, verifyTempAuthLiveAuthorization, verifyTempAuthTrustInstallation
} from './temp-auth-live-admission.mjs';
import { TEMP_AUTH_PROJECT, TEMP_AUTH_REFRESH_PURPOSE, TEMP_AUTH_SESSION_RESET_PURPOSE, tempAuthRequestPlan,
  TEMP_AUTH_OTP_REHEARSAL, TEMP_AUTH_SIGNUP_REHEARSAL, TEMP_AUTH_RECOVERY_REHEARSAL,
  assertTempAuthBypassRejection, prepareTempAuthBypassIdentityQuery, TEMP_AUTH_ORIGIN, tempAuthBypassRehearsalPlan,
  parseCanonicalTempAuthRefreshCredential } from './temp-auth-pilot-contract.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const keys = generateKeyPairSync('ed25519');
const synthetic = ['publishable', 'secret'].map(kind => ['sb', kind, 'localFixtureOnly12345678'].join('_'));
const evidenceCredential = 'localFixtureOnlyEvidence12345678';
const evidenceDigest = hash(evidenceCredential);

// Only this module's private test graph exposes the common signed-run entry.
// Permanently bind its native transport to the memory socket, even after the
// loader is removed. The ordinary launcher and its receipt stores stay separate.
async function loadSocketTestAdmission() {
  const marker = '?offline-management-' + randomUUID();
  const admission = new URL('./temp-auth-live-admission.mjs', import.meta.url).href + marker;
  const socketModule = new URL('./temp-auth-management-socket.fixture.mjs', import.meta.url).href;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.endsWith(marker)) {
        if (specifier === 'node:https') return { url: socketModule, shortCircuit: true };
        if (specifier.startsWith('./')) {
          return { url: new URL(specifier, context.parentURL).href + marker, shortCircuit: true };
        }
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      const loaded = next(url, context);
      if (url !== admission) return loaded;
      const instrumentation = `
        export { executeAdmittedRun, readOwnerTrust as readNativeOwnerTrust,
          readPinnedRootFile as readNativePinnedRootFile };
        let consumedEvidenceReceipt;
        const consumeOnce = consumeTempAuthBypassEvidenceDispatch;
        consumeTempAuthBypassEvidenceDispatch = receipt => {
          const dispatch = consumeOnce(receipt);
          consumedEvidenceReceipt = receipt;
          return dispatch;
        };
        export function replayConsumedEvidence() {
          return readAuthenticatedTempAuthBypassIdentity(consumedEvidenceReceipt);
        }
      `;
      return { ...loaded, source: Buffer.from(loaded.source).toString() + instrumentation };
    }
  });
  try { return await import(admission); }
  finally { hooks.deregister(); }
}

test('native Management evidence over in-memory HTTPS', async t => {
  const native = await loadSocketTestAdmission();
  const management = 'api.supabase.com';
  const authHost = TEMP_AUTH_PROJECT + '.supabase.co';
  const sqlDigest = 'e165a746cdb1c63c7bf6b0039ccfb76baaf4e6a1c5bdbfebd5fc19430e9822eb';
  const cases = ['accepted', 'redirect', 'wrong-status', 'malformed', 'oversized', 'expired', 'cancelled',
    'runtime-changed', 'post-ambiguous', 'post-replayed', 'recovery-blocked'];
  for (const fault of cases) await t.test(fault, async t => {
    const purpose = fault === 'recovery-blocked' ? TEMP_AUTH_RECOVERY_REHEARSAL : TEMP_AUTH_SIGNUP_REHEARSAL;
    const s = setup(t, purpose);
    const envelope = s.authorization({ evidenceDigest });
    const { runId } = envelope.statement;
    const userId = runId.slice(3);
    const email = 'tio-test-h5-' + userId + '@proof.invalid';
    const io = tty([...synthetic, evidenceCredential]);
    const completedRequests = [];
    const nonemptyWrites = [];
    const opened = [];
    const nonces = new Set();
    let firstRow;
    let drift = false;
    let controller;
    if (fault === 'cancelled') {
      const Original = globalThis.AbortController;
      t.mock.method(globalThis, 'AbortController', class extends Original {
        constructor() { super(); controller = this; }
      });
    }
    function beforeSecureConnect() {
      if (fault === 'accepted' && opened.length === 1) {
        // The run, phase and lease are still current. Only receipt consumption
        // prevents this second dispatch before the first socket writes.
        assert.throws(() => native.replayConsumedEvidence(), /BLOCKED/);
      }
      if (fault === 'runtime-changed') drift = true;
      if (fault === 'expired') t.mock.method(Date, 'now', () => Date.parse(envelope.statement.expiresAt));
      if (fault === 'cancelled') controller.abort();
    }
    function reply(options, headers, body) {
      completedRequests.push(options.hostname);
      assert.equal(options.protocol, 'https:');
      assert.equal(options.servername, options.hostname);
      assert.equal(options.port, 443);
      assert.equal(options.rejectUnauthorized, true);
      assert.equal(options.agent, false);
      if (options.hostname === authHost) {
        assert.match(headers, /^POST \/auth\/v1\/signup HTTP\/1\.1\r\n/);
        assert.equal(headers.includes(evidenceCredential), false);
        return { status: 422, payload: JSON.stringify({ code: 'signup_disabled', message: 'Signups not allowed for this instance' }) };
      }
      assert.equal(options.hostname, management);
      const path = '/v1/projects/wvdabiwbaavfggcmpizd/database/query/read-only';
      assert.equal(options.path, path);
      const lines = headers.split('\r\n');
      assert.equal(lines[0], 'POST ' + path + ' HTTP/1.1');
      assert.deepEqual(lines.filter(line => /^host:/i.test(line)).map(line => line.toLowerCase()), ['host: ' + management]);
      assert.deepEqual(lines.filter(line => /^authorization:/i.test(line)), ['authorization: Bearer ' + evidenceCredential]);
      assert.equal(/^apikey:/im.test(headers), false);
      for (const key of synthetic) assert.equal((headers + body).includes(key), false);
      const parsed = JSON.parse(body);
      assert.equal(body, JSON.stringify(parsed));
      assert.deepEqual(Object.keys(parsed), ['query', 'parameters']);
      assert.equal(hash(parsed.query), sqlDigest);
      const phase = firstRow ? 'after' : 'before';
      const nonce = parsed.parameters[6];
      assert.match(nonce, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
      assert.equal(nonces.has(nonce), false);
      nonces.add(nonce);
      assert.deepEqual(parsed.parameters, [TEMP_AUTH_PROJECT, purpose, runId, phase, email, userId, nonce]);
      const row = { projectRef: TEMP_AUTH_PROJECT, purpose, runId, phase, email, userId, nonce,
        observedAt: Date.now(), authoritative: true, users: 0, foreignUser: false, sessions: false };
      if (phase === 'before') firstRow = row;
      if (fault === 'redirect') return { status: 307, payload: JSON.stringify([row]) };
      if (fault === 'wrong-status') return { status: 200, payload: JSON.stringify([row]) };
      if (fault === 'malformed') return { status: 201, payload: '[{' };
      if (fault === 'oversized') return { status: 201, payload: JSON.stringify([row]).padEnd(8193) };
      if (fault === 'post-ambiguous' && phase === 'after') return { status: 201, payload: JSON.stringify([row, row]) };
      return { status: 201, payload: JSON.stringify([fault === 'post-replayed' ? firstRow : row]) };
    }
    const dispatch = () => socketScenario.run({ opened, nonemptyWrites, reply, beforeSecureConnect }, () =>
      native.executeAdmittedRun(envelope, s.trust, { fixtureFault: null, input: io.input, output: io.output,
        readExecution: () => drift ? { ...s.execution, digest: '0'.repeat(64) } : s.execution }));
    if (fault === 'recovery-blocked') {
      await assert.rejects(dispatch(), /AUTHORIZATION_SCOPE/);
      assert.deepEqual(opened, []);
      assert.deepEqual(nonemptyWrites, []);
      return;
    }
    const result = await dispatch();
    const post = fault.startsWith('post-') || fault === 'accepted';
    const blockedAtSend = ['expired', 'cancelled', 'runtime-changed'].includes(fault);
    assert.deepEqual(opened, post ? [management, authHost, management] : [management]);
    assert.deepEqual(completedRequests, blockedAtSend ? [] : opened);
    if (blockedAtSend) assert.deepEqual(nonemptyWrites, []);
    else assert.ok(nonemptyWrites.length >= completedRequests.length);
    assert.equal(result.consumed, post ? 1 : 0);
    assert.equal(result.dispatchesAdmitted, post ? 1 : 0);
    assert.equal(result.evidenceRequestsAdmitted, post ? 2 : 1);
    assert.equal(result.status, fault === 'accepted' ? 'TEMP_AUTH_NATIVE_REJECTION_PASS' : 'RECOVERY_REQUIRED');
    const journal = reopenOfflineRecoveryJournal({ directory: s.directory, projectRef: TEMP_AUTH_PROJECT, runId });
    try {
      const report = journal.report();
      assert.equal(report.status, fault === 'accepted' ? 'CLEANUP_VERIFIED_SUCCESS' : 'RECOVERY_REQUIRED');
      assert.equal(report.bypassEvidence.at(-1).outcome, fault === 'accepted' ? 'identity_absent' : 'unproven');
      assert.equal(report.residual.volatileInventory, fault.startsWith('post-'));
      if (fault.startsWith('post-')) assert.deepEqual(report.residual.credentialDependent, [1]);
    } finally { journal.close(); }
    if (fault === 'accepted') {
      assert.throws(() => native.replayConsumedEvidence(), /BLOCKED/);
      await assert.rejects(dispatch(), { code: 'EEXIST' });
      assert.equal(opened.length, 3);
    }
  });
});

test('native SESSION-02/03 password reset and authoritative readbacks', async t => {
  const native = await loadSocketTestAdmission();
  await Promise.all(['accepted', 'legacy-error', 'creation-201', 'deletion-204', 'reset-lost', 'wrong-user', 'conflicting-code',
    'surviving-session', 'replayed-evidence', 'session-still-valid', 'expired-jwt', 'expired-at-send',
    'cancelled-at-send', 'installation-changed-after-five', 'invalid-final-absence',
    'retention-write-failure', 'retention-response-write-failure'].map(fault => t.test(fault, async t => {
    const s = setup(t, TEMP_AUTH_SESSION_RESET_PURPOSE);
    const installationDigest = ['accepted', 'installation-changed-after-five'].includes(fault)
      ? hash('synthetic-acknowledged-installation') : null;
    let observedInstallationDigest = installationDigest;
    const envelope = s.authorization({ evidenceDigest,
      ...(installationDigest === null ? {} : { installationDigest }) });
    const { runId } = envelope.statement;
    // Save the synthetic trust/runtime anchor outside packet directories at
    // fixture setup, before any socket response or retention packet exists.
    // The reviewer receives this separate test-generated anchor as an input;
    // production acceptance still requires independently established trust.
    const independentAnchor = {
      trustedOwnerKeySha256: s.trust.ownerKeySha256, trustedTrust: s.trust,
      trustedExecution: s.execution, expectedWire: 'hosted',
      ...(installationDigest === null ? {} : { trustedInstallationDigest: installationDigest })
    };
    const anchorDirectory = fault === 'accepted' ? mkdtempSync(join(realpathSync.native(tmpdir()), 'tio-retained-anchor-')) : null;
    if (anchorDirectory !== null) {
      t.after(() => rmSync(anchorDirectory, { recursive: true, force: true }));
      writeFileSync(join(anchorDirectory, runId + '.json'), JSON.stringify(independentAnchor),
        { flag: 'wx', mode: 0o600 });
    }
    if (process.env.TIO_RETENTION_ANCHOR_DIRECTORY &&
        ['accepted', 'legacy-error', 'creation-201', 'deletion-204'].includes(fault)) {
      mkdirSync(process.env.TIO_RETENTION_ANCHOR_DIRECTORY, { recursive: true, mode: 0o700 });
      writeFileSync(join(process.env.TIO_RETENTION_ANCHOR_DIRECTORY, runId + '.json'), JSON.stringify({
        evidenceClass: 'OFFLINE_SYNTHETIC_FIXTURE_ANCHOR', capturedBeforeDispatch: true,
        ...independentAnchor
      }), { flag: 'wx', mode: 0o600 });
    }
    const io = tty([...synthetic, evidenceCredential]);
    const opened = [];
    const nonemptyWrites = [];
    const authCalls = [];
    const phases = [];
    const sendTimes = [];
    const nonces = new Set();
    const sessionId = randomUUID();
    const evidencePath = '/v1/projects/' + TEMP_AUTH_PROJECT + '/database/query/read-only';
    let seed;
    let initialPassword;
    let replacementPassword;
    let retentionWriteArmed = false;
    let retentionWriteFailed = false;
    if (['retention-write-failure', 'retention-response-write-failure'].includes(fault)) {
      const prepare = DatabaseSync.prototype.prepare;
      t.mock.method(DatabaseSync.prototype, 'prepare', function (sql) {
        const statement = prepare.call(this, sql);
        if (retentionWriteArmed && !retentionWriteFailed && sql.startsWith('UPDATE journal SET')) {
          return { run() { retentionWriteFailed = true; throw new Error('SYNTHETIC_RETENTION_WRITE_FAILURE'); } };
        }
        return statement;
      });
    }
    let accessToken;
    let previousObservation;
    let replyError;
    let authSockets = 0;
    let controller;
    if (fault === 'cancelled-at-send') {
      const OriginalAbortController = globalThis.AbortController;
      t.mock.method(globalThis, 'AbortController', class extends OriginalAbortController {
        constructor() { super(); controller = this; }
      });
    }
    function json(status, body) {
      return { status, payload: JSON.stringify(body) };
    }
    function reply(options, headers, body) {
      try { return checkedReply(options, headers, body); }
      catch (error) { replyError = error; return json(500, {}); }
    }
    function checkedReply(options, headers, body) {
      if (options.hostname === 'api.supabase.com') {
        assert.equal(options.path, evidencePath);
        assert.equal(options.method, 'POST');
        assert.match(headers, new RegExp('^authorization: Bearer ' + evidenceCredential + '$', 'im'));
        assert.doesNotMatch(headers, /^apikey:/im);
        const { query, parameters } = JSON.parse(body);
        const [projectRef, purpose, requestRunId, phase, email, userId, nonce, requestedSession] = parameters;
        assert.equal(projectRef, TEMP_AUTH_PROJECT);
        assert.equal(purpose, TEMP_AUTH_SESSION_RESET_PURPOSE);
        assert.equal(requestRunId, runId);
        assert.equal(email, 'tio-test-h5-' + userId + '@proof.invalid');
        assert.equal(requestedSession, phase === 'before_create' ? null : sessionId);
        assert.equal(nonces.has(nonce), false);
        nonces.add(nonce);
        assert.match(query, /id = \$8::uuid AND user_id = \$6::uuid/);
        assert.equal(query.includes(userId), false);
        assert.deepEqual([authCalls.length, phase], [[0, 'before_create'], [5, 'before_reset'],
          [7, 'after_reset'], [10, 'after_delete']][phases.length]);
        phases.push(phase);
        if (phase === 'before_create') seed = { id: userId, email };
        else assert.deepEqual(seed, { id: userId, email });
        const exactUser = ['before_reset', 'after_reset'].includes(phase);
        const exactSession = phase === 'before_reset';
        const otherSession = fault === 'surviving-session' && phase === 'after_reset';
        const observation = { projectRef, purpose, runId, phase, email, userId, nonce, sessionId: requestedSession,
          observedAt: Date.now(), authoritative: true, users: Number(exactUser), sessions: exactSession || otherSession,
          exactUser, exactSession, otherSession, foreignUser: false };
        if (fault === 'replayed-evidence' && phase === 'after_reset') return json(201, [previousObservation]);
        previousObservation = observation;
        return json(201, [observation]);
      }
      assert.equal(options.hostname, TEMP_AUTH_PROJECT + '.supabase.co');
      assert.equal(headers.includes(evidenceCredential), false);
      sendTimes.push(performance.now());
      authCalls.push(options.method + ' ' + options.path);
      const index = authCalls.length;
      const expected = tempAuthRequestPlan(seed.id, TEMP_AUTH_SESSION_RESET_PURPOSE)[index - 1];
      assert.equal(options.method, expected.method);
      assert.equal(TEMP_AUTH_ORIGIN + options.path, expected.url);
      const userRead = [5, 7, 8].includes(index);
      assert.ok(headers.includes(userRead || index === 4 ? synthetic[0] : synthetic[1]));
      if (userRead) assert.ok(headers.includes('Bearer ' + accessToken));
      if ([1, 10].includes(index)) {
        return json(404, { code: fault === 'invalid-final-absence' && index === 10 ? 'bad_jwt' : 'user_not_found' });
      }
      if (index === 2) {
        const submitted = JSON.parse(body);
        initialPassword = submitted.password;
        assert.deepEqual(submitted, { ...seed, password: initialPassword, email_confirm: true });
      }
      if (index === 4) {
        assert.deepEqual(JSON.parse(body), { email: seed.email, password: initialPassword });
        const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
        const now = Math.floor(Date.now() / 1000);
        accessToken = [encode({ alg: 'HS256' }), encode({ sub: seed.id, session_id: sessionId,
          ref: TEMP_AUTH_PROJECT, role: 'authenticated', aud: 'authenticated', iss: TEMP_AUTH_ORIGIN + '/auth/v1',
          iat: fault === 'expired-jwt' ? now - 300 : now, exp: fault === 'expired-jwt' ? now : now + 300,
          amr: [{ method: 'password', timestamp: now }], amr_authenticated: true }), 'AA'].join('.');
        return json(200, { user: seed, access_token: accessToken, refresh_token: 'abc123def456' });
      }
      if (index === 6) {
        const submitted = JSON.parse(body);
        replacementPassword = submitted.password;
        if (fault === 'retention-response-write-failure') retentionWriteArmed = true;
        assert.deepEqual(Object.keys(submitted), ['password']);
        assert.match(submitted.password, /^[A-Za-z0-9_-]{32}aA1!$/);
        assert.notEqual(submitted.password, initialPassword);
        if (fault === 'reset-lost') return { status: 200, payload: '{' };
        if (fault === 'wrong-user') return json(200, { ...seed, id: randomUUID() });
      }
      if (index === 7 || index === 8) {
        if (index === 8 && fault === 'session-still-valid') return json(200, seed);
        return json(403, {
          code: fault === 'legacy-error' ? 403 : fault === 'conflicting-code' ? 'bad_jwt' : 'session_not_found',
          error_code: 'session_not_found', msg: 'Session from session_id claim in JWT does not exist'
        });
      }
      if (index === 5 && fault === 'installation-changed-after-five') {
        observedInstallationDigest = hash('synthetic-replaced-installation');
      }
      if (index === 2 && fault === 'creation-201') return json(201, seed);
      if (index === 9 && fault === 'deletion-204') return { status: 204, payload: '' };
      return json(200, index === 9 ? {} : seed);
    }
    function beforeSecureConnect() {
      if (opened.at(-1) !== 'api.supabase.com' && ++authSockets === 6) {
        if (fault === 'expired-at-send') t.mock.method(Date, 'now', () => Date.parse(envelope.statement.expiresAt));
        if (fault === 'cancelled-at-send') controller.abort();
        if (fault === 'retention-write-failure') retentionWriteArmed = true;
      }
    }
    const result = await socketScenario.run({ opened, nonemptyWrites, reply, beforeSecureConnect }, () =>
      native.executeAdmittedRun(envelope, s.trust, { fixtureFault: null, input: io.input, output: io.output,
        readExecution: () => s.execution, ...(installationDigest === null ? {} : {
          installationDigest, readInstallation: () => ({ installationDigest: observedInstallationDigest }) }) }));
    if (replyError) throw replyError;
    const passed = ['accepted', 'legacy-error', 'creation-201', 'deletion-204'].includes(fault);
    assert.equal(authCalls.length, passed || fault === 'invalid-final-absence' ? 10 :
      { 'expired-jwt': 4, 'expired-at-send': 5, 'cancelled-at-send': 5,
        'installation-changed-after-five': 5, 'retention-write-failure': 5,
        'retention-response-write-failure': 6, 'reset-lost': 6, 'wrong-user': 6,
        'session-still-valid': 8 }[fault] ?? 7);
    if (fault.startsWith('retention-')) {
      // A poisoned journal deliberately refuses an in-process report. Reopen
      // below to verify exact durable accounting instead of trusting a fallback.
      assert.equal(result.evidenceRequestsAdmitted, 0);
      assert.equal(result.consumed, null);
      assert.equal(result.dispatchesAdmitted, 6);
    } else {
      assert.equal(result.evidenceRequestsAdmitted, phases.length);
    }
    if (fault === 'session-still-valid') assert.equal(result.consumed, 8);
    for (let i = 1; i < sendTimes.length; i++) assert.ok(sendTimes[i] - sendTimes[i - 1] >= 995);
    const journal = reopenOfflineRecoveryJournal({ directory: s.directory, projectRef: TEMP_AUTH_PROJECT, runId });
    try {
      const report = journal.report();
      assert.equal(result.status, passed ? 'TEMP_AUTH_SESSION_RESET_PILOT_PASS' : 'RECOVERY_REQUIRED',
        JSON.stringify({ phases, statuses: report.attempts.map(a => a.httpStatus), residual: report.residual,
          evidence: report.sessionResetEvidence.map(e => e.outcome), journal: report.status,
          seed: report.seeds[0]?.state }));
      assert.equal(report.status, passed ? 'CLEANUP_VERIFIED_SUCCESS' : 'RECOVERY_REQUIRED');
      assert.deepEqual(report.sessionResetEvidence.map(entry => entry.phase), phases);
      assert.equal(report.residual.volatileInventory, !passed);
      if (!passed && fault !== 'invalid-final-absence') assert.equal(authCalls.some(call => call.startsWith('DELETE')), false);
      if (passed) {
        assert.deepEqual(report.attempts.map(attempt => attempt.httpStatus), [404, fault === 'creation-201' ? 201 : 200, 200, 200, 200, 200, 403, 403, fault === 'deletion-204' ? 204 : 200, 404]);
        assert.deepEqual(report.sessionResetRejections.map(entry => [entry.ordinal, entry.providerCode]),
          [[7, 'session_not_found'], [8, 'session_not_found']]);
      }
    } finally { journal.close(); }
    const inspection = inspectSessionResetEvidenceJournal({ directory: s.directory, projectRef: TEMP_AUTH_PROJECT, runId });
    if (passed) {
      assert.equal(inspection.evidenceStatus, 'COMPLETE_RUNTIME_ATTESTATION');
      assert.equal(inspection.packet.records.length, 13);
      const acceptance = verifySessionResetRetainedAuthorization({ inspection, envelope, trustedTrust: s.trust,
        trustedOwnerKeySha256: s.trust.ownerKeySha256, trustedExecution: s.execution, expectedWire: 'hosted',
        ...(installationDigest === null ? {} : { trustedInstallationDigest: installationDigest }) });
      assert.equal(acceptance.status, 'SIGNED_RUNTIME_ATTESTATION_VERIFIED');
      const independentlyReconstructed = anchorDirectory === null
        ? JSON.parse(JSON.stringify(independentAnchor))
        : JSON.parse(readFileSync(join(anchorDirectory, runId + '.json'), 'utf8'));
      assert.equal(verifySessionResetRetainedAuthorization({ inspection: JSON.parse(JSON.stringify(inspection)),
        envelope: JSON.parse(JSON.stringify(envelope)), ...independentlyReconstructed }).status,
      'SIGNED_RUNTIME_ATTESTATION_VERIFIED');
      if (installationDigest !== null) assert.throws(() => verifySessionResetRetainedAuthorization({
        inspection, envelope, trustedTrust: s.trust, trustedOwnerKeySha256: s.trust.ownerKeySha256,
        trustedExecution: s.execution, expectedWire: 'hosted'
      }), /RETAINED_AUTHORIZATION_SCOPE/);
      if (installationDigest === null) assert.throws(() => verifySessionResetRetainedAuthorization({
        inspection, envelope, ...independentAnchor, trustedInstallationDigest: hash('foreign-install')
      }), /RETAINED_AUTHORIZATION_SCOPE/);
      else for (const invalidPin of [null, 'invalid', hash('foreign-install')]) {
        assert.throws(() => verifySessionResetRetainedAuthorization({ inspection, envelope,
          ...independentAnchor, trustedInstallationDigest: invalidPin }), /RETAINED_AUTHORIZATION_SCOPE/);
      }
      const retained = JSON.stringify(inspection.packet);
      assert.equal(retained.includes(accessToken), false);
      assert.equal(retained.includes(initialPassword), false);
      assert.equal(retained.includes(replacementPassword), false);
      assert.equal(retained.includes(synthetic[0]), false);
      assert.equal(retained.includes(synthetic[1]), false);
      assert.equal(retained.includes(evidenceCredential), false);
      // Explicitly opt-in test-only export contains synthetic metadata and public
      // verification artifacts. Production code never consults this variable.
      if (process.env.TIO_RETENTION_FIXTURE_DIRECTORY) {
        const destination = join(process.env.TIO_RETENTION_FIXTURE_DIRECTORY, runId);
        mkdirSync(destination, { recursive: true, mode: 0o700 });
        writeFileSync(join(destination, 'packet.json'), JSON.stringify(inspection.packet), { mode: 0o600 });
        writeFileSync(join(destination, 'envelope.json'), JSON.stringify(envelope), { mode: 0o600 });
        writeFileSync(join(destination, 'public-trust.json'), JSON.stringify(s.trust), { mode: 0o600 });
        writeFileSync(join(destination, 'execution.json'), JSON.stringify(s.execution), { mode: 0o600 });
        writeFileSync(join(destination, 'canonical-payload.bin'), tempAuthLivePayload(envelope.statement), { mode: 0o600 });
        writeFileSync(join(destination, 'signature.bin'), Buffer.from(envelope.signature, 'base64url'), { mode: 0o600 });
        copyFileSync(join(s.directory, runId + '.sqlite'), join(destination, runId + '.sqlite'));
        writeFileSync(join(destination, 'provenance.json'), JSON.stringify({ evidenceClass: 'OFFLINE_SYNTHETIC_NATIVE_SOCKET', scenario: fault,
          requestCount: authCalls.length, managementPhases: phases, hostedAuthRequests: 0 }), { mode: 0o600 });
      }
    } else {
      assert.equal(inspection.status, 'RECOVERY_REQUIRED');
      assert.equal(inspection.evidenceStatus, 'INCOMPLETE');
      if (fault.startsWith('retention-')) {
        assert.equal(retentionWriteFailed, true);
        assert.equal(authCalls.some(call => call.startsWith('DELETE')), false);
        assert.equal(inspection.packet.records.length, fault === 'retention-write-failure' ? 5 : 6);
        assert.equal(inspection.packet.journal.attempts.length, 6);
        assert.equal(inspection.packet.journal.attempts[5].outcome, 'pending');
      }
    }
  })));
});

test('native reset accepts only the owned UUID and exact password-only body', () => {
  const userId = randomUUID();
  const seed = { userId, email: 'tio-test-h5-' + userId + '@proof.invalid',
    password: 'i'.repeat(32) + 'aA1!', resetPassword: 'r'.repeat(32) + 'aA1!' };
  const exact = TEMP_AUTH_ORIGIN + '/auth/v1/admin/users/' + userId;
  const body = JSON.stringify({ password: seed.resetPassword });
  const prepare = (url, request, purpose = TEMP_AUTH_SESSION_RESET_PURPOSE) =>
    prepareTempAuthHostedRequest(seed, 'PUT', url, request, purpose);
  const prepared = prepare(exact, body);
  assert.equal(prepared.keyKind, 'secret');
  assert.equal(prepared.usesSession, false);
  assert.throws(() => prepare(exact, body, TEMP_AUTH_REFRESH_PURPOSE), /OUTSIDE_ALLOWLIST/);
  assert.throws(() => prepare(exact + '?scope=global', body), /OUTSIDE_ALLOWLIST/);
  assert.throws(() => prepare(TEMP_AUTH_ORIGIN + '/auth/v1/admin/users/' + randomUUID(), body), /OUTSIDE_ALLOWLIST/);
  for (const invalid of [{ password: seed.password }, { password: seed.resetPassword, email: seed.email }, null]) {
    assert.throws(() => prepare(exact, JSON.stringify(invalid)), /RESET_REQUEST_BODY_MISMATCH/);
  }
  assert.throws(() => prepareTempAuthHostedRequest(seed, 'POST', TEMP_AUTH_ORIGIN + '/auth/v1/logout?scope=local',
    null, TEMP_AUTH_SESSION_RESET_PURPOSE), /OUTSIDE_ALLOWLIST/);
});

function setup(t, purpose = 'TEMP_AUTH_HOOK_01_SESSION_01') {
  const parent = realpathSync.native(tmpdir());
  const directory = realpathSync.native(mkdtempSync(join(parent, 'tio-gate3a-')));
  t.after(() => {
    assert.ok(resolve(directory).startsWith(parent + sep));
    rmSync(directory, { recursive: true, force: true });
  });
  const now = Date.now();
  const iso = time => new Date(time).toISOString();
  const trust = {
    ownerPublicKey: keys.publicKey.export({ format: 'pem', type: 'spki' }),
    ownerKeySha256: hash(keys.publicKey.export({ format: 'der', type: 'spki' })),
    operator: 'synthetic-operator', journalDirectory: directory, baseHead: 'a'.repeat(40),
    reviewedHead: 'b'.repeat(40), mergedHead: 'c'.repeat(40), runtimeDigest: 'd'.repeat(64), tree: 'e'.repeat(40)
  };
  const execution = { operator: trust.operator, head: trust.mergedHead, digest: trust.runtimeDigest,
    reviewedTree: trust.tree, mergedTree: trust.tree, mergeParent: trust.baseHead };
  const preflight = {
    projectRef: TEMP_AUTH_PROJECT, observedAt: iso(now - 2000), catalogEvidenceDigest: 'f'.repeat(64),
    authConfig: {
      disable_signup: true, external_email_magic_link_disabled: true, jwt_exp: 300,
      hook_custom_access_token_enabled: true, hook_send_email_enabled: true,
      hook_custom_access_token_uri: 'pg-functions://postgres/private_auth/custom_access_token_hook',
      hook_send_email_uri: 'pg-functions://postgres/private_auth/send_email_hook'
    }
  };
  const base = {
    projectRef: TEMP_AUTH_PROJECT, purpose, operator: trust.operator,
    runId: 'h4-' + randomUUID(), baseHead: trust.baseHead, reviewedHead: trust.reviewedHead, mergedHead: trust.mergedHead,
    runtimeDigest: trust.runtimeDigest, tree: trust.tree, journalDirectoryDigest: hash(directory),
    issuedAt: iso(now - 1000), expiresAt: iso(now + 25_000), preflightAt: preflight.observedAt,
    preflightDigest: tempAuthPreflightDigest(preflight), publishableDigest: hash(synthetic[0]), secretDigest: hash(synthetic[1])
  };
  function authorization(overrides = {}, signer = keys.privateKey) {
    const statement = { ...base, ...overrides };
    return { statement, preflight, signature: sign(null, tempAuthLivePayload(statement), signer).toString('base64url') };
  }
  return { directory, now, iso, trust, execution, preflight, base, authorization };
}

function tty(values = synthetic) {
  const input = new PassThrough();
  input.isTTY = true;
  input.isRaw = false;
  input.setRawMode = flag => { input.isRaw = flag; };
  let index = 0;
  const transcript = [];
  const output = { write(text) {
    transcript.push(text);
    if (text.includes('key (hidden)') && index < values.length) {
      const value = values[index++];
      queueMicrotask(() => input.write(Buffer.from(value + '\r')));
    }
  } };
  return { input, output, transcript };
}

function installationFixture(trust) {
  const trustBytes = Buffer.from(JSON.stringify(trust));
  const identity = { dev: '101', ino: '202' };
  const transactionId = randomUUID();
  const tail = [TEMP_AUTH_PROJECT, trust.ownerKeySha256, trust.operator, trust.journalDirectory,
    trust.baseHead, trust.reviewedHead, trust.mergedHead, trust.tree, trust.runtimeDigest];
  const receipt = ['tio-temp-trust-receipt-v2', transactionId, hash(trustBytes), hash('proposal'),
    hash('manifest'), identity.dev, identity.ino, ...tail];
  const receiptBytes = Buffer.from(JSON.stringify(receipt));
  const acknowledgement = ['tio-temp-trust-install-v2', transactionId, randomUUID(),
    hash(trustBytes), hash(receiptBytes), identity.dev, identity.ino, ...tail];
  const acknowledgementBytes = Buffer.from(JSON.stringify(acknowledgement));
  return { trustBytes, receiptBytes, acknowledgementBytes, identity, receipt, acknowledgement,
    digest: hash(acknowledgementBytes) };
}

if (process.env.TIO_PR62_FILESYSTEM === '1') test('PR62 native Linux filesystem admission', async t => {
  assert.equal(process.platform, 'linux');
  assert.equal(process.getuid(), 0);
  assert.deepEqual(readdirSync('/etc/tio-workspace'), []);
  const s = setup(t, TEMP_AUTH_SESSION_RESET_PURPOSE);
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const parent = execFileSync('git', ['rev-parse', 'HEAD^'], { encoding: 'utf8' }).trim();
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim();
  const reviewed = execFileSync('git', ['rev-parse', 'refs/pr62/synthetic-reviewed'], { encoding: 'utf8' }).trim();
  assert.notEqual(reviewed, head);
  assert.equal(execFileSync('git', ['rev-parse', reviewed + '^{tree}'], { encoding: 'utf8' }).trim(), tree);
  const runtime = readTempAuthRuntimeIdentity();
  assert.equal(runtime.runtimeHead, head);
  const trust = { ...s.trust, operator: 'node', baseHead: parent, reviewedHead: reviewed,
    mergedHead: head, tree, runtimeDigest: runtime.runtimeDigest };
  assert.equal(statSync(s.directory).mode & 0o777, 0o700);
  chownSync(s.directory, 1000, 1000);
  const root = '/etc/tio-workspace';
  const trustPath = join(root, 'temp-auth-live-trust.json');
  const receiptPath = join(root, 'temp-auth-install-receipt.json');
  const ackPath = join(root, 'temp-auth-install-ack.json');
  const trustBytes = Buffer.from(JSON.stringify(trust));
  writeFileSync(trustPath, trustBytes, { flag: 'wx', mode: 0o644 });
  let identity = statSync(trustPath, { bigint: true });
  const tail = [TEMP_AUTH_PROJECT, trust.ownerKeySha256, trust.operator, trust.journalDirectory,
    trust.baseHead, trust.reviewedHead, trust.mergedHead, trust.tree, trust.runtimeDigest];
  const transactionId = randomUUID();
  let receiptBytes = Buffer.from(JSON.stringify(['tio-temp-trust-receipt-v2', transactionId,
    hash(trustBytes), hash('proposal'), hash('manifest'), identity.dev.toString(), identity.ino.toString(), ...tail]));
  writeFileSync(receiptPath, receiptBytes, { flag: 'wx', mode: 0o644 });
  let ackBytes = Buffer.from(JSON.stringify(['tio-temp-trust-install-v2', transactionId, randomUUID(),
    hash(trustBytes), hash(receiptBytes), identity.dev.toString(), identity.ino.toString(), ...tail]));
  writeFileSync(ackPath, ackBytes, { flag: 'wx', mode: 0o644 });
  const envelopePath = join(realpathSync.native(tmpdir()), 'tio-pr62-' + randomUUID() + '.json');
  t.after(() => { unlinkSync(envelopePath); for (const path of [ackPath, receiptPath, trustPath])
    if (readdirSync(root).includes(path.split('/').at(-1))) unlinkSync(path); });
  const statement = { ...s.base, operator: 'node', baseHead: parent, reviewedHead: reviewed,
    mergedHead: head, tree, runtimeDigest: runtime.runtimeDigest,
    evidenceDigest, installationDigest: hash(ackBytes) };
  const envelope = { statement, preflight: s.preflight,
    signature: sign(null, tempAuthLivePayload(statement), keys.privateKey).toString('base64url') };
  writeFileSync(envelopePath, JSON.stringify(envelope), { flag: 'wx', mode: 0o600 });
  chownSync(envelopePath, 1000, 1000);
  const run = () => spawnSync('runuser', ['-u', 'node', '--', 'node',
    'experiments/task06i/temp-auth-launcher.mjs', '--live', envelopePath],
  { encoding: 'utf8', timeout: 15_000, env: { PATH: process.env.PATH, HOME: '/home/node' } });
  const incomplete = () => { const result = run(); assert.equal(result.status, 1);
    assert.match(result.stderr, /TEMP_AUTH_ADMISSION_BLOCKED/);
    assert.deepEqual(readdirSync(s.directory), []); };
  const rejectWith = async (name, change, restore) => t.test(name, () => {
    change();
    try { incomplete(); } finally { restore(); }
  });
  await rejectWith('missing acknowledgement', () => unlinkSync(ackPath),
    () => writeFileSync(ackPath, ackBytes, { flag: 'wx', mode: 0o644 }));
  await rejectWith('missing receipt', () => unlinkSync(receiptPath),
    () => writeFileSync(receiptPath, receiptBytes, { flag: 'wx', mode: 0o644 }));
  await rejectWith('missing trust', () => unlinkSync(trustPath),
    () => writeFileSync(trustPath, trustBytes, { flag: 'wx', mode: 0o644 }));
  // Recreating the trust file changes its inode. Refresh both public bindings and
  // the synthetic signed pin, instead of weakening the identity check.
  identity = statSync(trustPath, { bigint: true });
  receiptBytes = Buffer.from(JSON.stringify(['tio-temp-trust-receipt-v2', transactionId,
    hash(trustBytes), hash('proposal'), hash('manifest'), identity.dev.toString(), identity.ino.toString(), ...tail]));
  writeFileSync(receiptPath, receiptBytes);
  ackBytes = Buffer.from(JSON.stringify(['tio-temp-trust-install-v2', transactionId, randomUUID(),
    hash(trustBytes), hash(receiptBytes), identity.dev.toString(), identity.ino.toString(), ...tail]));
  writeFileSync(ackPath, ackBytes);
  statement.installationDigest = hash(ackBytes);
  envelope.signature = sign(null, tempAuthLivePayload(statement), keys.privateKey).toString('base64url');
  writeFileSync(envelopePath, JSON.stringify(envelope));
  await rejectWith('wrong owner', () => chownSync(receiptPath, 1000, 1000),
    () => chownSync(receiptPath, 0, 0));
  await rejectWith('wrong group', () => chownSync(receiptPath, 0, 1000),
    () => chownSync(receiptPath, 0, 0));
  await rejectWith('unsafe file permissions', () => chmodSync(ackPath, 0o666),
    () => chmodSync(ackPath, 0o644));
  await rejectWith('unsafe ancestor permissions', () => chmodSync(root, 0o777),
    () => chmodSync(root, 0o755));
  await rejectWith('unexpected directory entry', () => writeFileSync(join(root, 'extra'), 'x'),
    () => unlinkSync(join(root, 'extra')));
  await rejectWith('symlink receipt', () => { unlinkSync(receiptPath); symlinkSync(trustPath, receiptPath); },
    () => { unlinkSync(receiptPath); writeFileSync(receiptPath, receiptBytes, { flag: 'wx', mode: 0o644 }); });
  await t.test('hardlink rejected by native file loader', async () => {
    const native = await loadSocketTestAdmission();
    const original = join(realpathSync.native(tmpdir()), 'tio-pr62-link-' + randomUUID());
    const alias = original + '.alias';
    writeFileSync(original, receiptBytes, { flag: 'wx', mode: 0o644 });
    try {
      linkSync(original, alias);
      assert.equal(statSync(original).nlink, 2);
      assert.throws(() => native.readNativePinnedRootFile(original, 2048), /INSTALLATION_INCOMPLETE/);
    } finally { if (readdirSync(tmpdir()).includes(alias.split('/').at(-1))) unlinkSync(alias);
      unlinkSync(original); }
  });
  const originalReceipt = readFileSync(receiptPath);
  const wrongReceipt = JSON.parse(originalReceipt);
  wrongReceipt[5] = (identity.dev + 1n).toString();
  await rejectWith('filesystem identity mismatch', () => writeFileSync(receiptPath, JSON.stringify(wrongReceipt)),
    () => writeFileSync(receiptPath, originalReceipt));
  const originalEnvelope = readFileSync(envelopePath);
  await rejectWith('missing signed installation pin', () => {
    const changed = { ...envelope, statement: { ...statement } };
    delete changed.statement.installationDigest;
    writeFileSync(envelopePath, JSON.stringify(changed));
  }, () => writeFileSync(envelopePath, originalEnvelope));
  await rejectWith('incorrect signed installation pin', () => {
    const changedStatement = { ...statement, installationDigest: '0'.repeat(64) };
    writeFileSync(envelopePath, JSON.stringify({ statement: changedStatement, preflight: s.preflight,
      signature: sign(null, tempAuthLivePayload(changedStatement), keys.privateKey).toString('base64url') }));
  }, () => writeFileSync(envelopePath, originalEnvelope));
  const oldReceipt = JSON.parse(originalReceipt);
  oldReceipt[0] = 'tio-temp-trust-receipt-v1';
  await rejectWith('legacy installation rejection', () => writeFileSync(receiptPath, JSON.stringify(oldReceipt)),
    () => writeFileSync(receiptPath, originalReceipt));
  for (const replacement of ['before first Auth dispatch', 'during execution']) await t.test(
    'installation replacement ' + replacement, async () => {
    chownSync(s.directory, 0, 0);
    const native = await loadSocketTestAdmission();
    const scopeStatement = { ...statement, purpose: TEMP_AUTH_OTP_REHEARSAL, runId: 'h4-' + randomUUID() };
    const scopeEnvelope = { statement: scopeStatement, preflight: s.preflight,
      signature: sign(null, tempAuthLivePayload(scopeStatement), keys.privateKey).toString('base64url') };
    const execution = { operator: 'node', head, digest: runtime.runtimeDigest,
      reviewedTree: tree, mergedTree: tree, mergeParent: parent };
    const io = tty([...synthetic, evidenceCredential]);
    const opened = [];
    const nonemptyWrites = [];
    let authWrites = 0;
    const replace = () => {
      const changed = JSON.parse(ackBytes);
      changed[2] = randomUUID();
      writeFileSync(ackPath, JSON.stringify(changed));
    };
    const reply = (options, headers, body) => {
      if (options.hostname !== 'api.supabase.com') {
        assert.equal(replacement, 'during execution');
        authWrites++;
        assert.equal(options.hostname, TEMP_AUTH_PROJECT + '.supabase.co');
        assert.equal(options.path, '/auth/v1/otp');
        replace();
        return { status: 422, payload: JSON.stringify({ code: 'email_provider_disabled',
          message: 'Login with magic link is disabled' }) };
      }
      assert.equal(options.method, 'POST');
      assert.match(headers, /^authorization: Bearer localFixtureOnlyEvidence12345678$/im);
      const [projectRef, purpose, runId, phase, email, userId, nonce] = JSON.parse(body).parameters;
      assert.equal(projectRef, TEMP_AUTH_PROJECT);
      assert.equal(purpose, TEMP_AUTH_OTP_REHEARSAL);
      assert.equal(runId, scopeStatement.runId);
      assert.equal(phase, 'before');
      if (replacement === 'before first Auth dispatch') replace();
      return { status: 201, payload: JSON.stringify([{ projectRef, purpose, runId, phase, email, userId,
        nonce, observedAt: Date.now(), authoritative: true, users: 0, foreignUser: false, sessions: false }]) };
    };
    try {
      const result = await socketScenario.run({ opened, nonemptyWrites, reply, beforeSecureConnect() {} }, () =>
        native.executeAdmittedRun(scopeEnvelope, trust, { fixtureFault: null, input: io.input,
          output: io.output, readExecution: () => execution, readInstallation: native.readNativeOwnerTrust,
          installationDigest: hash(ackBytes) }));
      assert.equal(result.status, 'RECOVERY_REQUIRED');
      assert.deepEqual(opened, replacement === 'during execution'
        ? ['api.supabase.com', TEMP_AUTH_PROJECT + '.supabase.co'] : ['api.supabase.com']);
      assert.ok(nonemptyWrites.length > 0);
      assert.deepEqual([...new Set(nonemptyWrites)], opened);
      assert.equal(authWrites, replacement === 'during execution' ? 1 : 0);
      assert.equal(result.dispatchesAdmitted, authWrites);
    } finally { writeFileSync(ackPath, ackBytes); chownSync(s.directory, 1000, 1000); }
  });
  await t.test('acknowledged installation without authorization remains unused', () => {
    const count = readdirSync(s.directory).length;
    const absentEnvelope = join(realpathSync.native(tmpdir()), 'tio-pr62-absent-' + randomUUID() + '.json');
    const result = spawnSync('runuser', ['-u', 'node', '--', 'node',
      'experiments/task06i/temp-auth-launcher.mjs', '--live', absentEnvelope],
    { encoding: 'utf8', timeout: 15_000, env: { PATH: process.env.PATH, HOME: '/home/node' } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /TEMP_AUTH_ADMISSION_BLOCKED/);
    assert.equal(readdirSync(s.directory).length, count);
  });
  const journalsBeforePositive = readdirSync(s.directory).length;
  const complete = run();
  assert.equal(complete.status, 1);
  assert.equal(complete.stderr, '');
  const admitted = JSON.parse(complete.stdout);
  assert.equal(admitted.status, 'RECOVERY_REQUIRED');
  assert.equal(admitted.dispatchesAdmitted, 0);
  assert.equal(readdirSync(s.directory).length > journalsBeforePositive, true,
    'complete signed installation must pass native admission and consume the run before masked TTY');
});

test('LIVE installation requires exact root-file identity and canonical acknowledged binding', t => {
  const s = setup(t);
  const trust = { ...s.trust, journalDirectory: '/gate3b/journal' };
  const fixture = installationFixture(trust);
  const verify = (trustBytes = fixture.trustBytes, receiptBytes = fixture.receiptBytes,
    acknowledgementBytes = fixture.acknowledgementBytes, identity = fixture.identity) =>
    verifyTempAuthTrustInstallation(trustBytes, receiptBytes, acknowledgementBytes, identity);
  assert.equal(verify().installationDigest, fixture.digest);
  assert.equal(verify().transactionId, fixture.receipt[1]);
  assert.throws(() => verify(fixture.trustBytes, null), /INSTALLATION_INCOMPLETE/);
  assert.throws(() => verify(fixture.trustBytes, fixture.receiptBytes, null), /INSTALLATION_INCOMPLETE/);
  assert.throws(() => verify(fixture.trustBytes, fixture.receiptBytes,
    Buffer.concat([fixture.acknowledgementBytes, Buffer.from('\n')])), /INSTALLATION_INCOMPLETE/);
  assert.throws(() => verify(fixture.trustBytes, fixture.receiptBytes,
    Buffer.from(JSON.stringify([...fixture.acknowledgement.slice(0, -1), '0'.repeat(64)]))),
  /INSTALLATION_INCOMPLETE/);
  assert.throws(() => verify(fixture.trustBytes, fixture.receiptBytes,
    Buffer.from(JSON.stringify([...fixture.acknowledgement.slice(0, 2), 'not-a-uuid',
      ...fixture.acknowledgement.slice(3)]))), /INSTALLATION_INCOMPLETE/);
  assert.throws(() => verify(fixture.trustBytes, fixture.receiptBytes,
    Buffer.from(JSON.stringify(['tio-temp-trust-install-v2', randomUUID(),
      ...fixture.acknowledgement.slice(2)]))), /INSTALLATION_INCOMPLETE/);
  assert.throws(() => verify(fixture.trustBytes, fixture.receiptBytes,
    Buffer.from(JSON.stringify([...fixture.acknowledgement.slice(0, 4), '0'.repeat(64),
      ...fixture.acknowledgement.slice(5)]))), /INSTALLATION_INCOMPLETE/);
  assert.throws(() => verify(fixture.trustBytes, fixture.receiptBytes, fixture.acknowledgementBytes,
    { dev: fixture.identity.dev, ino: '203' }), /INSTALLATION_INCOMPLETE/);
  assert.throws(() => verify(Buffer.from(JSON.stringify({ ...trust, runtimeDigest: '0'.repeat(64) }))),
    /INSTALLATION_INCOMPLETE/);
  assert.throws(() => verify(Buffer.from(JSON.stringify({ ...trust, ownerKeySha256: '0'.repeat(64) }))),
    /INSTALLATION_INCOMPLETE/);
  assert.throws(() => verify(fixture.trustBytes,
    Buffer.from(JSON.stringify([...fixture.receipt.slice(0, 3), '0'.repeat(64), ...fixture.receipt.slice(4)]))),
  /INSTALLATION_INCOMPLETE/);
  assert.throws(() => verify(fixture.trustBytes,
    Buffer.from(JSON.stringify([...fixture.receipt.slice(0, 5), '102', ...fixture.receipt.slice(6)]))),
  /INSTALLATION_INCOMPLETE/);
});

test('native signed scope binds the exact installation and legacy scope cannot meet it', t => {
  const s = setup(t, TEMP_AUTH_SESSION_RESET_PURPOSE);
  const fixture = installationFixture(s.trust);
  const v2 = s.authorization({ evidenceDigest, installationDigest: fixture.digest });
  const verify = (envelope, required = fixture.digest) =>
    verifyTempAuthLiveAuthorization(envelope, s.trust, s.execution, s.now, required);
  assert.equal(verify(v2).installationDigest, fixture.digest);
  assert.throws(() => verify(s.authorization({ evidenceDigest })), /AUTHORIZATION_SCOPE/);
  assert.throws(() => verify(s.authorization({ evidenceDigest, installationDigest: '0'.repeat(64) })),
    /AUTHORIZATION_SCOPE/);
  assert.throws(() => verify({ ...v2, statement: { ...v2.statement, installationDigest: '0'.repeat(64) } }),
    /AUTHORIZATION_SCOPE|OWNER_SIGNATURE/);
  assert.throws(() => verify(v2, hash('foreign-install')), /AUTHORIZATION_SCOPE/);
  assert.equal(verifyTempAuthLiveAuthorization(s.authorization({ evidenceDigest }),
    s.trust, s.execution, s.now).installationDigest, null);
  assert.throws(() => verifyTempAuthLiveAuthorization(s.authorization({ evidenceDigest,
    installationDigest: 'invalid' }), s.trust, s.execution, s.now), /AUTHORIZATION_SCOPE/);
});

if (['--gate3a-crash-fixture', '--hook02-crash-fixture', '--bypass-crash-fixture', '--session-reset-crash-fixture',
  '--bypass-evidence-crash-fixture'].includes(process.argv[2])) {
  const crashOrdinal = { '--gate3a-crash-fixture': 2, '--hook02-crash-fixture': 5,
    '--bypass-crash-fixture': 1, '--bypass-evidence-crash-fixture': 1, '--session-reset-crash-fixture': 6 }[process.argv[2]];
  const { auth, trust, execution } = JSON.parse(readFileSync(0, 'utf8'));
  const prepare = DatabaseSync.prototype.prepare;
  DatabaseSync.prototype.prepare = function (...args) {
    const statement = prepare.apply(this, args);
    if (!args[0].startsWith('UPDATE journal SET payload')) return statement;
    return { run(...params) {
      const event = JSON.parse(params[0])[4].at(-1);
      const result = statement.run(...params);
      if (event[0] === 'dispatch' && event[1] === crashOrdinal) process.kill(process.pid, 'SIGKILL');
      return result;
    } };
  };
  const io = tty([...synthetic, evidenceCredential]);
  await rehearseTempAuthLiveAdmission(auth, trust, execution, 'none', io.input, io.output);
  process.exit(71);
}

test('Gate 3A requires the pinned Ed25519 key and signed exact scope', t => {
  const s = setup(t);
  const verify = raw => verifyTempAuthLiveAuthorization(raw, s.trust, s.execution, s.now);
  assert.equal(verify(s.authorization()).runId, s.base.runId);
  assert.throws(() => verify(null));
  const otherSigner = generateKeyPairSync('ed25519');
  assert.throws(() => verify(s.authorization({}, otherSigner.privateKey)), /OWNER_SIGNATURE/);
  assert.throws(() => verifyTempAuthLiveAuthorization(s.authorization(),
    { ...s.trust, ownerKeySha256: '0'.repeat(64) }, s.execution, s.now), /OWNER_SIGNATURE/);
  for (const overrides of [
    { projectRef: 'other' }, { purpose: 'other' }, { operator: 'other' }, { runId: 'other' },
    { reviewedHead: s.trust.mergedHead }, { tree: '0'.repeat(40) }, { runtimeDigest: '0'.repeat(64) },
    { journalDirectoryDigest: '0'.repeat(64) }, { publishableDigest: 'not-a-digest' },
    { secretDigest: s.base.publishableDigest }, { expiresAt: s.iso(s.now) },
    { issuedAt: s.iso(s.now + 1000) }, { preflightDigest: '0'.repeat(64) }
  ]) assert.throws(() => verify(s.authorization(overrides)), /AUTHORIZATION_SCOPE/);
  for (const overrides of [
    { reviewedTree: 'a'.repeat(40) }, { mergedTree: 'a'.repeat(40) }, { mergeParent: '0'.repeat(40) },
    { head: s.trust.reviewedHead }, { operator: 'other' }
  ]) assert.throws(() => verifyTempAuthLiveAuthorization(s.authorization(), s.trust,
    { ...s.execution, ...overrides }, s.now), /AUTHORIZATION_SCOPE/);
});

test('Gate 3A rejects old runtime identities and stale or changed preflight', t => {
  const s = setup(t);
  for (const digest of [
    '38f1f697dad9026c7d5a588376bddfe503a21477a7833c582c60575be943f6a4',
    '8262d08316f6e367da39d92616a52ffd15e0fa74da42af21be38f3980a7c0979'
  ]) assert.throws(() => verifyTempAuthLiveAuthorization(s.authorization({ runtimeDigest: digest }),
    { ...s.trust, runtimeDigest: digest }, { ...s.execution, digest }, s.now), /AUTHORIZATION_SCOPE/);
  const stale = { ...s.preflight, observedAt: s.iso(s.now - 300_000) };
  assert.throws(() => verifyTempAuthLiveAuthorization({
    ...s.authorization({ preflightAt: stale.observedAt, preflightDigest: tempAuthPreflightDigest(stale) }), preflight: stale
  }, s.trust, s.execution, s.now), /AUTHORIZATION_SCOPE/);
  assert.throws(() => verifyTempAuthLiveAuthorization({
    ...s.authorization(), preflight: { ...s.preflight, authConfig: { ...s.preflight.authConfig, jwt_exp: 301 } }
  }, s.trust, s.execution, s.now), /PREFLIGHT_MISMATCH/);
});

test('Gate 3A authenticates receipt identity once and excludes unissued receipts from native HTTPS', async () => {
  const store = createTempAuthDispatchReceiptStore();
  const item = Object.freeze({ ordinal: 1 });
  const receipt = store.issue(item);
  await assert.rejects(dispatchTempAuthHostedRequest({ authority: receipt }), /LIVE_BLOCKED/);
  assert.equal(store.consume(receipt), item);
  assert.throws(() => store.consume(receipt), /LIVE_BLOCKED/);
  assert.throws(() => createTempAuthDispatchReceiptStore().consume(receipt), /LIVE_BLOCKED/);
});

test('Gate 3A consumes a signed run once and proves the eight-request sequence through inert responses', async t => {
  const s = setup(t);
  const auth = s.authorization();
  const io = tty();
  const pending = rehearseTempAuthLiveAdmission(auth, s.trust, s.execution, 'none', io.input, io.output);
  const duplicate = tty();
  await assert.rejects(rehearseTempAuthLiveAdmission(auth, s.trust, s.execution, 'none',
    duplicate.input, duplicate.output), /RECOVERY_JOURNAL_BUSY|EEXIST/);
  assert.equal(duplicate.transcript.length, 0);
  const report = await pending;
  assert.deepEqual(report, { runId: s.base.runId, recoveryOperator: s.trust.operator,
    status: 'OFFLINE_GATE3A_PASS', dispatchesAdmitted: 8, consumed: 8 });
  await assert.rejects(rehearseTempAuthLiveAdmission(auth, s.trust, s.execution, 'none',
    duplicate.input, duplicate.output), /EEXIST/);
  assert.equal(duplicate.transcript.length, 0);
  const bytes = readFileSync(join(s.directory, s.base.runId + '.sqlite'));
  assert.ok(synthetic.every(value => !bytes.includes(value) && !io.transcript.join('').includes(value)));
  const journal = reopenOfflineRecoveryJournal({ directory: s.directory, projectRef: TEMP_AUTH_PROJECT, runId: s.base.runId });
  try {
    assert.equal(journal.report().status, 'CLEANUP_VERIFIED_SUCCESS');
  } finally {
    journal.close();
  }
});

test('HOOK-02 requires a separate signed purpose and completes one rotated refresh in nine offline requests', async t => {
  const s = setup(t, TEMP_AUTH_REFRESH_PURPOSE);
  const auth = s.authorization();
  assert.equal(verifyTempAuthLiveAuthorization(auth, s.trust, s.execution, s.now).purpose, TEMP_AUTH_REFRESH_PURPOSE);
  assert.throws(() => verifyTempAuthLiveAuthorization({ ...auth,
    statement: { ...auth.statement, purpose: 'TEMP_AUTH_HOOK_01_SESSION_01' } },
  s.trust, s.execution, s.now), /OWNER_SIGNATURE/);
  const io = tty();
  const result = await rehearseTempAuthLiveAdmission(auth, s.trust, s.execution, 'refresh-modern-rotation', io.input, io.output);
  assert.deepEqual(result, { runId: s.base.runId, recoveryOperator: s.trust.operator,
    status: 'OFFLINE_HOOK02_PASS', dispatchesAdmitted: 9, consumed: 9 });
  const journal = reopenOfflineRecoveryJournal({ directory: s.directory, runId: s.base.runId, projectRef: TEMP_AUTH_PROJECT });
  assert.equal(journal.report().status, 'CLEANUP_VERIFIED_SUCCESS');
  assert.deepEqual(journal.report().attempts.map(a => a.kind),
    ['read', 'seed_create', 'read', 'auth_effect', 'auth_effect', 'read', 'auth_effect', 'auth_delete', 'read']);
  journal.close();
});

test('modern synthetic credentials embed the matching password and refreshed JWT session UUID', () => {
  const seed = { userId: 'bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb',
    email: 'synthetic@example.invalid', password: 'synthetic-offline-seed' };
  for (const fault of ['none', 'refresh-modern-rotation', 'refresh-large-counter-advance']) {
    const fixture = createTempAuthPilotFixture(seed, fault, TEMP_AUTH_REFRESH_PURPOSE);
    for (const index of [3, 4]) {
      const body = fixture.routes[index].json;
      const claims = JSON.parse(Buffer.from(body.access_token.split('.')[1], 'base64url').toString('utf8'));
      const metadata = parseCanonicalTempAuthRefreshCredential(body.refresh_token);
      assert.equal(metadata.format, 'modern');
      assert.equal(metadata.sessionId, claims.session_id);
    }
  }
});

for (const [purpose, fault, requests] of [
  ['TEMP_AUTH_HOOK_01_SESSION_01', 'legacy-password', 8],
  [TEMP_AUTH_REFRESH_PURPOSE, 'refresh-legacy-rotation', 9],
  [TEMP_AUTH_REFRESH_PURPOSE, 'refresh-legacy-upgrade', 9],
  [TEMP_AUTH_REFRESH_PURPOSE, 'refresh-large-counter-advance', 9]
]) {
  test(`provider-compatible ${fault} completes the exact signed offline purpose`, async t => {
    const s = setup(t, purpose);
    const io = tty();
    const result = await rehearseTempAuthLiveAdmission(s.authorization(), s.trust, s.execution,
      fault, io.input, io.output);
    assert.equal(result.status, purpose === TEMP_AUTH_REFRESH_PURPOSE ? 'OFFLINE_HOOK02_PASS' : 'OFFLINE_GATE3A_PASS');
    assert.equal(result.consumed, requests);
    const journal = reopenOfflineRecoveryJournal({ directory: s.directory, runId: s.base.runId,
      projectRef: TEMP_AUTH_PROJECT });
    assert.equal(journal.report().status, 'CLEANUP_VERIFIED_SUCCESS');
    journal.close();
  });
}

test('foreign-session initial modern credential cannot reach refresh dispatch', async t => {
  const s = setup(t, TEMP_AUTH_REFRESH_PURPOSE);
  const io = tty();
  const result = await rehearseTempAuthLiveAdmission(s.authorization(), s.trust, s.execution,
    'refresh-initial-foreign-session', io.input, io.output);
  assert.equal(result.status, 'RECOVERY_REQUIRED');
  const journal = reopenOfflineRecoveryJournal({ directory: s.directory, runId: s.base.runId,
    projectRef: TEMP_AUTH_PROJECT });
  try {
    const report = journal.report();
    assert.equal(report.status, 'RECOVERY_REQUIRED');
    assert.ok(report.attempts.length <= 4);
    assert.deepEqual(report.attempts.filter(attempt => attempt.kind === 'auth_effect').map(attempt => attempt.ordinal), [4]);
  } finally { journal.close(); }
});

for (const fault of ['refresh-wrong-id', 'refresh-wrong-session', 'refresh-wrong-issuer',
  'refresh-long-ttl', 'refresh-missing-amr', 'refresh-unrotated', 'refresh-ambiguous', 'refresh-lost',
  'refresh-whitespace', 'refresh-surrounded', 'refresh-missing', 'refresh-oversized', 'refresh-malformed',
  'refresh-replacement-foreign-session', 'refresh-same-counter', 'refresh-different-bytes-same-counter',
  'refresh-decreasing-counter', 'refresh-large-counter-stale', 'refresh-modern-to-legacy']) {
  test(`HOOK-02 fails closed after ${fault} without replay or terminal cleanup`, async t => {
    const s = setup(t, TEMP_AUTH_REFRESH_PURPOSE);
    const auth = s.authorization();
    const io = tty();
    const report = await rehearseTempAuthLiveAdmission(auth, s.trust, s.execution, fault, io.input, io.output);
    assert.equal(report.status, 'RECOVERY_REQUIRED');
    assert.ok(report.consumed >= 5 && report.consumed <= 9);
    assert.equal(report.dispatchesAdmitted, report.consumed);
    const duplicate = tty();
    await assert.rejects(rehearseTempAuthLiveAdmission(auth, s.trust, s.execution, 'none',
      duplicate.input, duplicate.output), /EEXIST/);
    const journal = reopenOfflineRecoveryJournal({ directory: s.directory, runId: s.base.runId,
      projectRef: TEMP_AUTH_PROJECT });
    try {
      const persisted = journal.report();
      assert.equal(persisted.status, 'RECOVERY_REQUIRED');
      assert.equal(persisted.attempts[4].kind, 'auth_effect');
      assert.equal(persisted.liveAdmission.operator, s.trust.operator);
    } finally { journal.close(); }
  });
}

test('Gate 3A preserves a lost creation response for named recovery without delete or replay', async t => {
  const s = setup(t);
  const io = tty();
  const report = await rehearseTempAuthLiveAdmission(s.authorization(), s.trust, s.execution, 'create-lost', io.input, io.output);
  assert.equal(report.status, 'RECOVERY_REQUIRED');
  assert.equal(report.recoveryOperator, s.trust.operator);
  assert.equal(report.dispatchesAdmitted, 2);
  const journal = reopenOfflineRecoveryJournal({ directory: s.directory, projectRef: TEMP_AUTH_PROJECT, runId: s.base.runId });
  try {
    const pending = journal.report();
    assert.equal(pending.status, 'RECOVERY_REQUIRED');
    assert.deepEqual(pending.attempts.map(a => a.kind), ['read', 'seed_create']);
    assert.deepEqual(pending.residual.credentialDependent, [2]);
  } finally {
    journal.close();
  }
});

test('Gate 3A cold recovery keeps the signed operator and consumed ordinal across process death', async t => {
  const s = setup(t);
  const auth = s.authorization();
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--gate3a-crash-fixture'], {
    input: JSON.stringify({ auth, trust: s.trust, execution: s.execution }), encoding: 'utf8', timeout: 15_000
  });
  assert.equal(child.signal, 'SIGKILL', child.stderr);
  const io = tty();
  await assert.rejects(rehearseTempAuthLiveAdmission(auth, s.trust, s.execution, 'none', io.input, io.output), /EEXIST/);
  assert.equal(io.transcript.length, 0);
  const journal = reopenOfflineRecoveryJournal({ directory: s.directory, projectRef: TEMP_AUTH_PROJECT, runId: s.base.runId });
  try {
    const report = journal.report();
    assert.equal(report.status, 'RECOVERY_REQUIRED');
    assert.equal(report.liveAdmission.operator, s.trust.operator);
    assert.equal(report.liveAdmission.wire, 'inert');
    assert.equal(report.consumed, 2);
    assert.deepEqual(report.residual.credentialDependent, [2]);
  } finally {
    journal.close();
  }
});

test('HOOK-02 crash at refresh dispatch retains uncertain effect and consumes the signed run', async t => {
  const s = setup(t, TEMP_AUTH_REFRESH_PURPOSE);
  const auth = s.authorization();
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--hook02-crash-fixture'], {
    input: JSON.stringify({ auth, trust: s.trust, execution: s.execution }), encoding: 'utf8', timeout: 15_000
  });
  assert.equal(child.signal, 'SIGKILL', child.stderr);
  const duplicate = tty();
  await assert.rejects(rehearseTempAuthLiveAdmission(auth, s.trust, s.execution, 'none',
    duplicate.input, duplicate.output), /EEXIST/);
  assert.equal(duplicate.transcript.length, 0);
  const journal = reopenOfflineRecoveryJournal({ directory: s.directory, projectRef: TEMP_AUTH_PROJECT,
    runId: s.base.runId });
  try {
    const report = journal.report();
    assert.equal(report.status, 'RECOVERY_REQUIRED');
    assert.equal(report.consumed, 5);
    assert.equal(report.attempts[4].kind, 'auth_effect');
    assert.ok(report.residual.credentialDependent.includes(5));
  } finally { journal.close(); }
});

test('SESSION-02/03 requires signed evidence binding and retains reset obligation across process death', async t => {
  const s = setup(t, TEMP_AUTH_SESSION_RESET_PURPOSE);
  const auth = s.authorization({ evidenceDigest });
  const io = tty([...synthetic, evidenceCredential]);
  assert.throws(() => verifyTempAuthLiveAuthorization(s.authorization(), s.trust, s.execution, s.now), /AUTHORIZATION_SCOPE/);
  await assert.rejects(rehearseTempAuthLiveAdmission(s.authorization({ evidenceDigest, expiresAt: s.iso(s.now - 1) }),
    s.trust, s.execution, 'none', io.input, io.output), /AUTHORIZATION_SCOPE/);
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--session-reset-crash-fixture'], {
    input: JSON.stringify({ auth, trust: s.trust, execution: s.execution }), encoding: 'utf8', timeout: 15_000
  });
  assert.equal(child.signal, 'SIGKILL', child.stderr);
  await assert.rejects(rehearseTempAuthLiveAdmission(auth, s.trust, s.execution, 'none', io.input, io.output), { code: 'EEXIST' });
  const journal = reopenOfflineRecoveryJournal({ directory: s.directory, projectRef: TEMP_AUTH_PROJECT, runId: s.base.runId });
  try {
    const report = journal.report();
    assert.equal(report.status, 'RECOVERY_REQUIRED');
    assert.equal(report.consumed, 6);
    assert.equal(report.attempts[5].kind, 'auth_effect');
    assert.equal(report.attempts[5].outcome, 'pending');
    assert.ok(report.residual.credentialDependent.includes(6));
    assert.deepEqual(report.sessionResetEvidence.map(entry => entry.phase), ['before_create', 'before_reset']);
    assert.deepEqual(report.sessionResetRejections, []);
  } finally { journal.close(); }
});

test('SESSION-02/03 inert reset faults reach their intended recovery stages', { concurrency: true }, async t => {
  const cases = [
    ['reset-lost', 6, null, []],
    ['reset-wrong-id', 6, null, []],
    ['reset-generic-rejection', 7, null, []],
    ['reset-session-accepted', 8, 'matched', [7]],
    ['reset-surviving-session', 7, 'unproven', []]
  ];
  await Promise.all(cases.map(([fault, ordinal, afterReset, rejections]) => t.test(fault, async t => {
    assert.throws(() => createTempAuthPilotFixture(null, fault), /INVALID_FIXTURE_FAULT/);
    assert.throws(() => createTempAuthPilotFixture(null, fault, TEMP_AUTH_REFRESH_PURPOSE), /INVALID_FIXTURE_FAULT/);
    const s = setup(t, TEMP_AUTH_SESSION_RESET_PURPOSE);
    const io = tty([...synthetic, evidenceCredential]);
    const result = await rehearseTempAuthLiveAdmission(s.authorization({ evidenceDigest }), s.trust,
      s.execution, fault, io.input, io.output);
    assert.equal(result.status, 'RECOVERY_REQUIRED');
    assert.equal(result.consumed, ordinal, 'Auth budget must reach the injected fault');
    assert.equal(result.dispatchesAdmitted, ordinal);
    const phases = [['before_create', 'matched'], ['before_reset', 'matched']];
    if (afterReset) phases.push(['after_reset', afterReset]);
    assert.equal(result.evidenceRequestsAdmitted, phases.length);
    const journal = reopenOfflineRecoveryJournal({ directory: s.directory, projectRef: TEMP_AUTH_PROJECT,
      runId: s.base.runId });
    try {
      const report = journal.report();
      assert.equal(report.status, 'RECOVERY_REQUIRED');
      assert.equal(report.liveAdmission.wire, 'inert');
      assert.deepEqual(report.sessionResetEvidence.map(({ phase, outcome }) => [phase, outcome]), phases);
      assert.deepEqual(report.sessionResetRejections.map(entry => [entry.ordinal, entry.providerCode]),
        rejections.map(rejection => [rejection, 'session_not_found']));
      assert.equal(report.attempts.some(entry => entry.kind === 'auth_delete'), false);
      assert.equal(report.seeds[0].state, 'CREATION_VERIFIED');
      assert.equal(report.residual.volatileInventory, true);
      assert.deepEqual(report.residual.storage, []);
      assert.deepEqual(report.residual.unclassified, []);
      assert.deepEqual(report.residual.credentialDependent, [2, 4, 6]);
      assert.deepEqual(report.attempts.slice(5).map(({ ordinal, kind, outcome, httpStatus }) =>
        [ordinal, kind, outcome, httpStatus]), [
        [6, 'auth_effect', ordinal === 6 ? 'failed' : 'success', ordinal === 6 ? null : 200],
        ...(ordinal >= 7 ? [[7, 'read', 'failed', ordinal === 8 ? 403 : null]] : []),
        ...(ordinal === 8 ? [[8, 'read', 'failed', null]] : [])
      ]);
    } finally { journal.close(); }
  })));
});

test('Gate 3A rejects mismatched masked credentials before reserving a request', async t => {
  const s = setup(t);
  const io = tty();
  const report = await rehearseTempAuthLiveAdmission(s.authorization({ secretDigest: '0'.repeat(64) }),
    s.trust, s.execution, 'none', io.input, io.output);
  assert.equal(report.status, 'RECOVERY_REQUIRED');
  assert.equal(report.consumed, 0);
  assert.equal(report.dispatchesAdmitted, 0);
  assert.equal(io.input.isRaw, false);
});

test('Gate 3A does not extend the masked admission window across a wall-clock rollback', async t => {
  const s = setup(t);
  const io = tty();
  const now = Date.now.bind(Date);
  const monotonic = performance.now.bind(performance);
  let rolledBack = false;
  t.mock.method(Date, 'now', () => now() - (rolledBack ? 1_000 : 0));
  t.mock.method(performance, 'now', () => monotonic() + (rolledBack ? 30_000 : 0));
  const write = io.output.write;
  io.output.write = text => {
    if (text.includes('secret key (hidden)')) rolledBack = true;
    write(text);
  };
  const report = await rehearseTempAuthLiveAdmission(s.authorization(), s.trust, s.execution, 'none', io.input, io.output);
  assert.equal(rolledBack, true);
  assert.equal(report.status, 'RECOVERY_REQUIRED');
  assert.equal(report.consumed, 0);
  assert.equal(report.dispatchesAdmitted, 0);
  assert.equal(io.input.isRaw, false);
});

test('Gate 3A stops during pacing when the original monotonic window expires', async t => {
  const s = setup(t);
  const io = tty();
  const monotonic = performance.now.bind(performance);
  let expired = false;
  let reads = 0;
  t.mock.method(performance, 'now', () => monotonic() + (expired ? 30_000 : 0));
  const observed = { ...s.execution, get digest() {
    if (++reads === 5) setTimeout(() => { expired = true; }, 10);
    return s.execution.digest;
  } };
  const report = await rehearseTempAuthLiveAdmission(s.authorization(), s.trust, observed, 'none', io.input, io.output);
  assert.equal(expired, true);
  assert.equal(report.status, 'RECOVERY_REQUIRED');
  assert.equal(report.dispatchesAdmitted, 1);
  assert.equal(report.consumed, 1);
});

test('Gate 3A expiry at cleanup preserves the journaled deletion obligation without entering the provider', async t => {
  const s = setup(t);
  const io = tty();
  const monotonic = performance.now.bind(performance);
  let expired = false;
  let reads = 0;
  t.mock.method(performance, 'now', () => monotonic() + (expired ? 30_000 : 0));
  const observed = { ...s.execution, get digest() {
    if (++reads === 16) expired = true;
    return s.execution.digest;
  } };
  const report = await rehearseTempAuthLiveAdmission(s.authorization(), s.trust, observed, 'none', io.input, io.output);
  assert.equal(expired, true);
  assert.equal(report.status, 'RECOVERY_REQUIRED');
  assert.equal(report.dispatchesAdmitted, 6);
  const journal = reopenOfflineRecoveryJournal({ directory: s.directory, projectRef: TEMP_AUTH_PROJECT, runId: s.base.runId });
  try {
    const pending = journal.report();
    assert.equal(pending.attempts.at(-1).kind, 'auth_delete');
    assert.deepEqual(pending.residual.credentialDependent, [2, 4, 7]);
  } finally {
    journal.close();
  }
});

test('inert rejection envelopes cannot authorize native HTTPS and recovery has no native route', async t => {
  const identity = { userId: randomUUID(), password: 'f'.repeat(32) + 'aA1!' };
  identity.email = 'tio-test-h5-' + identity.userId + '@proof.invalid';
  for (const [purpose, path, nominal, probe] of [
    [TEMP_AUTH_OTP_REHEARSAL, '/auth/v1/otp', 1, 1],
    [TEMP_AUTH_SIGNUP_REHEARSAL, '/auth/v1/signup', 1, 1],
    [TEMP_AUTH_RECOVERY_REHEARSAL, '/auth/v1/recover', 6, 4]
  ]) {
    const s = setup(t, purpose);
    const io = tty();
    const envelope = s.authorization();
    assert.throws(() => verifyTempAuthLiveAuthorization(envelope, s.trust, s.execution, s.now), /AUTHORIZATION_SCOPE/);
    const changed = { ...envelope, statement: { ...envelope.statement, purpose: TEMP_AUTH_REFRESH_PURPOSE } };
    await assert.rejects(rehearseTempAuthLiveAdmission(changed, s.trust, s.execution, 'none', io.input, io.output),
      /OWNER_SIGNATURE/);
    const plan = tempAuthBypassRehearsalPlan(purpose, identity);
    const request = plan[probe - 1];
    assert.equal(plan.length, nominal);
    assert.equal(new URL(request.url).pathname, path);
    assert.equal(request.keyKind, 'publishable');
    const prepareNative = () => prepareTempAuthHostedRequest(identity, request.method, request.url, request.body, purpose);
    if (purpose === TEMP_AUTH_RECOVERY_REHEARSAL) assert.throws(prepareNative, /PURPOSE_NOT_ALLOWED/);
    else assert.equal(prepareNative().keyKind, 'publishable');
    assert.throws(() => tempAuthBypassRehearsalPlan(purpose, { ...identity, email: 'unknown@proof.invalid' }),
      /IDENTITY_NOT_ALLOWED/);
    for (const bad of [{ url: request.url + '?extra=1' }, { method: 'GET' }, { keyKind: 'secret' },
      { body: JSON.stringify({ email: 'foreign@proof.invalid' }) }]) {
      assert.throws(() => assertTempAuthBypassFixtureRequest(purpose, identity, probe, { ...request, ...bad }),
        /REQUEST_MISMATCH/);
    }
  }
  assert.throws(() => tempAuthBypassRehearsalPlan('TEMP_AUTH_GENERIC', identity), /PURPOSE_NOT_ALLOWED/);
});

test('native rejection evaluates exact envelopes, never generic denial, token issuance or OTP missing-user evidence', () => {
  const approved = { code: 'email_provider_disabled', message: 'Login with magic link is disabled' };
  const check = (status, body) => assertTempAuthBypassRejection(TEMP_AUTH_OTP_REHEARSAL, status,
    Buffer.from(JSON.stringify(body)));
  check(422, approved);
  check(422, { code: 422, error_code: approved.code, msg: approved.message });
  const rejected = [
    [200, {}], [500, approved], [422, { code: 'otp_disabled', message: 'Signups not allowed for otp' }],
    [422, { code: 422, msg: approved.message }], [422, { ...approved, msg: 'other' }],
    [422, { ...approved, error_code: null }], [422, { ...approved, access_token: 'offline' }],
    [422, { ...approved, session: null }], [422, { ...approved, user: {} }]
  ];
  for (const [status, body] of rejected) assert.throws(() => check(status, body), /REJECTION_UNPROVEN/);
});

test('signed native rejection fixtures pass with exact independent observations and nominal request counts', async t => {
  await Promise.all([
    [TEMP_AUTH_OTP_REHEARSAL, 'none', 1], [TEMP_AUTH_SIGNUP_REHEARSAL, 'legacy', 1],
    [TEMP_AUTH_RECOVERY_REHEARSAL, 'none', 6], [TEMP_AUTH_RECOVERY_REHEARSAL, 'legacy', 6]
  ].map(async ([purpose, fault, count]) => {
    const s = setup(t, purpose);
    const io = tty();
    const result = await rehearseTempAuthLiveAdmission(s.authorization(), s.trust, s.execution, fault, io.input, io.output);
    assert.equal(result.status, 'OFFLINE_BYPASS_PASS');
    assert.equal(result.dispatchesAdmitted, count);
    assert.equal(result.consumed, count);
    const journal = reopenOfflineRecoveryJournal({ directory: s.directory, projectRef: TEMP_AUTH_PROJECT, runId: s.base.runId });
    try {
      assert.equal(journal.report().status, 'CLEANUP_VERIFIED_SUCCESS');
      assert.equal(journal.report().liveAdmission.wire, 'inert');
    } finally { journal.close(); }
  }));
});

test('ambiguous, wrong or effectful native rejection leaves a recoverable journal and blocks uncertain cleanup', async t => {
  const cases = [
    ...['token-issued', 'wrong-code', 'conflicting-code', 'duplicate-key', 'malformed', 'unreadable',
      'unexpected-user', 'unexpected-session', 'email-effect', 'lost-response', 'cancel-after-dispatch']
      .map(fault => [TEMP_AUTH_SIGNUP_REHEARSAL, fault, 1]),
    ...['anti-enumeration', 'missing-hook', 'foreign-hook', 'email-effect'].map(fault => [TEMP_AUTH_RECOVERY_REHEARSAL, fault, 4]),
    [TEMP_AUTH_RECOVERY_REHEARSAL, 'wrong-seed', 3], [TEMP_AUTH_RECOVERY_REHEARSAL, 'cleanup-failed', 5],
    [TEMP_AUTH_OTP_REHEARSAL, 'preexisting', 0], [TEMP_AUTH_OTP_REHEARSAL, 'cancel-before-dispatch', 0]
  ];
  await Promise.all(cases.map(async ([purpose, fault, count]) => {
    const s = setup(t, purpose);
    const io = tty();
    const result = await rehearseTempAuthLiveAdmission(s.authorization(), s.trust, s.execution, fault, io.input, io.output);
    assert.equal(result.status, 'RECOVERY_REQUIRED', fault);
    assert.equal(result.dispatchesAdmitted, count, fault);
    const journal = reopenOfflineRecoveryJournal({ directory: s.directory, projectRef: TEMP_AUTH_PROJECT, runId: s.base.runId });
    try {
      const report = journal.report();
      assert.equal(report.status, 'RECOVERY_REQUIRED', fault);
      if (count) assert.equal(report.residual.volatileInventory, true, fault);
      if (fault === 'cancel-after-dispatch') assert.equal(report.attempts[0].outcome, 'cancelled_after_dispatch');
    } finally { journal.close(); }
  }));
});

test('native rejection rejects expired authorization and preserves the operation after process death', async t => {
  const s = setup(t, TEMP_AUTH_OTP_REHEARSAL);
  const io = tty();
  await assert.rejects(rehearseTempAuthLiveAdmission(s.authorization({ expiresAt: s.iso(s.now - 1) }),
    s.trust, s.execution, 'none', io.input, io.output), /AUTHORIZATION_SCOPE/);
  const auth = s.authorization();
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--bypass-crash-fixture'], {
    input: JSON.stringify({ auth, trust: s.trust, execution: s.execution }), timeout: 8_000
  });
  assert.equal(child.signal, 'SIGKILL');
  await assert.rejects(rehearseTempAuthLiveAdmission(auth, s.trust, s.execution, 'none', io.input, io.output),
    { code: 'EEXIST' });
  const journal = reopenOfflineRecoveryJournal({ directory: s.directory, projectRef: TEMP_AUTH_PROJECT, runId: s.base.runId });
  try {
    const report = journal.report();
    assert.equal(report.status, 'RECOVERY_REQUIRED');
    assert.equal(report.consumed, 1);
    assert.deepEqual(report.residual.credentialDependent, [1]);
    assert.equal(report.residual.volatileInventory, true);
  } finally { journal.close(); }
});

test('only fixed native rejection and reset purposes accept the extended signed input', t => {
  for (const purpose of [TEMP_AUTH_OTP_REHEARSAL, TEMP_AUTH_SIGNUP_REHEARSAL, TEMP_AUTH_RECOVERY_REHEARSAL,
    TEMP_AUTH_REFRESH_PURPOSE]) {
    const s = setup(t, purpose);
    const verify = auth => verifyTempAuthLiveAuthorization(auth, s.trust, s.execution, s.now);
    if (purpose === TEMP_AUTH_RECOVERY_REHEARSAL || purpose === TEMP_AUTH_REFRESH_PURPOSE) {
      assert.throws(() => verify(s.authorization({ evidenceDigest })), /AUTHORIZATION_SCOPE/);
    } else {
      assert.throws(() => verify(s.authorization()), /AUTHORIZATION_SCOPE/);
      const auth = s.authorization({ evidenceDigest });
      assert.equal(verify(auth).independentEvidence, true);
      auth.statement.evidenceDigest = '1'.repeat(64);
      assert.throws(() => verify(auth), /OWNER_SIGNATURE/);
      assert.throws(() => verify(s.authorization({ evidenceDigest: s.base.secretDigest })), /AUTHORIZATION_SCOPE/);
    }
  }
});

test('native rejection pins exact Auth route, body, key class and authenticated evidence dispatch', () => {
  const userId = randomUUID();
  const seed = { userId, email: 'tio-test-h5-' + userId + '@proof.invalid', password: 'A'.repeat(32) + 'aA1!' };
  const [route] = tempAuthBypassRehearsalPlan(TEMP_AUTH_OTP_REHEARSAL, seed);
  const prepare = (method, url, body, purpose = TEMP_AUTH_OTP_REHEARSAL) =>
    prepareTempAuthHostedRequest(seed, method, url, body, purpose);
  const prepared = prepare(route.method, route.url, route.body);
  assert.equal(prepared.keyKind, 'publishable');
  assert.equal(prepared.usesSession, false);
  assert.equal(prepared.options.path, '/auth/v1/otp');
  assert.throws(() => prepare('GET', route.url, route.body), /REQUEST_MISMATCH/);
  assert.throws(() => prepare('POST', route.url + '?extra=1', route.body), /REQUEST_MISMATCH/);
  assert.throws(() => prepare('POST', TEMP_AUTH_ORIGIN + '/auth/v1/recover', route.body), /REQUEST_MISMATCH/);
  assert.throws(() => prepare('POST', route.url, JSON.stringify({ email: seed.email, create_user: false })),
    /REQUEST_MISMATCH/);
  assert.throws(() => prepare('POST', route.url, route.body, TEMP_AUTH_RECOVERY_REHEARSAL), /PURPOSE_NOT_ALLOWED/);
  assert.throws(() => readAuthenticatedTempAuthBypassIdentity(Object.freeze({})), /BLOCKED/);
  const scope = { projectRef: TEMP_AUTH_PROJECT, purpose: TEMP_AUTH_OTP_REHEARSAL, runId: 'h4-' + userId,
    userId, email: seed.email, phase: 'before', nonce: randomUUID() };
  const body = JSON.parse(prepareTempAuthBypassIdentityQuery(scope));
  assert.equal(body.query.includes(seed.email), false);
  assert.deepEqual(body.parameters, [scope.projectRef, scope.purpose, scope.runId, scope.phase, scope.email,
    scope.userId, scope.nonce]);
  for (const bad of [{ phase: 'owned' }, { userId: randomUUID() }, { projectRef: 'foreign' },
    { purpose: TEMP_AUTH_RECOVERY_REHEARSAL }, { email: 'different@proof.invalid' }]) {
    assert.throws(() => prepareTempAuthBypassIdentityQuery({ ...scope, ...bad }), /EVIDENCE_SCOPE/);
  }
});

test('exact native rejection and two independent identity observations settle a single attempt', async t => {
  for (const [purpose, fault] of [[TEMP_AUTH_OTP_REHEARSAL, 'none'], [TEMP_AUTH_SIGNUP_REHEARSAL, 'legacy']]) {
    const s = setup(t, purpose);
    const io = tty([...synthetic, evidenceCredential]);
    const auth = s.authorization({ evidenceDigest });
    const result = await rehearseTempAuthLiveAdmission(auth, s.trust, s.execution, fault, io.input, io.output);
    assert.equal(result.status, 'OFFLINE_BYPASS_PASS');
    assert.equal(result.consumed, 1);
    assert.equal(result.dispatchesAdmitted, 1);
    assert.equal(result.evidenceRequestsAdmitted, 2);
    const journal = reopenOfflineRecoveryJournal({ directory: s.directory, projectRef: TEMP_AUTH_PROJECT, runId: s.base.runId });
    try {
      const report = journal.report();
      assert.equal(report.liveAdmission.wire, 'inert');
      assert.equal(report.attempts[0].httpStatus, 422);
      assert.deepEqual(report.bypassEvidence.map(entry => [entry.phase, entry.outcome]),
        [['before', 'identity_absent'], ['after', 'identity_absent']]);
      assert.ok(report.bypassEvidence[0].completedAt <= report.attempts[0].dispatchedAt);
      assert.ok(report.attempts[0].dispatchedAt <= report.bypassEvidence[1].startedAt);
      assert.equal(report.residual.volatileInventory, false);
    } finally { journal.close(); }
  }
});

test('a bad producer binding or unexpected native effect never clears hosted-readiness recovery', async t => {
  const pre = ['wrong-project', 'wrong-purpose', 'wrong-run', 'wrong-identity', 'forged-evidence',
    'stale', 'missing-evidence', 'preexisting', 'cancel-before-dispatch'];
  const post = ['replay-evidence', 'unexpected-user', 'unexpected-session', 'token-issued', 'email-effect',
    'cancel-after-dispatch', 'duplicate-key', 'malformed', 'unreadable', 'conflicting-code', 'lost-response'];
  await Promise.all([...pre, ...post].map(async fault => {
    const s = setup(t, TEMP_AUTH_SIGNUP_REHEARSAL);
    const io = tty([...synthetic, evidenceCredential]);
    const result = await rehearseTempAuthLiveAdmission(s.authorization({ evidenceDigest }), s.trust, s.execution,
      fault, io.input, io.output);
    assert.equal(result.status, 'RECOVERY_REQUIRED', fault);
    assert.equal(result.consumed, pre.includes(fault) ? 0 : 1, fault);
    assert.equal(result.evidenceRequestsAdmitted, pre.includes(fault) || fault === 'cancel-after-dispatch' ? 1 : 2, fault);
    const journal = reopenOfflineRecoveryJournal({ directory: s.directory, projectRef: TEMP_AUTH_PROJECT, runId: s.base.runId });
    try {
      const report = journal.report();
      assert.equal(report.residual.volatileInventory, post.includes(fault), fault);
      if (post.includes(fault)) assert.deepEqual(report.residual.credentialDependent, [1], fault);
      if (fault === 'unexpected-user') assert.equal(report.bypassEvidence[1].foreignUser, true);
      if (fault === 'unexpected-session') assert.equal(report.bypassEvidence[1].hasSessions, true);
    } finally { journal.close(); }
  }));
});

test('expired, mismatched and interrupted evidence admissions preserve consumed run identity', async t => {
  const bad = setup(t, TEMP_AUTH_OTP_REHEARSAL);
  const badIo = tty([...synthetic, 'mismatchedFixtureEvidence']);
  const unavailable = await rehearseTempAuthLiveAdmission(bad.authorization({ evidenceDigest }), bad.trust,
    bad.execution, 'none', badIo.input, badIo.output);
  assert.equal(unavailable.status, 'RECOVERY_REQUIRED');
  assert.equal(unavailable.consumed, 0);
  assert.equal(unavailable.evidenceRequestsAdmitted, 0);
  const s = setup(t, TEMP_AUTH_OTP_REHEARSAL);
  const auth = s.authorization({ evidenceDigest });
  const io = tty([...synthetic, evidenceCredential]);
  await assert.rejects(rehearseTempAuthLiveAdmission(s.authorization({ evidenceDigest, expiresAt: s.iso(s.now - 1) }),
    s.trust, s.execution, 'none', io.input, io.output), /AUTHORIZATION_SCOPE/);
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--bypass-evidence-crash-fixture'], {
    input: JSON.stringify({ auth, trust: s.trust, execution: s.execution }), timeout: 8_000
  });
  assert.equal(child.signal, 'SIGKILL');
  await assert.rejects(rehearseTempAuthLiveAdmission(auth, s.trust, s.execution, 'none', io.input, io.output), { code: 'EEXIST' });
  const journal = reopenOfflineRecoveryJournal({ directory: s.directory, projectRef: TEMP_AUTH_PROJECT, runId: s.base.runId });
  try {
    const report = journal.report();
    assert.equal(report.status, 'RECOVERY_REQUIRED');
    assert.deepEqual(report.bypassEvidence.map(entry => entry.phase), ['before']);
    assert.deepEqual(report.residual.credentialDependent, [1]);
    assert.equal(report.residual.volatileInventory, true);
  } finally { journal.close(); }
});

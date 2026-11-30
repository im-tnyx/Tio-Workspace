import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TestRunInventory, createHostedAdminClient, createMockProjectKey, createRunCreatedSeedDispatcher,
  createTempAuthPilotFixtureTransport, provisionRunCreatedSeed, reserveRunCreatedSeed,
  runOfflineProbeSimulation
} from './hosted-probe-runner.mjs';
import {
  createOfflineRecoveryJournal, recoveryOptions, reopenOfflineRecoveryJournal
} from './offline-recovery-journal.mjs';
import { TEMP_AUTH_ORIGIN, TEMP_AUTH_ORIGINAL_PURPOSE, TEMP_AUTH_REFRESH_PURPOSE,
  TEMP_AUTH_PROBES, TEMP_AUTH_PROJECT, TEMP_AUTH_SESSION_RESET_PURPOSE,
  tempAuthProbesForPurpose, tempAuthRequestPlan } from './temp-auth-pilot-contract.mjs';
import { verifyTempAuthOperatorInput } from './temp-auth-operator-credentials.mjs';
import { launchTempAuthLiveRun } from './temp-auth-live-admission.mjs';

const REVIEW_HEAD = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const AUTHORIZATION_WINDOW_MS = 60 * 60 * 1000;
const RUN_ID = /^h4-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const AUTHORIZATION_FIELDS = [
  'purpose', 'projectRef', 'runId', 'runtimeHead', 'runtimeDigest', 'reviewer', 'reviewHead',
  'issuedAt', 'expiresAt', 'publishableDigest', 'secretDigest'
];
const RUNTIME_FILES = [
  'conditional-storage-fixture.mjs', 'hosted-probe-runner.mjs', 'inventory-effect-admission.mjs',
  'offline-recovery-journal.mjs', 'preflight-evaluator.mjs', 'run-request-budget.mjs',
  'session-revocation-evidence.mjs', 'temp-auth-hosted-transport.mjs', 'temp-auth-launcher.mjs', 'temp-auth-operator-credentials.mjs',
  'temp-auth-pilot-contract.mjs', 'temp-auth-response-json.mjs', 'temp-auth-live-admission.mjs'
];
const FAULTS = new Set(['none', 'preexisting', 'generic-404', 'unreadable-404', 'create-lost', 'create-wrong-id',
  'session-wrong-id', 'session-wrong-issuer', 'session-long-ttl', 'session-missing-iat', 'unreadable-baseline',
  'logout-401', 'logout-403', 'logout-200', 'unreadable-final-404', 'redirect',
  'refresh-wrong-id', 'refresh-wrong-session', 'refresh-wrong-issuer', 'refresh-long-ttl',
  'refresh-missing-amr', 'refresh-unrotated', 'refresh-lost', 'refresh-ambiguous',
  'legacy-password', 'refresh-legacy-rotation', 'refresh-modern-rotation', 'refresh-legacy-upgrade',
  'refresh-whitespace', 'refresh-surrounded', 'refresh-missing', 'refresh-oversized', 'refresh-malformed',
  'refresh-initial-foreign-session', 'refresh-replacement-foreign-session', 'refresh-same-counter',
  'refresh-different-bytes-same-counter', 'refresh-decreasing-counter', 'refresh-large-counter-advance',
  'refresh-large-counter-stale', 'refresh-modern-to-legacy']);
const SESSION_RESET_FIXTURE_FAULTS = new Set([
  'reset-lost', 'reset-wrong-id', 'reset-generic-rejection', 'reset-session-accepted', 'reset-surviving-session'
]);

export function readTempAuthRuntimeIdentity() {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const runtimeHead = execFileSync('git', ['-C', root, 'rev-parse', '--verify', 'HEAD'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true
  }).trim();
  if (!REVIEW_HEAD.test(runtimeHead)) throw new Error('TEMP_AUTH_RUNTIME_HEAD_UNAVAILABLE');
  const digest = createHash('sha256');
  for (const name of RUNTIME_FILES) {
    const contents = readFileSync(new URL(name, import.meta.url));
    digest.update(name + ':' + contents.length + '\n').update(contents);
  }
  return Object.freeze({ runtimeHead, runtimeDigest: digest.digest('hex') });
}

/** Canonical signed payload. The operator establishes the owner public key and reviewer evidence independently. */
export function tempAuthAuthorizationPayload(rawStatement) {
  const statement = recoveryOptions(rawStatement, AUTHORIZATION_FIELDS);
  if (Object.keys(statement).length !== AUTHORIZATION_FIELDS.length ||
      AUTHORIZATION_FIELDS.some(field => typeof statement[field] !== 'string' || statement[field].length > 128)) {
    throw new Error('TEMP_AUTH_INVALID_AUTHORIZATION');
  }
  return Buffer.from(JSON.stringify(AUTHORIZATION_FIELDS.map(field => statement[field])));
}

function verifiedAuthorization(rawAuthorization, trust, { runId, runtime }, now) {
  const { statement, signature } = recoveryOptions(rawAuthorization, ['statement', 'signature']);
  const payload = tempAuthAuthorizationPayload(statement);
  const [purpose, project, run, head, digest, reviewer, reviewHead, issuedAt, expiresAt,
    publishableDigest, secretDigest] = JSON.parse(payload);
  const issued = Date.parse(issuedAt);
  const expiry = Date.parse(expiresAt);
  if (purpose !== 'TEMP_AUTH_HOOK_01_SESSION_01' || project !== TEMP_AUTH_PROJECT ||
      run !== runId || !RUN_ID.test(run) || head !== runtime.runtimeHead || digest !== runtime.runtimeDigest ||
      reviewer !== 'im-tio' || reviewHead !== head || trust.reviewedHead !== reviewHead ||
      trust.reviewedDigest !== digest || !SHA256.test(publishableDigest) || !SHA256.test(secretDigest) ||
      publishableDigest === secretDigest || !Number.isFinite(issued) || !Number.isFinite(expiry) ||
      issued > now || expiry <= now || expiry <= issued || expiry - issued > AUTHORIZATION_WINDOW_MS ||
      typeof signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(signature)) {
    throw new Error('TEMP_AUTH_AUTHORIZATION_SCOPE_MISMATCH');
  }
  const ownerKey = createPublicKey(trust.ownerPublicKey);
  const suppliedSignature = Buffer.from(signature, 'base64url');
  if (ownerKey.asymmetricKeyType !== 'ed25519' || suppliedSignature.toString('base64url') !== signature ||
      !verify(null, payload, ownerKey, suppliedSignature)) {
    throw new Error('TEMP_AUTH_OWNER_SIGNATURE_INVALID');
  }
  return {
    bindings: Object.freeze({ publishable: publishableDigest, secret: secretDigest }),
    receipt: createHash('sha256').update(payload).digest('hex'),
    expiresAt: expiry
  };
}

function syntheticModernRefreshCredential(counter, sessionId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', signatureByte = null) {
  let remaining = BigInt(counter);
  if (remaining < 0n || remaining > 0x7fffffffffffffffn) throw new Error('INVALID_SYNTHETIC_COUNTER');
  const encodedCounter = [];
  do {
    let part = Number(remaining & 0x7fn);
    remaining >>= 7n;
    if (remaining) part |= 0x80;
    encodedCounter.push(part);
  } while (remaining);
  const fill = signatureByte ?? Number(BigInt(counter) & 0xffn);
  const raw = Buffer.concat([Buffer.from([0]), Buffer.from(sessionId.replaceAll('-', ''), 'hex'),
    Buffer.from(encodedCounter), Buffer.alloc(16, fill)]);
  return Buffer.concat([raw, createHash('sha256').update(raw).digest().subarray(0, 4)]).toString('base64url');
}

export function createTempAuthPilotFixture(seed, fault, purpose = TEMP_AUTH_ORIGINAL_PURPOSE) {
  if (!FAULTS.has(fault) && !(purpose === TEMP_AUTH_SESSION_RESET_PURPOSE && SESSION_RESET_FIXTURE_FAULTS.has(fault))) {
    throw new Error('TEMP_AUTH_INVALID_FIXTURE_FAULT');
  }
  tempAuthProbesForPurpose(purpose);
  const now = Math.floor(Date.now() / 1000);
  const wrongUser = 'cccccccc-cccc-4ccc-accc-cccccccccccc';
  const tokenUser = fault === 'session-wrong-id' ? wrongUser : seed.userId;
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const accessToken = [encode({ alg: 'HS256' }), encode({
    sub: tokenUser, session_id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', ref: TEMP_AUTH_PROJECT,
    role: 'authenticated', aud: 'authenticated',
    iss: TEMP_AUTH_ORIGIN + (fault === 'session-wrong-issuer' ? '/auth/v1/unexpected' : '/auth/v1'),
    ...(fault === 'session-missing-iat' ? {} : { iat: now }),
    exp: now + (fault === 'session-long-ttl' ? 301 : 300),
    amr_authenticated: true, amr: [{ method: 'password', timestamp: now }]
  }), 'AA'].join('.');
  const refreshedToken = [encode({ alg: 'HS256' }), encode({
    sub: fault === 'refresh-wrong-id' ? wrongUser : seed.userId,
    session_id: fault === 'refresh-wrong-session' ? wrongUser : 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',
    ref: TEMP_AUTH_PROJECT, role: 'authenticated', aud: 'authenticated',
    iss: TEMP_AUTH_ORIGIN + (fault === 'refresh-wrong-issuer' ? '/auth/v1/unexpected' : '/auth/v1'),
    iat: now, exp: now + (fault === 'refresh-long-ttl' ? 301 : 300),
    amr_authenticated: fault !== 'refresh-missing-amr',
    amr: fault === 'refresh-missing-amr' ? [] : [{ method: 'password', timestamp: now }],
    jti: 'synthetic-refresh'
  }), 'AA'].join('.');
  const okUser = { id: seed.userId, email: seed.email };
  const missing = { status: 404, json: { code: 'user_not_found' } };
  const legacy = ['legacy-password', 'refresh-legacy-rotation', 'refresh-legacy-upgrade'].includes(fault);
  const sessionId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
  const foreignSessionId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const largeCounter = 9007199254740992n;
  const initialCounter = fault === 'refresh-decreasing-counter' ? 2n :
    ['refresh-large-counter-advance', 'refresh-large-counter-stale'].includes(fault) ? largeCounter : 1n;
  const initialRefresh = legacy ? 'abc123def456' : syntheticModernRefreshCredential(initialCounter,
    fault === 'refresh-initial-foreign-session' ? foreignSessionId : sessionId);
  const nextCounter = fault === 'refresh-same-counter' || fault === 'refresh-different-bytes-same-counter'
    ? initialCounter : fault === 'refresh-decreasing-counter' || fault === 'refresh-large-counter-stale'
      ? initialCounter - 1n : initialCounter + 1n;
  const replacementRefresh = fault === 'refresh-unrotated' ? initialRefresh :
    fault === 'refresh-legacy-rotation' ? 'def456abc123' :
      fault === 'refresh-modern-to-legacy' ? 'def456abc123' :
      fault === 'refresh-whitespace' ? ' '.repeat(52) :
        fault === 'refresh-surrounded' ? ` ${initialRefresh} ` :
          fault === 'refresh-oversized' ? 'a'.repeat(2049) :
            fault === 'refresh-malformed' ? 'malformed!credential' :
              syntheticModernRefreshCredential(nextCounter,
                fault === 'refresh-replacement-foreign-session' ? foreignSessionId : sessionId,
                fault === 'refresh-different-bytes-same-counter' ? 0x7e : null);
  const plan = tempAuthRequestPlan(seed.userId, purpose);
  const route = (index, spec) => ({ method: plan[index].method, urlEquals: plan[index].url, ...spec });
  const reset = purpose === TEMP_AUTH_SESSION_RESET_PURPOSE;
  const rejectedSession = { status: 403, json: { code: 403, error_code: 'session_not_found',
    msg: 'Session from session_id claim in JWT does not exist' } };
  return {
    requestBudgetMode: 'standard',
    initialState: { created: false, deleted: false },
    routes: [
      route(0, { whenState: { created: false }, ...(fault === 'preexisting'
        ? { status: 200, json: okUser } : fault === 'generic-404' ? { status: 404, json: {} }
          : fault === 'unreadable-404' ? { ...missing, jsonError: 'SYNTHETIC_UNREADABLE_404' } : missing) }),
      route(1, { setsState: { created: true }, ...(fault === 'create-lost'
        ? { throwError: 'SYNTHETIC_INDETERMINATE_CREATE' } : fault === 'redirect'
          ? { status: 307 } : { status: 200, json: fault === 'create-wrong-id' ? { ...okUser, id: wrongUser } : okUser }) }),
      route(2, { whenState: { created: true, deleted: false }, status: 200, json: okUser }),
      route(3, { status: 200, json: { access_token: accessToken, refresh_token: initialRefresh, user: { ...okUser, id: tokenUser } } }),
      ...(purpose === TEMP_AUTH_REFRESH_PURPOSE ? [route(4, fault === 'refresh-lost'
        ? { throwError: 'SYNTHETIC_INDETERMINATE_REFRESH' }
        : fault === 'refresh-ambiguous'
          ? { status: 200, text: '{"access_token":"duplicate","access_token":"duplicate"}' }
          : { status: 200, json: { access_token: refreshedToken,
              ...(fault === 'refresh-missing' ? {} : { refresh_token: replacementRefresh }),
              user: { ...okUser, id: fault === 'refresh-wrong-id' ? wrongUser : seed.userId } } })] : []),
      route(purpose === TEMP_AUTH_REFRESH_PURPOSE ? 5 : 4, { status: 200, json: okUser, times: 1,
        ...(fault === 'unreadable-baseline' ? { omitBodyInterface: true } : {}) }),
      ...(reset ? [
        route(5, fault === 'reset-lost' ? { throwError: 'SYNTHETIC_INDETERMINATE_RESET' } :
          { status: 200, json: fault === 'reset-wrong-id' ? { ...okUser, id: wrongUser } : okUser }),
        route(6, { ...(fault === 'reset-generic-rejection' ? { status: 403, json: { code: 'bad_jwt' } } :
          rejectedSession), times: 1 }),
        route(7, fault === 'reset-session-accepted' ? { status: 200, json: okUser } : rejectedSession)
      ] : [route(plan.length - 3, { status: fault.startsWith('logout-') ? Number(fault.slice(7)) : 204 })]),
      route(plan.length - 2, { setsState: { deleted: true }, status: 200, json: {} }),
      route(plan.length - 1, { whenState: { deleted: true }, ...missing,
        ...(fault === 'unreadable-final-404' ? { omitBodyInterface: true } : {}) })
    ]
  };
}

function safeStatus(report) {
  return {
    projectRef: report.projectRef, runId: report.runId, consumed: report.consumed,
    journalStatus: report.status, residual: report.residual,
    hostedRequests: report.liveAdmission?.wire === 'hosted' ? null : 0,
    ...(report.liveAdmission ? { recoveryOperator: report.liveAdmission.operator } : {}),
    hostedProviderVerified: false, statelessJwtInvalidationVerified: false
  };
}

/**
 * C0 rehearses the real H5 admission, seed and cleanup contracts with module-owned
 * fixtures only. No API credentials are accepted on this entry point.
 */
export function prepareTempAuthRehearsal(rawOptions) {
  const { directory, projectRef, trust: rawTrust } = recoveryOptions(rawOptions, ['directory', 'projectRef', 'trust']);
  if (projectRef !== TEMP_AUTH_PROJECT) throw new Error('TEMP_AUTH_PROJECT_MISMATCH');
  const trust = recoveryOptions(rawTrust, ['reviewedHead', 'reviewedDigest', 'ownerPublicKey']);
  const runtime = readTempAuthRuntimeIdentity();
  if (runtime.runtimeHead !== trust.reviewedHead || runtime.runtimeDigest !== trust.reviewedDigest ||
      typeof trust.ownerPublicKey !== 'string' || trust.ownerPublicKey.length > 1024 ||
      !trust.ownerPublicKey.startsWith('-----BEGIN PUBLIC KEY-----')) {
    throw new Error('TEMP_AUTH_REVIEW_TRUST_REQUIRED');
  }
  const journal = createOfflineRecoveryJournal({ directory, projectRef, mode: 'standard' });
  let consumed = false;
  let closed = false;
  let credentialCheckActive = false;
  let credentialReceipt = null;
  const anchoredDeadlines = new Map();
  let maxWallMinusMono = Date.now() - performance.now();
  function anchorAuthorizationDeadline(verified, wallNow, monoNow) {
    maxWallMinusMono = Math.max(maxWallMinusMono, wallNow - monoNow);
    const candidateMono = verified.expiresAt - maxWallMinusMono;
    const prior = anchoredDeadlines.get(verified.receipt);
    const monotonicExpiresAt = prior ? Math.min(prior.monotonicExpiresAt, candidateMono) : candidateMono;
    const bound = Object.freeze({ wallExpiresAt: verified.expiresAt, monotonicExpiresAt });
    anchoredDeadlines.set(verified.receipt, bound);
    return bound;
  }
  return Object.freeze({
    runId: journal.runId,
    close() {
      journal.close();
      closed = true;
      credentialReceipt = null;
      anchoredDeadlines.clear();
    },
    async verifyOperatorInput(authorization, input, output) {
      if (closed || consumed || credentialCheckActive) throw new Error('TEMP_AUTH_RUN_NOT_ADMISSIBLE');
      const wallNow = Date.now();
      const monoNow = performance.now();
      const verified = verifiedAuthorization(authorization, trust,
        { runId: journal.runId, runtime: readTempAuthRuntimeIdentity() }, wallNow);
      const boundDeadline = anchorAuthorizationDeadline(verified, wallNow, monoNow);
      credentialReceipt = null;
      if (wallNow >= boundDeadline.wallExpiresAt || monoNow >= boundDeadline.monotonicExpiresAt) {
        throw new Error('TEMP_AUTH_RUN_NOT_ADMISSIBLE');
      }
      credentialCheckActive = true;
      try {
        await verifyTempAuthOperatorInput(verified.bindings, input, output);
        if (closed || Date.now() >= boundDeadline.wallExpiresAt || performance.now() >= boundDeadline.monotonicExpiresAt) {
          throw new Error('TEMP_AUTH_RUN_NOT_ADMISSIBLE');
        }
        credentialReceipt = verified.receipt;
        return Object.freeze({ projectRef, runId: journal.runId, keyBindingVerified: true, hostedRequests: 0 });
      } finally {
        credentialCheckActive = false;
      }
    },
    async run(authorization, fault = 'none') {
      if (closed || consumed || credentialCheckActive || !FAULTS.has(fault)) throw new Error('TEMP_AUTH_RUN_NOT_ADMISSIBLE');
      const runWallNow = Date.now();
      const runMonoNow = performance.now();
      const verified = verifiedAuthorization(authorization, trust,
        { runId: journal.runId, runtime: readTempAuthRuntimeIdentity() }, runWallNow);
      if (credentialReceipt !== verified.receipt) throw new Error('TEMP_AUTH_OPERATOR_RECEIPT_REQUIRED');
      const boundDeadline = anchoredDeadlines.get(verified.receipt);
      if (!boundDeadline || runWallNow >= boundDeadline.wallExpiresAt || runMonoNow >= boundDeadline.monotonicExpiresAt) {
        throw new Error('TEMP_AUTH_AUTHORIZATION_EXPIRED');
      }
      consumed = true;
      credentialReceipt = null;
      const inventory = new TestRunInventory(journal.runId);
      const seed = reserveRunCreatedSeed({ inventory, projectRef });
      const transport = createTempAuthPilotFixtureTransport({
        plan: seed, fixture: createTempAuthPilotFixture(seed, fault),
        expiresAt: boundDeadline.wallExpiresAt, monotonicExpiresAt: boundDeadline.monotonicExpiresAt
      });
      const keys = { anonKey: createMockProjectKey(projectRef, 'anon'), serviceRoleKey: createMockProjectKey(projectRef, 'service_role') };
      const adminClient = createHostedAdminClient({ projectRef, runId: journal.runId, fetchFn: transport, ...keys });
      let outcome;
      try {
        await provisionRunCreatedSeed({ plan: seed, inventory, adminClient });
        outcome = await runOfflineProbeSimulation({ projectRef, runId: journal.runId, inventory, adminClient,
          offlineDispatcher: createRunCreatedSeedDispatcher({ inventory, fetchFn: transport, ...keys }),
          testEmail: seed.email, selectedProbeIds: [...TEMP_AUTH_PROBES], timing: { mode: 'standard' } });
      } catch {
        // Durable evidence is authoritative. In particular, a thrown creation
        // response never grants deletion authority or silently restarts the run.
      }
      const expected = tempAuthRequestPlan(seed.userId);
      const observed = transport.calls;
      const report = journal.report();
      const exact = observed.length === expected.length && expected.every(({ method, url }, i) =>
        observed[i].method === method && observed[i].url === url);
      const passed = exact && report.consumed === 8 && report.status === 'CLEANUP_VERIFIED_SUCCESS' &&
        outcome?.status === 'COMPLETED' && outcome.mode === 'OFFLINE_SIMULATION';
      return Object.freeze({ ...safeStatus(report), status: passed ? 'OFFLINE_REHEARSAL_PASS' : 'OFFLINE_REHEARSAL_BLOCKED',
        observedRequests: observed.length });
    }
  });
}

export function inspectTempAuthRecovery(directory, runId) {
  const journal = reopenOfflineRecoveryJournal({ directory, runId, projectRef: TEMP_AUTH_PROJECT });
  try { return Object.freeze(safeStatus(journal.report())); } finally { journal.close(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  try {
    if (args.length === 0) {
      console.log(JSON.stringify({ projectRef: TEMP_AUTH_PROJECT, selected: TEMP_AUTH_PROBES, mode: 'DRY_RUN',
        live: 'BLOCKED', nominalRequests: 8, totalAttemptCeiling: 25, pacingMs: 1000, cleanupReserve: 0,
        journalEventLimit: 512, journalByteLimit: 262144, hostedRequests: 0 }));
    } else if (args.length === 3 && args[0] === '--inspect-journal') {
      console.log(JSON.stringify(inspectTempAuthRecovery(args[1], args[2])));
    } else if (args.length === 2 && args[0] === '--live') {
      const result = await launchTempAuthLiveRun(args[1]);
      console.log(JSON.stringify(result));
      if (!['TEMP_AUTH_PILOT_PASS', 'TEMP_AUTH_REFRESH_PILOT_PASS', 'TEMP_AUTH_NATIVE_REJECTION_PASS',
        'TEMP_AUTH_SESSION_RESET_PILOT_PASS'].includes(result.status)) {
        process.exitCode = 1;
      }
    } else {
      throw new Error('TEMP_AUTH_LIVE_BLOCKED');
    }
  } catch {
    console.error('TEMP_AUTH_ADMISSION_BLOCKED');
    process.exitCode = 1;
  }
}

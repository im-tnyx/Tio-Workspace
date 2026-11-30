import { createHash, timingSafeEqual } from 'node:crypto';
import { parseTempAuthResponseJson } from './temp-auth-response-json.mjs';

export const TEMP_AUTH_PROJECT = 'wvdabiwbaavfggcmpizd';
export const TEMP_AUTH_ORIGIN = `https://${TEMP_AUTH_PROJECT}.supabase.co`;
export const TEMP_AUTH_PROBES = Object.freeze(['HOOK-01', 'SESSION-01']);
export const TEMP_AUTH_REFRESH_PURPOSE = 'TEMP_AUTH_HOOK_02_REFRESH_01';
export const TEMP_AUTH_ORIGINAL_PURPOSE = 'TEMP_AUTH_HOOK_01_SESSION_01';
export const TEMP_AUTH_REFRESH_PROBES = Object.freeze(['HOOK-01', 'HOOK-02', 'SESSION-01']);
export const TEMP_AUTH_SESSION_RESET_PURPOSE = 'TEMP_AUTH_SESSION_02_03_ADMIN_RESET';
const resetProbes = Object.freeze([...TEMP_AUTH_PROBES, 'SESSION-02', 'SESSION-03']);

// Supabase Auth 0725a1d90cd9fbbb2a26f3baf18afd400a436f66 accepts 12-byte
// legacy tokens or a version-0 base64url token with UUID, uvarint counter,
// 16-byte signature and 4-byte checksum. This checks canonical structure,
// not the provider-held HMAC or token validity.
export function parseCanonicalTempAuthRefreshCredential(value) {
  if (typeof value !== 'string') return null;
  if (/^[a-z0-9]{12}$/.test(value)) return Object.freeze({ format: 'legacy' });
  if (!/^[A-Za-z0-9_-]{51,62}$/.test(value)) return null;
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.length < 38 || bytes.length > 46 || bytes[0] !== 0 ||
      bytes.toString('base64url') !== value) return null;
  const counterEnd = bytes.length - 20;
  const counterSize = counterEnd - 17;
  if (counterSize < 1 || counterSize > 9) return null;
  let counter = 0n;
  for (let index = 17; index < counterEnd; index += 1) {
    const part = bytes[index];
    if ((index < counterEnd - 1 && !(part & 0x80)) ||
        (index === counterEnd - 1 && (part & 0x80))) return null;
    counter |= BigInt(part & 0x7f) << BigInt(7 * (index - 17));
  }
  if (counter > 0x7fffffffffffffffn ||
      (counterSize > 1 && bytes[counterEnd - 1] === 0)) return null;
  const checksum = createHash('sha256').update(bytes.subarray(0, -4)).digest().subarray(0, 4);
  if (!timingSafeEqual(checksum, bytes.subarray(-4))) return null;
  const sessionHex = bytes.subarray(1, 17).toString('hex');
  const sessionId = `${sessionHex.slice(0, 8)}-${sessionHex.slice(8, 12)}-${sessionHex.slice(12, 16)}-` +
    `${sessionHex.slice(16, 20)}-${sessionHex.slice(20)}`;
  return Object.freeze({ format: 'modern', sessionId, counter });
}

export function isCanonicalTempAuthRefreshCredential(value) {
  return parseCanonicalTempAuthRefreshCredential(value) !== null;
}

export function tempAuthProbesForPurpose(purpose) {
  if (purpose === TEMP_AUTH_ORIGINAL_PURPOSE) return TEMP_AUTH_PROBES;
  if (purpose === TEMP_AUTH_REFRESH_PURPOSE) return TEMP_AUTH_REFRESH_PROBES;
  if (purpose === TEMP_AUTH_SESSION_RESET_PURPOSE) return resetProbes;
  throw new Error('TEMP_AUTH_PURPOSE_NOT_ALLOWED');
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const TEMP_AUTH_OTP_REHEARSAL = 'TEMP_AUTH_BYPASS_01_OTP';
export const TEMP_AUTH_SIGNUP_REHEARSAL = 'TEMP_AUTH_BYPASS_02_SIGNUP';
export const TEMP_AUTH_RECOVERY_REHEARSAL = 'TEMP_AUTH_BYPASS_05_RECOVERY';
export const TEMP_AUTH_RECOVERY_HOOK_URI = 'pg-functions://postgres/private_auth/send_email_hook';
export const TEMP_AUTH_RECOVERY_HOOK_MESSAGE = 'send_email_hook: native recovery email dispatch suppressed by security policy';

const rejectionContracts = Object.freeze({
  [TEMP_AUTH_OTP_REHEARSAL]: Object.freeze([422, 'email_provider_disabled', 'Login with magic link is disabled']),
  [TEMP_AUTH_SIGNUP_REHEARSAL]: Object.freeze([422, 'signup_disabled', 'Signups not allowed for this instance']),
  [TEMP_AUTH_RECOVERY_REHEARSAL]: Object.freeze([500, 'unexpected_failure', 'Error running hook URI: ' + TEMP_AUTH_RECOVERY_HOOK_URI])
});

export function isTempAuthBypassRehearsal(purpose) {
  return typeof purpose === 'string' && Object.hasOwn(rejectionContracts, purpose);
}

export function isTempAuthNativeRejection(purpose) {
  return purpose === TEMP_AUTH_OTP_REHEARSAL || purpose === TEMP_AUTH_SIGNUP_REHEARSAL;
}

// The recovery plan is still available only to the inert rehearsal.
export function tempAuthBypassRehearsalPlan(purpose, identity) {
  if (!isTempAuthBypassRehearsal(purpose)) throw new Error('TEMP_AUTH_BYPASS_PURPOSE_NOT_ALLOWED');
  const { userId, email, password } = identity;
  if (typeof userId !== 'string' || !uuid.test(userId) ||
      email !== 'tio-test-h5-' + userId + '@proof.invalid' ||
      typeof password !== 'string' || !/^[A-Za-z0-9_-]{32}aA1!$/.test(password)) {
    throw new Error('TEMP_AUTH_BYPASS_IDENTITY_NOT_ALLOWED');
  }
  const request = (method, path, keyKind, body = null) => Object.freeze({
    method, url: TEMP_AUTH_ORIGIN + path, keyKind, body: body === null ? null : JSON.stringify(body)
  });
  const post = (path, body) => request('POST', '/auth/v1/' + path, 'publishable', body);
  if (purpose === TEMP_AUTH_OTP_REHEARSAL) return Object.freeze([post('otp', { email, create_user: true })]);
  if (purpose === TEMP_AUTH_SIGNUP_REHEARSAL) return Object.freeze([post('signup', { email, password })]);
  const users = '/auth/v1/admin/users';
  const exact = users + '/' + userId;
  return Object.freeze([
    request('GET', exact, 'secret'),
    request('POST', users, 'secret', { id: userId, email, password, email_confirm: true }),
    request('GET', exact, 'secret'),
    post('recover', { email }),
    request('DELETE', exact, 'secret'),
    request('GET', exact, 'secret')
  ]);
}

const identityQuery = `WITH matched AS MATERIALIZED (
  SELECT id, pg_catalog.lower(pg_catalog.btrim(email)) = $5::text AS email_match
  FROM auth.users
  WHERE id = $6::uuid OR pg_catalog.lower(pg_catalog.btrim(email)) = $5::text
  LIMIT 2
)
SELECT $1::text AS "projectRef", $2::text AS purpose, $3::text AS "runId",
  $4::text AS phase, $5::text AS email, $6::text AS "userId", $7::text AS nonce,
  pg_catalog.floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint AS "observedAt",
  NOT pg_catalog.pg_is_in_recovery() AND current_user = 'supabase_read_only_user'
    AND NOT pg_catalog.row_security_active('auth.users'::regclass)
    AND NOT pg_catalog.row_security_active('auth.sessions'::regclass) AS authoritative,
  (SELECT count(*)::int FROM matched) AS users,
  EXISTS (SELECT FROM matched WHERE email_match AND id <> $6::uuid) AS "foreignUser",
  EXISTS (SELECT FROM auth.sessions s WHERE s.user_id = $6::uuid OR s.user_id IN (SELECT id FROM matched)) AS sessions`;

export function prepareTempAuthBypassIdentityQuery(scope) {
  const { projectRef, purpose, runId, phase, email, userId, nonce } = scope;
  if (projectRef !== TEMP_AUTH_PROJECT || !isTempAuthNativeRejection(purpose) ||
      typeof userId !== 'string' || !uuid.test(userId) || runId !== 'h4-' + userId ||
      email !== 'tio-test-h5-' + userId + '@proof.invalid' ||
      !['before', 'after'].includes(phase) || typeof nonce !== 'string' || !uuid.test(nonce)) {
    throw new Error('TEMP_AUTH_BYPASS_EVIDENCE_SCOPE');
  }
  return JSON.stringify({ query: identityQuery, parameters: [projectRef, purpose, runId, phase, email, userId, nonce] });
}

export function classifyTempAuthBypassIdentity(bytes, scope, startedAt, receivedAt) {
  const rows = parseTempAuthResponseJson(bytes);
  const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  return classifyIdentityRow(row, scope, startedAt, receivedAt);
}

function classifyIdentityRow(row, scope, startedAt, receivedAt) {
  const keys = ['projectRef', 'purpose', 'runId', 'phase', 'email', 'userId', 'nonce'];
  if (!row || Object.getPrototypeOf(row) !== Object.prototype || Object.keys(row).length !== 12 ||
      keys.some(key => row[key] !== scope[key]) || row.authoritative !== true ||
      !Number.isSafeInteger(startedAt) || !Number.isSafeInteger(receivedAt) ||
      !Number.isSafeInteger(row.observedAt) || row.observedAt < startedAt || row.observedAt > receivedAt ||
      receivedAt - startedAt > 10_000 ||
      ![0, 1, 2].includes(row.users) || typeof row.foreignUser !== 'boolean' ||
      (row.foreignUser && row.users === 0) || typeof row.sessions !== 'boolean') {
    throw new Error('TEMP_AUTH_BYPASS_IDENTITY_UNPROVEN');
  }
  return Object.freeze({ users: row.users, foreignUser: row.foreignUser, sessions: row.sessions });
}

export const TEMP_AUTH_RESET_OBSERVATIONS = Object.freeze({
  before_create: 0, before_reset: 5, after_reset: 7, after_delete: 10
});
const sessionIdentityQuery = identityQuery + `,
  $8::text AS "sessionId",
  EXISTS (SELECT FROM matched WHERE id = $6::uuid AND email_match) AS "exactUser",
  EXISTS (SELECT FROM auth.sessions WHERE id = $8::uuid AND user_id = $6::uuid) AS "exactSession",
  EXISTS (SELECT FROM auth.sessions WHERE (user_id = $6::uuid OR user_id IN (SELECT id FROM matched))
    AND ($8::uuid IS NULL OR id <> $8::uuid)) AS "otherSession"`;

export function prepareTempAuthResetIdentityQuery(scope) {
  const { projectRef, purpose, runId, phase, email, userId, nonce, sessionId } = scope;
  if (projectRef !== TEMP_AUTH_PROJECT || purpose !== TEMP_AUTH_SESSION_RESET_PURPOSE ||
      !Object.hasOwn(TEMP_AUTH_RESET_OBSERVATIONS, phase) ||
      typeof runId !== 'string' || !runId.startsWith('h4-') || !uuid.test(runId.slice(3)) ||
      typeof userId !== 'string' || !uuid.test(userId) ||
      email !== 'tio-test-h5-' + userId + '@proof.invalid' || typeof nonce !== 'string' || !uuid.test(nonce) ||
      (phase === 'before_create' ? sessionId !== null : typeof sessionId !== 'string' || !uuid.test(sessionId))) {
    throw new Error('TEMP_AUTH_RESET_EVIDENCE_SCOPE');
  }
  return JSON.stringify({
    query: sessionIdentityQuery, parameters: [projectRef, purpose, runId, phase, email, userId, nonce, sessionId]
  });
}

export function classifyTempAuthResetIdentity(bytes, scope, startedAt, receivedAt) {
  const rows = parseTempAuthResponseJson(bytes);
  if (!Array.isArray(rows) || rows.length !== 1 || !rows[0] || Object.getPrototypeOf(rows[0]) !== Object.prototype) {
    throw new Error('TEMP_AUTH_RESET_IDENTITY_UNPROVEN');
  }
  const { sessionId, exactUser, exactSession, otherSession, ...row } = rows[0];
  const base = classifyIdentityRow(row, scope, startedAt, receivedAt);
  const expectUser = scope.phase === 'before_reset' || scope.phase === 'after_reset';
  const expectSession = scope.phase === 'before_reset';
  if (sessionId !== scope.sessionId || exactUser !== expectUser || exactSession !== expectSession || otherSession !== false ||
      base.users !== Number(expectUser) || base.foreignUser || base.sessions !== expectSession) {
    throw new Error('TEMP_AUTH_RESET_IDENTITY_UNPROVEN');
  }
  return Object.freeze({ users: base.users, exactSession, otherSession, observedAt: row.observedAt });
}

export function assertTempAuthBypassRejection(purpose, status, bytes) {
  if (!isTempAuthBypassRehearsal(purpose)) throw new Error('TEMP_AUTH_BYPASS_PURPOSE_NOT_ALLOWED');
  const [expectedStatus, expectedCode, expectedMessage] = rejectionContracts[purpose];
  if (status !== expectedStatus || !(bytes instanceof Uint8Array) || bytes.byteLength > 8192) {
    throw new Error('TEMP_AUTH_BYPASS_REJECTION_UNPROVEN');
  }
  const body = parseTempAuthResponseJson(bytes);
  if (!body || Object.getPrototypeOf(body) !== Object.prototype ||
      Object.keys(body).some(key => !['code', 'error_code', 'msg', 'message'].includes(key))) {
    throw new Error('TEMP_AUTH_BYPASS_REJECTION_UNPROVEN');
  }
  const codeFields = ['code', 'error_code'].filter(key => Object.hasOwn(body, key));
  const codes = codeFields.filter(key => key !== 'code' || body.code !== status);
  const messages = ['msg', 'message'].filter(key => Object.hasOwn(body, key));
  if (!codes.length || codes.some(key => body[key] !== expectedCode) ||
      !messages.length || messages.some(key => body[key] !== expectedMessage)) {
    throw new Error('TEMP_AUTH_BYPASS_REJECTION_UNPROVEN');
  }
}

export function assertTempAuthBypassIdentityEvidence(observation, expected) {
  if (!observation || observation.projectRef !== TEMP_AUTH_PROJECT ||
      observation.runId !== expected.runId || observation.userId !== expected.userId ||
      observation.email !== expected.email || observation.phase !== expected.phase ||
      observation.users !== expected.users || observation.sessions !== 0 ||
      observation.emailEffects !== 0) throw new Error('TEMP_AUTH_BYPASS_IDENTITY_UNPROVEN');
}

export function assertTempAuthRecoveryHookEvidence(observation, expected) {
  if (!observation || observation.projectRef !== TEMP_AUTH_PROJECT ||
      observation.runId !== expected.runId || observation.userId !== expected.userId ||
      observation.email !== expected.email || typeof expected.requestId !== 'string' ||
      !uuid.test(expected.requestId) || observation.requestId !== expected.requestId ||
      observation.hookUri !== TEMP_AUTH_RECOVERY_HOOK_URI || observation.action !== 'recovery' ||
      observation.sqlState !== '42501' || observation.message !== TEMP_AUTH_RECOVERY_HOOK_MESSAGE ||
      observation.success !== false) throw new Error('TEMP_AUTH_BYPASS_HOOK_UNPROVEN');
}

export function tempAuthRequestPlan(seedUserId, purpose = TEMP_AUTH_ORIGINAL_PURPOSE) {
  if (typeof seedUserId !== 'string' || !uuid.test(seedUserId)) {
    throw new Error('TEMP_AUTH_INVALID_SEED_UUID');
  }
  tempAuthProbesForPurpose(purpose);
  const adminUsers = '/auth/v1/admin/users';
  const exactUser = `${adminUsers}/${seedUserId}`;
  const refresh = purpose === TEMP_AUTH_REFRESH_PURPOSE;
  const reset = purpose === TEMP_AUTH_SESSION_RESET_PURPOSE;
  return Object.freeze([
    ['GET', exactUser],
    ['POST', adminUsers],
    ['GET', exactUser],
    ['POST', '/auth/v1/token?grant_type=password'],
    ...(refresh ? [['POST', '/auth/v1/token?grant_type=refresh_token']] : []),
    ['GET', '/auth/v1/user'],
    ...(reset
      ? [['PUT', exactUser], ['GET', '/auth/v1/user'], ['GET', '/auth/v1/user']]
      : [['POST', '/auth/v1/logout?scope=local']]),
    ['DELETE', exactUser],
    ['GET', exactUser]
  ].map(([method, path]) => Object.freeze({ method, url: TEMP_AUTH_ORIGIN + path })));
}

export function assertTempAuthResetRejection(status, body) {
  if (status !== 403 || !body || ![Object.prototype, null].includes(Object.getPrototypeOf(body)) ||
      Object.keys(body).some(key => !['code', 'error_code', 'msg', 'message'].includes(key))) {
    throw new Error('TEMP_AUTH_RESET_REVOCATION_UNPROVEN');
  }
  const codes = [body.error_code, body.code === status ? undefined : body.code]
    .filter(value => value !== undefined);
  const messages = [body.msg, body.message].filter(value => value !== undefined);
  if (!codes.length || codes.some(code => code !== 'session_not_found') ||
      !messages.length || messages.some(message => message !== 'Session from session_id claim in JWT does not exist')) {
    throw new Error('TEMP_AUTH_RESET_REVOCATION_UNPROVEN');
  }
  return Object.freeze({ error_code: 'session_not_found', msg: messages[0] });
}

export function assertTempAuthRequest(plan, method, url) {
  if (!plan.some(entry => entry.method === method && entry.url === url)) {
    throw new Error('TEMP_AUTH_REQUEST_OUTSIDE_ALLOWLIST');
  }
}

export function assertTempAuthResponse(method, url, response) {
  const { status, ok, body } = response;
  if (ok !== (status >= 200 && status < 300)) {
    throw new Error('TEMP_AUTH_RESPONSE_STATUS_MISMATCH');
  }
  if (status >= 300 && status < 400) {
    throw new Error('TEMP_AUTH_REDIRECT_REJECTED');
  }
  if (method === 'GET' && status === 404 && url.startsWith(TEMP_AUTH_ORIGIN + '/auth/v1/admin/users/')) {
    const code = body?.code;
    // The legacy envelope puts the HTTP status in code and the proof in error_code.
    const codes = [body?.error_code, code === status ? undefined : code].filter(value => value !== undefined);
    if (codes.length === 0 || codes.some(code => code !== 'user_not_found')) {
      throw new Error('TEMP_AUTH_USER_ABSENCE_UNPROVEN');
    }
  }
  if (method === 'POST' && url === TEMP_AUTH_ORIGIN + '/auth/v1/logout?scope=local' &&
      status >= 200 && status < 300 && status !== 204) {
    throw new Error('TEMP_AUTH_LOGOUT_ACKNOWLEDGEMENT_UNPROVEN');
  }
}

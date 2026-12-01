import { createHash } from 'node:crypto';
import { canonicalSessionResetRecord } from './session-revocation-evidence.mjs';
import { addAbortListener } from 'node:events';
import { request } from 'node:https';
import { REQUEST_INTERVAL_MS } from './offline-recovery-journal.mjs';
import { assertRunRequestNotAborted } from './run-request-budget.mjs';
import { TEMP_AUTH_ORIGIN, TEMP_AUTH_ORIGINAL_PURPOSE, TEMP_AUTH_PROJECT, TEMP_AUTH_REFRESH_PURPOSE,
  TEMP_AUTH_SESSION_RESET_PURPOSE, assertTempAuthBypassRejection, assertTempAuthRequest, assertTempAuthResponse,
  classifyTempAuthBypassIdentity, classifyTempAuthResetIdentity, prepareTempAuthResetIdentityQuery,
  assertTempAuthResetRejection, isCanonicalTempAuthRefreshCredential, isTempAuthNativeRejection, prepareTempAuthBypassIdentityQuery,
  tempAuthBypassRehearsalPlan, tempAuthRequestPlan } from './temp-auth-pilot-contract.mjs';
import { useTempAuthOperatorKey } from './temp-auth-operator-credentials.mjs';
import { parseTempAuthResponseJson } from './temp-auth-response-json.mjs';
import { consumeTempAuthBypassEvidenceDispatch, consumeTempAuthLiveDispatch } from './temp-auth-live-admission.mjs';

const TEMP_HOST = new URL(TEMP_AUTH_ORIGIN).hostname;
const MANAGEMENT_HOST = 'api.supabase.com';
const MAX_RESPONSE_BYTES = 64 * 1024;
const REQUEST_TIMEOUT_MS = 10_000;

export function createTempAuthNativeSendPacer() {
  let lastSend = -Infinity;
  return Object.freeze({
    delay() { return Math.max(0, lastSend + REQUEST_INTERVAL_MS - performance.now()); },
    recordSend() { lastSend = performance.now(); }
  });
}

const nativePacer = createTempAuthNativeSendPacer();

const abortError = () => new DOMException('TEMP_AUTH_HTTPS_ABORTED', 'AbortError');

export function assertTempAuthDispatchDeadline(expiresAt, monotonicExpiresAt) {
  if (!Number.isSafeInteger(expiresAt) || !Number.isFinite(monotonicExpiresAt) ||
      Date.now() >= expiresAt || performance.now() >= monotonicExpiresAt) {
    throw new Error('TEMP_AUTH_AUTHORIZATION_EXPIRED');
  }
}

export function prepareTempAuthHostedRequest(seed, method, url, requestBody, purpose = TEMP_AUTH_ORIGINAL_PURPOSE,
  expectedRefreshToken = null) {
  if (isTempAuthNativeRejection(purpose)) {
    assertTempAuthBypassFixtureRequest(purpose, seed, 1, { method, url, body: requestBody, keyKind: 'publishable' });
    return Object.freeze({ keyKind: 'publishable', usesSession: false, rejectionPurpose: purpose,
      options: nativeOptions(TEMP_HOST, method, url.slice(TEMP_AUTH_ORIGIN.length)) });
  }
  const plan = tempAuthRequestPlan(seed.userId, purpose);
  assertTempAuthRequest(plan, method, url);
  const adminCreate = url === plan[1].url;
  const passwordGrant = url === plan[3].url;
  const refreshGrant = purpose === TEMP_AUTH_REFRESH_PURPOSE && url === plan[4].url;
  const resetsPassword = purpose === TEMP_AUTH_SESSION_RESET_PURPOSE && method === 'PUT';
  const usesSession = url === TEMP_AUTH_ORIGIN + '/auth/v1/user' || url === TEMP_AUTH_ORIGIN + '/auth/v1/logout?scope=local';
  let body = null;
  if (resetsPassword) {
    if (typeof seed.resetPassword !== 'string' || !/^[A-Za-z0-9_-]{32}aA1!$/.test(seed.resetPassword) ||
        seed.resetPassword === seed.password || requestBody !== JSON.stringify({ password: seed.resetPassword })) {
      throw new Error('TEMP_AUTH_RESET_REQUEST_BODY_MISMATCH');
    }
    body = Object.freeze({ password: seed.resetPassword });
  } else if (adminCreate || passwordGrant || refreshGrant) {
    const fields = adminCreate ? ['id', 'email', 'password', 'email_confirm'] :
      refreshGrant ? ['refresh_token'] : ['email', 'password'];
    if (typeof requestBody === 'string' && requestBody.length <= (refreshGrant ? 4096 : 1024)) {
      try { body = JSON.parse(requestBody); } catch { /* rejected below */ }
    }
    if (!body || Object.getPrototypeOf(body) !== Object.prototype ||
        Object.keys(body).length !== fields.length || !fields.every(field => Object.hasOwn(body, field)) ||
        (refreshGrant ? (!isCanonicalTempAuthRefreshCredential(body.refresh_token) ||
          (expectedRefreshToken !== null && body.refresh_token !== expectedRefreshToken)) :
          (body.email !== seed.email || body.password !== seed.password)) ||
        (adminCreate && (body.id !== seed.userId || body.email_confirm !== true)) ||
        requestBody !== JSON.stringify(body)) {
      throw new Error('TEMP_AUTH_SEED_REQUEST_BODY_MISMATCH');
    }
    Object.freeze(body);
  } else if (requestBody != null) {
    throw new Error('TEMP_AUTH_UNEXPECTED_REQUEST_BODY');
  }

  return Object.freeze({
    body,
    keyKind: passwordGrant || refreshGrant || usesSession ? 'publishable' : 'secret',
    usesSession,
    options: nativeOptions(TEMP_HOST, method, url.slice(TEMP_AUTH_ORIGIN.length))
  });
}

function nativeOptions(host, method, path) {
  return Object.freeze({ protocol: 'https:', hostname: host, servername: host, port: 443, path, method,
    agent: false, rejectUnauthorized: true, maxHeaderSize: 16 * 1024 });
}

// Validate the entire request without creating a native dispatch receipt.
export function assertTempAuthBypassFixtureRequest(purpose, identity, ordinal, request) {
  const exact = tempAuthBypassRehearsalPlan(purpose, identity)[ordinal - 1];
  if (!Number.isInteger(ordinal) || !exact || !request ||
      Object.keys(request).length !== 4 ||
      ['method', 'url', 'keyKind', 'body'].some(field => !Object.hasOwn(request, field) || request[field] !== exact[field])) {
    throw new Error('TEMP_AUTH_BYPASS_REQUEST_MISMATCH');
  }
}

// Called only after the shared budget has recorded dispatch. A jump to
// cleanup requires the existing seed owner proof, which is scoped to that ordinal.
export function createTempAuthDispatchSequence(seedUserId, expiresAt, monotonicExpiresAt,
  purpose = TEMP_AUTH_ORIGINAL_PURPOSE) {
  const plan = tempAuthRequestPlan(seedUserId, purpose);
  const cleanup = plan.length - 2;
  let next = 0;
  return (method, url, canDeleteSeed) => {
    assertTempAuthDispatchDeadline(expiresAt, monotonicExpiresAt);
    const matches = entry => entry?.method === method && entry.url === url;
    if (!matches(plan[next])) {
      if (next < 3 || next >= cleanup || !matches(plan[cleanup]) || !canDeleteSeed()) {
        throw new Error('TEMP_AUTH_REQUEST_OUT_OF_ORDER');
      }
      next = cleanup;
    }
    next += 1;
  };
}

export async function dispatchTempAuthHostedRequest({ authority }) {
  const {
    seed, method, url, body, purpose, keyLease, sessionBearer, expiresAt, monotonicExpiresAt, signal, ordinal, retain,
    assertReceiptCurrent: assertDispatchReceiptCurrent
  } = consumeTempAuthLiveDispatch(authority);
  const base = prepareTempAuthHostedRequest(seed, method, url, body, purpose);
  const prepared = Object.freeze({ ...base, retention: retain ? { ordinal, seed, prepared: base, sessionBearer, retain } : null });
  assertTempAuthDispatchDeadline(expiresAt, monotonicExpiresAt);
  return useTempAuthOperatorKey(keyLease, prepared.keyKind, key => sendTempAuthRequest({
    prepared, key, sessionBearer, requestBody: body, expiresAt, monotonicExpiresAt,
    signal, pacer: nativePacer,
    assertReceiptCurrent() {
      assertDispatchReceiptCurrent();
      useTempAuthOperatorKey(keyLease, prepared.keyKind, () => {});
    }
  }, (headers, onResponse) => request({ ...prepared.options, headers }, onResponse)));
}

export function readAuthenticatedTempAuthBypassIdentity(authority) {
  const { scope, startedAt, expiresAt, monotonicExpiresAt, signal, check, withKey, retain } =
    consumeTempAuthBypassEvidenceDispatch(authority);
  const requestBody = scope.purpose === TEMP_AUTH_SESSION_RESET_PURPOSE
    ? prepareTempAuthResetIdentityQuery(scope) : prepareTempAuthBypassIdentityQuery(scope);
  const prepared = { evidenceScope: scope, startedAt, retainManagement: retain,
    options: nativeOptions(MANAGEMENT_HOST, 'POST', '/v1/projects/' + TEMP_AUTH_PROJECT + '/database/query/read-only') };
  return withKey(key => sendTempAuthRequest({ prepared, key, requestBody, expiresAt, monotonicExpiresAt, signal,
    assertReceiptCurrent: check }, (headers, onResponse) => request({ ...prepared.options, headers }, onResponse)));
}

export async function readTempAuthHostedResponse(prepared, response) {
  const status = response.statusCode;
  if (!Number.isInteger(status) || status < 200 || status > 599) throw new Error('TEMP_AUTH_HTTPS_STATUS_INVALID');
  if (status >= 300 && status < 400) throw new Error('TEMP_AUTH_REDIRECT_REJECTED');
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of response) {
      if (!Buffer.isBuffer(chunk)) throw new Error('TEMP_AUTH_HTTPS_RESPONSE_REJECTED');
      chunks.push(chunk);
      size += chunk.length;
      const limit = prepared.evidenceScope || prepared.rejectionPurpose ? 8192 : MAX_RESPONSE_BYTES;
      if (size > limit) throw new Error('TEMP_AUTH_HTTPS_RESPONSE_LIMIT');
    }
    const bytes = Buffer.concat(chunks);
    try {
      if (prepared.evidenceScope) {
        if (status !== 201) throw new Error('TEMP_AUTH_BYPASS_EVIDENCE_STATUS');
        const classify = prepared.evidenceScope.purpose === TEMP_AUTH_SESSION_RESET_PURPOSE
          ? classifyTempAuthResetIdentity : classifyTempAuthBypassIdentity;
        const receivedAt = Date.now();
        const result = classify(bytes, prepared.evidenceScope, prepared.startedAt, receivedAt);
        if (prepared.retainManagement) {
          const scope = prepared.evidenceScope;
          const [row] = parseTempAuthResponseJson(bytes);
          prepared.retainManagement({ version: 1, kind: 'management', ordinal: { before_create: 0, before_reset: 5, after_reset: 7, after_delete: 10 }[scope.phase],
            recordedAt: receivedAt, details: { scope, startedAt: prepared.startedAt, receivedAt, row, result,
              observationDigest: createHash('sha256').update(JSON.stringify([scope, prepared.startedAt, result])).digest('hex') } });
        }
        return result;
      }
      if (prepared.rejectionPurpose) {
        assertTempAuthBypassRejection(prepared.rejectionPurpose, status, bytes);
        return Object.freeze({ status });
      }
      const body = bytes.length === 0 ? null : parseTempAuthResponseJson(bytes);
      const ok = status < 300;
      assertTempAuthResponse(prepared.options.method, TEMP_AUTH_ORIGIN + prepared.options.path, { status, ok, body });
      captureTempAuthResetEvidence(prepared.retention, 'response', body, status);
      return Object.freeze({ status, ok, json: async () => body });
    } finally { bytes.fill(0); }
  } finally {
    for (const chunk of chunks) chunk.fill(0);
  }
}

// The native caller supplies this context only after consuming its single-use
// dispatch authority. The fixture caller uses the same projection with inert provenance.
export function captureTempAuthResetEvidence(context, stage, body = null, status = null) {
  if (!context) return;
  const { ordinal, seed, prepared, sessionBearer, retain, requestBytes } = context;
  const recordedAt = Date.now();
  const digest = value => createHash('sha256').update(value).digest('hex');
  if (ordinal === 4 && stage === 'response') {
    if (status !== 200 || body?.user?.id !== seed.userId || typeof body.access_token !== 'string') {
      throw new Error('TEMP_AUTH_RETENTION_PASSWORD_RESPONSE');
    }
    const pieces = body.access_token.split('.');
    if (pieces.length !== 3) throw new Error('TEMP_AUTH_RETENTION_TOKEN_FORMAT');
    const claimsBytes = Buffer.from(pieces[1], 'base64url');
    let claims;
    try { claims = parseTempAuthResponseJson(claimsBytes); }
    finally { claimsBytes.fill(0); }
    const amr = Array.isArray(claims.amr) ? claims.amr.map(entry => typeof entry === 'string'
      ? { method: entry, timestamp: null } : { method: entry?.method, timestamp: entry?.timestamp ?? null }) : null;
    const record = { version: 1, kind: 'session', ordinal, recordedAt, details: {
      userId: claims.sub, email: seed.email, sessionId: claims.session_id, issuer: claims.iss,
      issuedAt: claims.iat, expiresAt: claims.exp, amr,
      amrAuthenticated: claims.amr_authenticated === true || claims.amr_authenticated === 'true',
      tokenDigest: digest(body.access_token) } };
    if (record.details.userId !== seed.userId) throw new Error('TEMP_AUTH_RETENTION_USER_MISMATCH');
    canonicalSessionResetRecord(record);
    retain(record);
    return;
  }
  if (![5, 6, 7, 8].includes(ordinal)) return;
  const update = ordinal === 6;
  let requestFieldNames = null;
  if (update && stage === 'send') {
    if (!Buffer.isBuffer(requestBytes) || !requestBytes.equals(Buffer.from(JSON.stringify(prepared.body)))) {
      throw new Error('TEMP_AUTH_RETENTION_REQUEST_BUFFER');
    }
    const parsed = parseTempAuthResponseJson(requestBytes);
    if (Object.keys(parsed).length !== 1 || !Object.hasOwn(parsed, 'password') || parsed.password !== seed.resetPassword) {
      throw new Error('TEMP_AUTH_RETENTION_PASSWORD_FIELDS');
    }
    requestFieldNames = ['password'];
  }
  let identity = null;
  let providerCode = null;
  if (stage === 'response') {
    if (ordinal === 5 || update) {
      if (status !== 200 || body?.id !== seed.userId || body?.email !== seed.email ||
          (update && ['user', 'access_token', 'refresh_token', 'session'].some(key => Object.hasOwn(body, key)))) {
        throw new Error('TEMP_AUTH_RETENTION_RESPONSE_IDENTITY');
      }
      identity = { userId: body.id, email: body.email };
    } else {
      assertTempAuthResetRejection(status, body);
      providerCode = 'session_not_found';
    }
  }
  const record = { version: 1, kind: 'native-' + stage, ordinal, recordedAt, details: {
    method: prepared.options.method, path: prepared.options.path, userId: seed.userId,
    credentialClass: prepared.keyKind, tokenDigest: update ? null : digest(sessionBearer), requestFieldNames,
    replacementProvenance: requestFieldNames ? 'run-owned-reset-password' : null,
    status: stage === 'response' ? status : null, identity, providerCode } };
  canonicalSessionResetRecord(record);
  retain(record);
}

// The opener receives only headers and the response handler. Native HTTPS is
// bound to the pinned destination by the gated caller above.
export async function sendTempAuthRequest({
  prepared, key, sessionBearer, requestBody, expiresAt, monotonicExpiresAt, signal, assertReceiptCurrent, pacer
}, openRequest) {
  const requestDeadline = performance.now() + REQUEST_TIMEOUT_MS;
  const assertRequestDeadlines = () => {
    assertTempAuthDispatchDeadline(expiresAt, monotonicExpiresAt);
    if (!Number.isFinite(requestDeadline) || performance.now() >= requestDeadline) {
      throw new Error('TEMP_AUTH_HTTPS_DEADLINE');
    }
  };
  assertRunRequestNotAborted(signal);
  if (prepared.usesSession) {
    if (typeof sessionBearer !== 'string' || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(sessionBearer) ||
        sessionBearer.length > 16 * 1024) throw new Error('TEMP_AUTH_SESSION_PROVENANCE_UNVERIFIED');
  } else if (sessionBearer != null) {
    throw new Error('TEMP_AUTH_UNEXPECTED_SESSION_BEARER');
  }
  assertRequestDeadlines();
  // Mutable copies owned by this request. Node's HTTP serializer and TLS
  // stack may retain their own copies beyond this cleanup boundary.
  const apiKey = Buffer.from(key);
  let authorization;
  let body;
  try {
    const headers = { accept: 'application/json' };
    if (prepared.evidenceScope) {
      authorization = Buffer.concat([Buffer.from('Bearer ', 'ascii'), apiKey]);
      headers.authorization = authorization;
    } else {
      headers.apikey = apiKey;
    }
    if (prepared.usesSession) {
      const prefix = 'Bearer ';
      authorization = Buffer.alloc(prefix.length + sessionBearer.length);
      authorization.write(prefix, 'ascii');
      authorization.write(sessionBearer, prefix.length, 'ascii');
      headers.authorization = authorization;
    }
    if (requestBody != null) {
      body = Buffer.from(requestBody, 'utf8');
      headers['content-type'] = 'application/json';
      headers['content-length'] = body.length;
    }
    assertRequestDeadlines();
    const remaining = Math.min(
      requestDeadline - performance.now(),
      expiresAt - Date.now(),
      monotonicExpiresAt - performance.now()
    );
    if (!Number.isFinite(remaining) || remaining <= 0) {
      assertRequestDeadlines();
      throw new Error('TEMP_AUTH_HTTPS_DEADLINE');
    }
    return await new Promise((resolve, reject) => {
      let outbound;
      let socket;
      let pacingTimer;
      let subscription;
      let settled = false;
      const timer = setTimeout(() => finish('TEMP_AUTH_HTTPS_DEADLINE'), Math.max(1, Math.floor(remaining)));
      function finish(error, response) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(pacingTimer);
        subscription?.[Symbol.dispose]();
        outbound?.removeListener('socket', onSocket);
        socket?.removeListener('secureConnect', sendWhenReady);
        if (error) {
          reject(typeof error === 'string' ? new Error(error) : error);
          outbound?.destroy();
        } else {
          resolve(response);
        }
      }
      function sendWhenReady() {
        if (settled) return;
        try {
          assertRunRequestNotAborted(signal);
          assertRequestDeadlines();
          const delay = pacer?.delay() ?? 0;
          if (delay > 0) {
            pacingTimer = setTimeout(sendWhenReady, Math.ceil(delay));
            return;
          }
          assertRunRequestNotAborted(signal);
          assertRequestDeadlines();
        } catch (error) {
          finish(error?.name === 'AbortError' ? abortError() : error);
          return;
        }
        try {
          assertReceiptCurrent?.();
        } catch (error) {
          finish(error?.name === 'AbortError' ? abortError() : 'TEMP_AUTH_HTTPS_SEND_NOT_AUTHORIZED');
          return;
        }
        try {
          assertRequestDeadlines();
          assertRunRequestNotAborted(signal);
          assertRequestDeadlines();
        } catch (error) {
          finish(error?.name === 'AbortError' ? abortError() : error);
          return;
        }
        if (settled) return;
        try {
          if (prepared.retention) {
            captureTempAuthResetEvidence({ ...prepared.retention, requestBytes: body }, 'send');
            assertReceiptCurrent?.();
            assertRequestDeadlines();
            assertRunRequestNotAborted(signal);
          }
          outbound.end(body);
        } catch {
          finish('TEMP_AUTH_HTTPS_REQUEST_FAILED');
        } finally {
          // Record from the end of the synchronous handoff, even if it threw
          // after partial output. The journal records the earlier admission.
          pacer?.recordSend();
        }
      }
      function onSocket(connectedSocket) {
        if (settled) return;
        socket = connectedSocket;
        socket.once('secureConnect', sendWhenReady);
      }
      try {
        if (signal) subscription = addAbortListener(signal, () => finish(abortError()));
        assertRunRequestNotAborted(signal);
        assertRequestDeadlines();
      } catch (error) {
        finish(error?.name === 'AbortError' ? abortError() : error);
        return;
      }
      if (settled) return;
      try {
        outbound = openRequest(headers, async response => {
          if (settled) {
            response.destroy?.();
            return;
          }
          try {
            assertRunRequestNotAborted(signal);
            assertRequestDeadlines();
          } catch (error) {
            response.destroy?.();
            finish(error?.name === 'AbortError' ? abortError() : error);
            return;
          }
          let result;
          try {
            result = await readTempAuthHostedResponse(prepared, response);
          } catch {
            response.destroy?.();
            finish('TEMP_AUTH_HTTPS_RESPONSE_REJECTED');
            return;
          }
          if (settled) {
            response.destroy?.();
            return;
          }
          try {
            assertRunRequestNotAborted(signal);
            assertRequestDeadlines();
          } catch (error) {
            response.destroy?.();
            finish(error?.name === 'AbortError' ? abortError() : error);
            return;
          }
          finish(null, result);
        });
        outbound.once('error', () => finish('TEMP_AUTH_HTTPS_REQUEST_FAILED'));
        if (settled) outbound.destroy();
        else outbound.once('socket', onSocket);
      } catch (error) {
        finish(error?.name === 'AbortError' ? abortError() : 'TEMP_AUTH_HTTPS_REQUEST_FAILED');
      }
    });
  } finally {
    apiKey.fill(0);
    authorization?.fill(0);
    body?.fill(0);
  }
}

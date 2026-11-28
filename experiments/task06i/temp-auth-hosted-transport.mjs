import { request } from 'node:https';
import { TEMP_AUTH_ORIGIN, assertTempAuthRequest, assertTempAuthResponse, tempAuthRequestPlan } from './temp-auth-pilot-contract.mjs';
import { useTempAuthOperatorKey } from './temp-auth-operator-credentials.mjs';
import { parseTempAuthResponseJson } from './temp-auth-response-json.mjs';

const HISTORICAL_HEAD = '91e16b73cec9829e04cdac3cb0155b926f549737';
const HISTORICAL_DIGEST = '38f1f697dad9026c7d5a588376bddfe503a21477a7833c582c60575be943f6a4';
const TEMP_HOST = new URL(TEMP_AUTH_ORIGIN).hostname;
const MAX_RESPONSE_BYTES = 64 * 1024;
const REQUEST_TIMEOUT_MS = 10_000;

export function assertTempAuthHostedRuntime(runtime, reviewed) {
  const { runtimeHead, runtimeDigest } = runtime;
  if (runtimeHead === HISTORICAL_HEAD || runtimeDigest === HISTORICAL_DIGEST) {
    throw new Error('TEMP_AUTH_HISTORICAL_RUNTIME_REJECTED');
  }
  if (typeof runtimeHead !== 'string' || typeof runtimeDigest !== 'string' ||
      !/^[0-9a-f]{40}$/.test(runtimeHead) || !/^[0-9a-f]{64}$/.test(runtimeDigest) ||
      runtimeHead !== reviewed.reviewedHead || runtimeDigest !== reviewed.reviewedDigest) {
    throw new Error('TEMP_AUTH_HOSTED_REVIEW_IDENTITY_MISMATCH');
  }
}

export function assertTempAuthDispatchDeadline(expiresAt, monotonicExpiresAt) {
  if (!Number.isSafeInteger(expiresAt) || !Number.isFinite(monotonicExpiresAt) ||
      Date.now() >= expiresAt || performance.now() >= monotonicExpiresAt) {
    throw new Error('TEMP_AUTH_AUTHORIZATION_EXPIRED');
  }
}

export function prepareTempAuthHostedRequest(seed, method, url, requestBody) {
  const plan = tempAuthRequestPlan(seed.userId);
  assertTempAuthRequest(plan, method, url);
  const adminCreate = url === plan[1].url;
  const passwordGrant = url === plan[3].url;
  const usesSession = url === plan[4].url || url === plan[5].url;
  let body = null;
  if (adminCreate || passwordGrant) {
    const fields = adminCreate ? ['id', 'email', 'password', 'email_confirm'] : ['email', 'password'];
    if (typeof requestBody === 'string' && requestBody.length <= 1024) {
      try { body = JSON.parse(requestBody); } catch { /* rejected below */ }
    }
    if (!body || Object.getPrototypeOf(body) !== Object.prototype ||
        Object.keys(body).length !== fields.length || !fields.every(field => Object.hasOwn(body, field)) ||
        body.email !== seed.email || body.password !== seed.password ||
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
    keyKind: passwordGrant || usesSession ? 'publishable' : 'secret',
    usesSession,
    options: Object.freeze({
      protocol: 'https:', hostname: TEMP_HOST, servername: TEMP_HOST, port: 443,
      path: url.slice(TEMP_AUTH_ORIGIN.length), method, agent: false,
      rejectUnauthorized: true, maxHeaderSize: 16 * 1024
    })
  });
}

// Called only after the shared budget has recorded dispatch. A jump to
// cleanup requires the existing seed owner proof, which is scoped to that ordinal.
export function createTempAuthDispatchSequence(seedUserId, expiresAt, monotonicExpiresAt) {
  const plan = tempAuthRequestPlan(seedUserId);
  let next = 0;
  return (method, url, canDeleteSeed) => {
    assertTempAuthDispatchDeadline(expiresAt, monotonicExpiresAt);
    const matches = entry => entry?.method === method && entry.url === url;
    if (!matches(plan[next])) {
      if (next < 3 || next >= 6 || !matches(plan[6]) || !canDeleteSeed()) {
        throw new Error('TEMP_AUTH_REQUEST_OUT_OF_ORDER');
      }
      next = 6;
    }
    next += 1;
  };
}

// Gate 2 has no issuer. A later gate must consume a single-use, journal-bound
// receipt and return its verified seed, lease, session and original deadlines.
function requireHostedExecutionAuthority() {
  throw new Error('TEMP_AUTH_LIVE_BLOCKED');
}

export async function dispatchTempAuthHostedRequest({ runtime, reviewed, authority }) {
  assertTempAuthHostedRuntime(runtime, reviewed);
  const { seed, method, url, body, keyLease, sessionBearer, expiresAt, monotonicExpiresAt } =
    requireHostedExecutionAuthority(authority, runtime);
  const prepared = prepareTempAuthHostedRequest(seed, method, url, body);
  assertTempAuthDispatchDeadline(expiresAt, monotonicExpiresAt);
  return useTempAuthOperatorKey(keyLease, prepared.keyKind, key => sendTempAuthRequest({
    prepared, key, sessionBearer, requestBody: body, expiresAt, monotonicExpiresAt
  }, (headers, onResponse) => request({ ...prepared.options, headers }, onResponse)));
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
      if (size > MAX_RESPONSE_BYTES) throw new Error('TEMP_AUTH_HTTPS_RESPONSE_LIMIT');
    }
    const bytes = Buffer.concat(chunks);
    let body = null;
    try { body = bytes.length === 0 ? null : parseTempAuthResponseJson(bytes); }
    finally { bytes.fill(0); }
    const ok = status < 300;
    assertTempAuthResponse(prepared.options.method, TEMP_AUTH_ORIGIN + prepared.options.path, { status, ok, body });
    return Object.freeze({ status, ok, json: async () => body });
  } finally {
    for (const chunk of chunks) chunk.fill(0);
  }
}

// The opener receives only headers and the response handler. Native HTTPS is
// bound to the pinned destination by the gated caller above.
export async function sendTempAuthRequest({
  prepared, key, sessionBearer, requestBody, expiresAt, monotonicExpiresAt
}, openRequest) {
  if (prepared.usesSession) {
    if (typeof sessionBearer !== 'string' || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(sessionBearer) ||
        sessionBearer.length > 16 * 1024) throw new Error('TEMP_AUTH_SESSION_PROVENANCE_UNVERIFIED');
  } else if (sessionBearer != null) {
    throw new Error('TEMP_AUTH_UNEXPECTED_SESSION_BEARER');
  }
  assertTempAuthDispatchDeadline(expiresAt, monotonicExpiresAt);
  // Mutable copies owned by this request. Node's HTTP serializer and TLS
  // stack may retain their own copies beyond this cleanup boundary.
  const apiKey = Buffer.from(key);
  let authorization;
  let body;
  try {
    const headers = { apikey: apiKey, accept: 'application/json' };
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
    const remaining = Math.min(REQUEST_TIMEOUT_MS, expiresAt - Date.now(), monotonicExpiresAt - performance.now());
    assertTempAuthDispatchDeadline(expiresAt, monotonicExpiresAt);
    return await new Promise((resolve, reject) => {
      let outbound;
      let settled = false;
      const timer = setTimeout(() => finish('TEMP_AUTH_HTTPS_DEADLINE'), Math.max(1, Math.floor(remaining)));
      function finish(errorCode, response) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (errorCode) {
          reject(new Error(errorCode));
          outbound?.destroy();
        } else {
          resolve(response);
        }
      }
      try {
        outbound = openRequest(headers, async response => {
          if (settled) {
            response.destroy();
            return;
          }
          try {
            const result = await readTempAuthHostedResponse(prepared, response);
            assertTempAuthDispatchDeadline(expiresAt, monotonicExpiresAt);
            finish(null, result);
          } catch {
            finish('TEMP_AUTH_HTTPS_RESPONSE_REJECTED');
          }
        });
        outbound.once('error', () => finish('TEMP_AUTH_HTTPS_REQUEST_FAILED'));
        outbound.once('socket', socket => {
          if (settled) return;
          socket.once('secureConnect', () => {
            if (settled) return;
            try {
              assertTempAuthDispatchDeadline(expiresAt, monotonicExpiresAt);
            } catch {
              finish('TEMP_AUTH_HTTPS_DEADLINE');
              return;
            }
            try {
              outbound.end(body);
            } catch {
              finish('TEMP_AUTH_HTTPS_REQUEST_FAILED');
            }
          });
        });
      } catch {
        finish('TEMP_AUTH_HTTPS_REQUEST_FAILED');
      }
    });
  } finally {
    apiKey.fill(0);
    authorization?.fill(0);
    body?.fill(0);
  }
}

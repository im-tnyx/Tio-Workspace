import { createHash, timingSafeEqual } from 'node:crypto';

export const TEMP_AUTH_PROJECT = 'wvdabiwbaavfggcmpizd';
export const TEMP_AUTH_ORIGIN = `https://${TEMP_AUTH_PROJECT}.supabase.co`;
export const TEMP_AUTH_PROBES = Object.freeze(['HOOK-01', 'SESSION-01']);
export const TEMP_AUTH_REFRESH_PURPOSE = 'TEMP_AUTH_HOOK_02_REFRESH_01';
export const TEMP_AUTH_ORIGINAL_PURPOSE = 'TEMP_AUTH_HOOK_01_SESSION_01';
export const TEMP_AUTH_REFRESH_PROBES = Object.freeze(['HOOK-01', 'HOOK-02', 'SESSION-01']);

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
  throw new Error('TEMP_AUTH_PURPOSE_NOT_ALLOWED');
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function tempAuthRequestPlan(seedUserId, purpose = TEMP_AUTH_ORIGINAL_PURPOSE) {
  if (typeof seedUserId !== 'string' || !uuid.test(seedUserId)) {
    throw new Error('TEMP_AUTH_INVALID_SEED_UUID');
  }
  tempAuthProbesForPurpose(purpose);
  const adminUsers = '/auth/v1/admin/users';
  const exactUser = `${adminUsers}/${seedUserId}`;
  const refresh = purpose === TEMP_AUTH_REFRESH_PURPOSE;
  return Object.freeze([
    ['GET', exactUser],
    ['POST', adminUsers],
    ['GET', exactUser],
    ['POST', '/auth/v1/token?grant_type=password'],
    ...(refresh ? [['POST', '/auth/v1/token?grant_type=refresh_token']] : []),
    ['GET', '/auth/v1/user'],
    ['POST', '/auth/v1/logout?scope=local'],
    ['DELETE', exactUser],
    ['GET', exactUser]
  ].map(([method, path]) => Object.freeze({ method, url: TEMP_AUTH_ORIGIN + path })));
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

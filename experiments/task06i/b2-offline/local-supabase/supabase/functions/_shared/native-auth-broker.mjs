import { localSupabaseUrl } from './supabase-admin.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const jwt = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const denied = () => new Error('application_authorization_denied');

export function createLocalNativeAuthBroker({
  url, anonKey, issuer, admissions, fetchImpl = fetch, allowDockerInternal = false,
}) {
  const origin = localSupabaseUrl(url, { allowDockerInternal });
  if (typeof anonKey !== 'string' || !anonKey ||
      localSupabaseUrl(issuer, { allowDockerInternal }) !== issuer)
    throw new Error('local_broker_configuration_required');

  async function request(path, { method = 'GET', token, input } = {}) {
    const response = await fetchImpl(`${origin}/auth/v1${path}`, {
      method,
      headers: { apikey: anonKey, ...(token && { Authorization: `Bearer ${token}` }),
        ...(input && { 'Content-Type': 'application/json' }) },
      ...(input && { body: JSON.stringify(input) }),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw denied();
    return response.status === 204 ? null : response.json();
  }

  async function currentPasswordSession(token) {
    if (typeof token !== 'string' || token.length > 8192 || !jwt.test(token)) throw denied();

    // The pinned provider validates this exact bearer and loads its live session.
    // Read only this verified token's claims, and bind them to the returned user.
    const user = await request('/user', { token });
    const claims = JSON.parse(atob(token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/')));
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    // GoTrue uses the current user's email_confirmed_at for IsConfirmed().
    // Its Admin create path may omit email_verified in the identity payload.
    const emailIdentity = Array.isArray(user?.identities) && user.identities.some(identity =>
      identity.provider === 'email' && identity.user_id === user.id &&
      identity.identity_data?.email === user.email);
    if (!uuid.test(user?.id ?? '') || user.is_anonymous !== false ||
        typeof user.email !== 'string' || !user.email ||
        !Number.isFinite(Date.parse(user.email_confirmed_at)) || !emailIdentity ||
        claims.iss !== issuer || audience.length !== 1 || audience[0] !== 'authenticated' ||
        claims.sub !== user.id ||
        !uuid.test(claims.session_id ?? '') || !Number.isSafeInteger(claims.exp) ||
        claims.exp <= Date.now() / 1000 || !Array.isArray(claims.amr) ||
        claims.amr.length !== 1 || claims.amr[0]?.method !== 'password') throw denied();
    return { userId: user.id, sessionId: claims.session_id };
  }

  return {
    async signIn({ email, password }) {
      if (typeof email !== 'string' || !email || typeof password !== 'string' || !password) throw denied();
      const tokens = await request('/token?grant_type=password', {
        method: 'POST', input: { email, password },
      });
      const accessToken = tokens?.access_token;
      try {
        const identity = await currentPasswordSession(accessToken);
        if (typeof tokens.refresh_token !== 'string' || !tokens.refresh_token ||
            tokens.user?.id !== identity.userId ||
            await admissions.admitApplicationSession(identity) !== true) throw denied();
        return {
          userId: identity.userId, access_token: accessToken, refresh_token: tokens.refresh_token,
        };
      } catch {
        // Withhold tokens on an ambiguous admission. A provider session can
        // remain live if compensating logout also fails.
        if (typeof accessToken === 'string' && jwt.test(accessToken)) {
          await request('/logout?scope=local', { method: 'POST', token: accessToken }).catch(() => {});
        }
        throw denied();
      }
    },
    async authorize(token) {
      const identity = await currentPasswordSession(token);
      if (await admissions.hasApplicationSession(identity) !== true) throw denied();
      return { userId: identity.userId };
    },
  };
}

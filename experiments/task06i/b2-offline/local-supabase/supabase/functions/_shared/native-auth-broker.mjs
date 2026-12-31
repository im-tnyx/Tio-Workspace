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

  async function request(path, { method = 'GET', token, input, noContent = false } = {}) {
    const response = await fetchImpl(`${origin}/auth/v1${path}`, {
      method,
      headers: { apikey: anonKey, ...(token && { Authorization: `Bearer ${token}` }),
        ...(input && { 'Content-Type': 'application/json' }) },
      ...(input && { body: JSON.stringify(input) }),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status >= 500 || (noContent && response.status !== 204))
      throw new Error('provider_request_incomplete');
    if (!response.ok) throw denied();
    return response.status === 204 ? null : response.json();
  }

  async function currentSession(token, method = 'password') {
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
        claims.amr.length !== 1 || claims.amr[0]?.method !== method) throw denied();
    return { userId: user.id, sessionId: claims.session_id, email: user.email, expiresAt: claims.exp };
  }

  const admittedIdentity = ({ userId, sessionId }) => ({ userId, sessionId });
  async function admittedSession(token) {
    const identity = await currentSession(token);
    if (await admissions.hasApplicationSession(admittedIdentity(identity)) !== true) throw denied();
    return identity;
  }
  const sessionTokens = (tokens, identity) => ({
    userId: identity.userId, access_token: tokens.access_token, refresh_token: tokens.refresh_token,
    token_type: 'bearer', expires_at: identity.expiresAt,
    expires_in: Math.max(0, identity.expiresAt - Math.floor(Date.now() / 1000)),
    user: tokens.user,
  });

  return {
    async signIn({ email, password }) {
      if (typeof email !== 'string' || !email || typeof password !== 'string' || !password) throw denied();
      const tokens = await request('/token?grant_type=password', {
        method: 'POST', input: { email, password },
      });
      const accessToken = tokens?.access_token;
      try {
        const identity = await currentSession(accessToken);
        if (typeof tokens.refresh_token !== 'string' || !tokens.refresh_token ||
            tokens.user?.id !== identity.userId ||
            await admissions.admitApplicationSession(admittedIdentity(identity)) !== true) throw denied();
        return sessionTokens(tokens, identity);
      } catch {
        // Withhold tokens on an ambiguous admission. A provider session can
        // remain live if compensating logout also fails.
        if (typeof accessToken === 'string' && jwt.test(accessToken)) {
          await request('/logout?scope=local', { method: 'POST', token: accessToken }).catch(() => {});
        }
        throw denied();
      }
    },
    admittedSession,
    async authorize(token) {
      const identity = await admittedSession(token);
      return { userId: identity.userId };
    },
    async signOut(token) {
      const identity = await currentSession(token);
      // Delete before provider logout so a timeout cannot leave an admission
      // usable. A retry may observe that the same row was already removed.
      try {
        const removed = await admissions.removeApplicationSession(admittedIdentity(identity));
        if (removed !== true && removed !== false) throw new Error('admission_removal_unconfirmed');
        await request('/logout?scope=local', { method: 'POST', token, noContent: true });
      } catch {
        throw new Error('logout_incomplete');
      }
    },
    async refresh({ refresh_token: refreshToken }) {
      if (typeof refreshToken !== 'string' || !refreshToken || refreshToken.length > 1024) throw denied();
      const tokens = await request('/token?grant_type=refresh_token', {
        method: 'POST', input: { refresh_token: refreshToken },
      });
      const identity = await currentSession(tokens?.access_token);
      // Native rotation returns the existing session ID. No insertion is made
      // here, including when the provider accepted a direct or OTP refresh.
      if (tokens.user?.id !== identity.userId || typeof tokens.refresh_token !== 'string' ||
          !tokens.refresh_token || await admissions.hasApplicationSession(admittedIdentity(identity)) !== true)
        throw denied();
      return sessionTokens(tokens, identity);
    },
    currentOtpSession(token) { return currentSession(token, 'otp'); },
  };
}

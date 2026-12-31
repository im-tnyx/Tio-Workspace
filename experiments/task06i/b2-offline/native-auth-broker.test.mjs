import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLocalNativeAuthBroker } from './local-supabase/supabase/functions/_shared/native-auth-broker.mjs';
import { createNativeBrokerHttpHandler } from './local-supabase/supabase/functions/_shared/edge-http.mjs';

const issuer = 'http://127.0.0.1:55821';
const userId = '10000000-1000-4000-8000-100000000000';
const sessionId = '20000000-1000-4000-8000-100000000000';
const email = 'native-broker@example.invalid';
const password = ' Exact whitespace ';
const user = {
  id: userId, email, email_confirmed_at: '2026-01-01T00:00:00Z', is_anonymous: false,
  identities: [{ provider: 'email', user_id: userId, identity_data: { email } }],
};

function tokenFor(overrides) {
  const payload = {
    iss: issuer, aud: ['authenticated'], sub: userId, session_id: sessionId,
    amr: [{ method: 'password' }], exp: Math.floor(Date.now() / 1000) + 300,
    ...overrides,
  };
  // The mock provider plays the signature and live-session verification role.
  return `mock.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.mock`;
}

function fixture({ claimOverrides, providerUser = user, admit = true } = {}) {
  const token = tokenFor(claimOverrides);
  let admitted = false;
  let live = true;
  const calls = [];
  const broker = createLocalNativeAuthBroker({
    url: issuer, anonKey: 'synthetic-anon', issuer,
    fetchImpl: async (url, options) => {
      assert.equal(options.headers.apikey, 'synthetic-anon');
      assert.equal(options.redirect, 'error');
      const path = url.slice(issuer.length);
      calls.push(path);
      if (path === '/auth/v1/token?grant_type=password') {
        assert.deepEqual(JSON.parse(options.body), { email, password });
        return Response.json({ access_token: token, refresh_token: 'synthetic-refresh', user: providerUser });
      }
      assert.equal(options.headers.Authorization, `Bearer ${token}`);
      if (path === '/auth/v1/user')
        return live ? Response.json(providerUser) : new Response(null, { status: 403 });
      assert.equal(path, '/auth/v1/logout?scope=local');
      live = false;
      return new Response(null, { status: 204 });
    },
    admissions: {
      async admitApplicationSession(identity) {
        assert.deepEqual(identity, { userId, sessionId });
        admitted = admit;
        return admitted;
      },
      async hasApplicationSession(identity) {
        assert.deepEqual(identity, { userId, sessionId });
        return admitted;
      },
    },
  });
  return { broker, token, calls, revokeProvider: () => { live = false; } };
}

test('only explicit broker sign-in persists admission and live Auth is checked each time', async () => {
  const { broker, token, calls, revokeProvider } = fixture();
  await assert.rejects(broker.authorize(token), /authorization_denied/);
  assert.deepEqual(await broker.signIn({ email, password }), {
    userId, access_token: token, refresh_token: 'synthetic-refresh',
  });
  assert.deepEqual(await broker.authorize(token), { userId });
  revokeProvider();
  await assert.rejects(broker.authorize(token), /authorization_denied/);
  assert.equal(calls.filter(path => path === '/auth/v1/user').length, 4);
});

test('password classification fails closed on OTP, mixed, unknown and malformed claims', async () => {
  for (const claimOverrides of [
    { amr: [{ method: 'otp' }] }, { amr: [{ method: 'recovery' }] },
    { amr: [{ method: 'password' }, { method: 'otp' }] }, { amr: [{ method: 'token_refresh' }] },
    { amr: null }, { exp: 0 }, { sub: sessionId }, { session_id: null },
    { aud: 'anon' }, { aud: ['authenticated', 'anon'] }, { iss: 'http://127.0.0.1:1234' },
  ]) {
    const { broker, token, calls } = fixture({ claimOverrides });
    await assert.rejects(broker.authorize(token), /authorization_denied/);
    await assert.rejects(broker.signIn({ email, password }), /authorization_denied/);
    assert.equal(calls.at(-1), '/auth/v1/logout?scope=local');
  }
});

test('unverified or anonymous users and denied admissions receive no broker tokens', async () => {
  for (const setup of [
    { providerUser: { ...user, is_anonymous: true } },
    { providerUser: { ...user, email_confirmed_at: null } },
    { providerUser: { ...user, identities: [] } },
    { admit: false },
  ]) {
    const { broker, calls } = fixture(setup);
    await assert.rejects(broker.signIn({ email, password }), /authorization_denied/);
    assert.equal(calls.at(-1), '/auth/v1/logout?scope=local');
  }
});

test('opt-in broker HTTP exposes only admission and session readback', async () => {
  const { broker, token } = fixture();
  const handle = createNativeBrokerHttpHandler(broker);
  const request = (path, headers, body) => new Request(
    `${issuer}/functions/v1/b2-auth${path}`, { method: 'POST', headers, body },
  );
  const bearer = { Authorization: `Bearer ${token}` };
  assert.equal((await handle(request('/native/session', bearer))).status, 401);
  assert.equal((await handle(request('/recovery/reset', bearer))).status, 404);
  assert.equal((await handle(request('/native/sign-in', { 'Content-Type': 'application/json' },
    JSON.stringify({ email, password })))).status, 200);
  const admitted = await handle(request('/native/session', bearer));
  assert.equal(admitted.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await admitted.json(), { userId });
});

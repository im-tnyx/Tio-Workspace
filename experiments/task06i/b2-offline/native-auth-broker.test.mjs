import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLocalNativeAuthBroker } from './local-supabase/supabase/functions/_shared/native-auth-broker.mjs';
import { createNativeBrokerHttpHandler } from './local-supabase/supabase/functions/_shared/edge-http.mjs';
import { createNativeCredentialWorkflows } from './local-supabase/supabase/functions/_shared/native-credential-workflows.mjs';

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

function fixture({ claimOverrides, providerUser = user, admit = true, logoutStatus = 204 } = {}) {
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
      if (path === '/auth/v1/token?grant_type=refresh_token') {
        assert.deepEqual(JSON.parse(options.body), { refresh_token: 'synthetic-refresh' });
        return live
          ? Response.json({ access_token: token, refresh_token: 'synthetic-rotated', user: providerUser })
          : new Response(null, { status: 400 });
      }
      assert.equal(options.headers.Authorization, `Bearer ${token}`);
      if (path === '/auth/v1/user')
        return live ? Response.json(providerUser) : new Response(null, { status: 403 });
      assert.equal(path, '/auth/v1/logout?scope=local');
      if (logoutStatus === 204) live = false;
      return new Response(null, { status: logoutStatus });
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
      async removeApplicationSession(identity) {
        assert.deepEqual(identity, { userId, sessionId });
        const removed = admitted;
        admitted = false;
        calls.push('remove-admission');
        return removed;
      },
    },
  });
  return { broker, token, calls, revokeProvider: () => { live = false; } };
}

test('only explicit broker sign-in persists admission and live Auth is checked each time', async () => {
  const { broker, token, calls, revokeProvider } = fixture();
  await assert.rejects(broker.authorize(token), /authorization_denied/);
  await assert.rejects(broker.refresh({ refresh_token: 'synthetic-refresh' }), /authorization_denied/);
  const signedIn = await broker.signIn({ email, password });
  assert.equal(signedIn.userId, userId);
  assert.equal(signedIn.access_token, token);
  assert.equal(signedIn.refresh_token, 'synthetic-refresh');
  assert.equal(signedIn.user.id, userId);
  assert.equal(signedIn.token_type, 'bearer');
  assert.deepEqual(await broker.authorize(token), { userId });
  assert.equal((await broker.refresh({ refresh_token: 'synthetic-refresh' })).refresh_token, 'synthetic-rotated');
  revokeProvider();
  await assert.rejects(broker.authorize(token), /authorization_denied/);
  assert.equal(calls.filter(path => path === '/auth/v1/user').length, 6);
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

test('logout removes the exact admission before provider failure and reports incomplete logout', async () => {
  const { broker, token, calls } = fixture({ logoutStatus: 503 });
  await broker.signIn({ email, password });
  const handle = createNativeBrokerHttpHandler(broker);
  const response = await handle(new Request(`${issuer}/functions/v1/b2-auth/native/logout`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` },
  }));
  assert.equal(response.status, 503);
  assert.deepEqual(calls.slice(-2), ['remove-admission', '/auth/v1/logout?scope=local']);
  await assert.rejects(broker.authorize(token), /authorization_denied/);
  const otp = fixture({ claimOverrides: { amr: [{ method: 'otp' }] } });
  await assert.rejects(otp.broker.signOut(otp.token), /authorization_denied/);
  assert.equal(otp.calls.includes('remove-admission'), false);
});

test('a lost credential update response closes the grant and quarantines without retrying the write', async () => {
  const token = tokenFor({ amr: [{ method: 'otp' }] });
  const id = '30000000-1000-4000-8000-100000000000';
  let stored;
  let providerWrites = 0;
  let signouts = 0;
  const transitions = [];
  const workflows = createNativeCredentialWorkflows({
    providerOrigin: 'http://auth:9999', anonKey: 'synthetic-anon', sealKey: '0a'.repeat(32),
    broker: { currentOtpSession: async () => ({
      userId, sessionId, email, expiresAt: Math.floor(Date.now() / 1000) + 300,
    }) },
    store: {
      startNativeVerification: async () => id,
      async saveNativeWorkflow(binding, digest, sealed) {
        assert.equal(binding.purpose, 'recovery');
        assert.equal(JSON.stringify(sealed).includes(token), false);
        stored = { id, user_id: userId, session_id: sessionId, sealed, digest };
        return true;
      },
      async claimNativeWorkflow(inputEmail, purpose, digest) {
        assert.equal(inputEmail, email);
        if (purpose !== 'recovery' || !stored || stored.digest !== digest) return null;
        const claim = stored;
        stored = null;
        return claim;
      },
      async moveNativeWorkflow(idClaim, from, to) {
        assert.equal(idClaim, id);
        transitions.push([from, to]);
        return true;
      },
    },
    fetchImpl: async (url, options) => {
      if (url.endsWith('/verify')) {
        assert.equal(JSON.parse(options.body).type, 'recovery');
        return Response.json({ access_token: token, refresh_token: 'ignored' });
      }
      assert.equal(options.headers.Authorization, `Bearer ${token}`);
      if (url.endsWith('/user')) {
        providerWrites++;
        assert.deepEqual(JSON.parse(options.body), { password });
        throw new Error('synthetic lost provider response');
      }
      assert.ok(url.endsWith('/logout?scope=local'));
      signouts++;
      return new Response(null, { status: 204 });
    },
  });
  const grant = await workflows.verify({ email, code: '123456' }, 'recovery');
  assert.deepEqual(Object.keys(grant), ['grantId']);
  await assert.rejects(workflows.complete({ email, ...grant, password }, 'signup'), /request_rejected/);
  await assert.rejects(workflows.complete({ email, ...grant, password: 'short' }, 'recovery'), /request_rejected/);
  await assert.rejects(workflows.complete({ email, ...grant, password }, 'recovery'), /request_rejected/);
  await assert.rejects(workflows.complete({ email, ...grant, password }, 'recovery'), /request_rejected/);
  assert.equal(providerWrites, 1);
  assert.equal(signouts, 1);
  assert.deepEqual(transitions, [['committing', 'quarantined']]);
});

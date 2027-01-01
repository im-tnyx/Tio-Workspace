import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createNativeCredentialWorkflows } from './local-supabase/supabase/functions/_shared/native-credential-workflows.mjs';
import { createNativeBrokerHttpHandler } from './local-supabase/supabase/functions/_shared/edge-http.mjs';

const email = 'otp@example.invalid';
const id = '10000000-0000-4000-8000-000000000000';
const code = '0'.repeat(6);
const origin = 'http://auth:9999';
const generic = { success: true, message: 'If eligible, an email has been sent' };

function fixture({ rpc, respond } = {}) {
  const calls = [];
  const moves = [];
  const store = {
    async reserveNativeOtp() { return id; },
    async startNativeVerification() { return id; },
    async moveNativeWorkflow(...args) { moves.push(args); return true; },
    ...rpc,
  };
  const workflows = createNativeCredentialWorkflows({
    providerOrigin: origin, anonKey: 'synthetic', sealKey: 'ab'.repeat(32), store,
    broker: { currentOtpSession: async () => ({ userId: 'user', sessionId: 'session', email }) },
    fetchImpl: async (url, options) => {
      calls.push({ path: url.slice(origin.length), body: options.body && JSON.parse(options.body) });
      if (url.endsWith('/logout?scope=local')) return new Response(null, { status: 204 });
      return respond();
    },
  });
  const handler = createNativeBrokerHttpHandler({}, workflows);
  const post = (route, input) => handler(new Request('http://localhost/b2-auth/' + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  }));
  return { workflows, calls, moves, post };
}

test('the local provider configuration retains the approved email OTP settings', () => {
  const config = readFileSync(new URL('./local-compose/compose.b2.yaml', import.meta.url), 'utf8');
  const settings = config.split(/\r?\n/).map(line => line.trim()).filter(line =>
    /^GOTRUE_(SMTP_MAX_FREQUENCY|MAILER_OTP_(EXP|LENGTH)|MAILER_AUTOCONFIRM):/.test(line));
  assert.deepEqual(settings.sort(), [
    'GOTRUE_MAILER_AUTOCONFIRM: "false"', 'GOTRUE_MAILER_OTP_EXP: "600"',
    'GOTRUE_MAILER_OTP_LENGTH: "6"', 'GOTRUE_SMTP_MAX_FREQUENCY: "60s"',
  ]);
});

test('both request routes normalize the ledger key and hide suppression and provider throttling', async () => {
  await Promise.all(['signup', 'recovery'].flatMap(purpose => [null, 200, 429].map(async status => {
    const reservations = [];
    const { post, calls, moves } = fixture({
      rpc: { reserveNativeOtp: async (...args) => { reservations.push(args); return status ? id : null; } },
      respond: () => new Response(null, { status }),
    });
    const response = await post(purpose + '/request', { email: '  ' + email.toUpperCase() + '  ' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await response.json(), generic);
    assert.deepEqual(reservations, [[email, purpose]]);
    assert.deepEqual(calls, !status ? [] : [purpose === 'signup'
      ? { path: '/otp', body: { email, create_user: true } } : { path: '/recover', body: { email } }]);
    assert.deepEqual(moves, !status ? [] : [[id, 'sending', status === 200 ? 'waiting' : 'closed']]);
  })));
});

test('indeterminate delivery is fenced without a second dispatch', async () => {
  await Promise.all([408, 503, null].map(async status => {
    const { workflows, calls, moves } = fixture({ respond: () => {
      if (!status) throw new Error('synthetic transport failure');
      return new Response(null, { status });
    } });
    assert.deepEqual(await workflows.request({ email }, 'recovery'), generic);
    assert.equal(calls.length, 1);
    assert.deepEqual(moves, [[id, 'sending', 'quarantined']]);
  }));
});

test('malformed or unavailable reservations never reach Auth', async () => {
  await Promise.all([false, 'unknown', { id }, undefined].map(async value => {
    const reserve = async () => {
      if (value === undefined) throw new Error('rpc_outcome_indeterminate');
      return value;
    };
    const { post, calls } = fixture({ rpc: { reserveNativeOtp: reserve, startNativeVerification: reserve } });
    for (const route of ['signup/request', 'recovery/verify']) {
      const response = await post(route, { email, code });
      assert.equal(response.status, value === undefined ? 503 : 401);
      assert.deepEqual(await response.json(), { error: 'request_rejected' });
    }
    assert.equal(calls.length, 0);
  }));
});

test('invalid purpose and non-six-digit inputs are rejected before a verification slot is used', async () => {
  let reservations = 0;
  const { workflows, calls } = fixture({ rpc: {
    async startNativeVerification() { reservations++; return id; },
    async reserveNativeOtp() { reservations++; return id; },
  } });
  for (const invalid of [null, 123456, code.slice(1), code + '0', code + '\n', '٠'.repeat(6), 'x'.repeat(6)]) {
    await assert.rejects(workflows.verify({ email, code: invalid }, 'signup'), /request_rejected/);
  }
  await assert.rejects(workflows.verify({ email, code }, 'other'), /request_rejected/);
  await assert.rejects(workflows.request({ email }, undefined), /request_rejected/);
  assert.equal(reservations, 0);
  assert.equal(calls.length, 0);
});

test('a confirmed provider rejection settles one attempt, uncertain verification quarantines', async () => {
  for (const [status, error, outcome] of [
    [400, 'otp_expired', 'wrong_code'], [403, 'otp_expired', 'wrong_code'],
    [429, 'otp_expired', 'quarantined'], [503, 'otp_expired', 'quarantined'],
    [400, 'unexpected', 'quarantined'], [403, null, 'quarantined'], [null, null, 'quarantined'],
  ]) {
    const { post, calls, moves } = fixture({ respond: () => {
      if (!status) throw new Error('synthetic lost response');
      return error ? Response.json({ error_code: error }, { status }) : new Response(null, { status });
    } });
    const response = await post('recovery/verify', { email, code, purpose: 'signup' });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: 'request_rejected' });
    assert.deepEqual(calls, [{ path: '/verify', body: { email, token: code, type: 'recovery' } }]);
    assert.deepEqual(moves, [[id, 'verifying', outcome]]);
  }
});

test('a denied, expired or already reserved challenge cannot trigger another provider call', async () => {
  const { post, calls, moves } = fixture({ rpc: { startNativeVerification: async () => null } });
  for (const purpose of ['signup', 'recovery']) {
    const response = await post(purpose + '/verify', { email, code });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: 'request_rejected' });
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(moves, []);
});

test('a late or uncertain verification save returns no grant and requests provider logout once', async () => {
  for (const result of [false, 'false', undefined]) {
    const transitions = [];
    const { post, calls } = fixture({
      respond: () => Response.json({ access_token: 'synthetic' }),
      rpc: {
        async saveNativeWorkflow() {
          if (result === undefined) throw new Error('rpc_outcome_indeterminate');
          return result;
        },
        async moveNativeWorkflow(...args) {
          transitions.push(args);
          return result !== undefined || args[1] === 'verified';
        },
      },
    });
    const response = await post('signup/verify', { email, code });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: 'request_rejected' });
    assert.deepEqual(calls.map(c => c.path), ['/verify', '/logout?scope=local']);
    const expected = [[id, 'verifying', 'quarantined']];
    if (result === undefined) expected.push([id, 'verified', 'quarantined']);
    assert.deepEqual(transitions, expected);
  }
});

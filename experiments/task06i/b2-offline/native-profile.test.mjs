import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNativeProfile } from './local-supabase/supabase/functions/_shared/native-profile.mjs';
import { createNativeBrokerHttpHandler } from './local-supabase/supabase/functions/_shared/edge-http.mjs';
import { LocalSupabaseRpcStore } from './local-supabase/supabase/functions/_shared/supabase-rpc-store.mjs';

const userId = '10000000-1000-4000-8000-100000000000';
const sessionId = '20000000-1000-4000-8000-100000000000';
const op = '30000000-1000-4000-8000-100000000000';
const identity = { userId, sessionId, email: 'synthetic@example.invalid' };

function fixture() {
  let admitted = true;
  let saved;
  const calls = [];
  const broker = { async admittedSession(token) {
    if (!admitted || token !== 'password-admitted') throw new Error('application_authorization_denied');
    return identity;
  } };
  const store = {
    async readNativeProfile(actor) { calls.push(actor); return { stage: 'name', eligible: false }; },
    async saveNativeProfile(actor, input) { calls.push(actor); saved = input; return { operationId: input.operationId }; },
    async completeNativeProfile(actor, input) { calls.push(actor); return input; },
    async readNativeProfileOperation(actor, input) { calls.push(actor); return saved?.operationId === input.operationId ? saved : null; },
    async nativeProfileEligible(actor) { calls.push(actor); return false; },
  };
  const profile = createNativeProfile({ broker, store });
  return { profile, calls, revoke: () => { admitted = false; } };
}

test('profile operations use only live admitted provider identity and expose resume stage', async () => {
  const { profile, calls, revoke } = fixture();
  assert.deepEqual(await profile.read('password-admitted'), {
    stage: 'name', eligible: false, verifiedEmail: identity.email,
  });
  for (const token of ['otp', 'direct-password', 'revoked']) await assert.rejects(profile.read(token));
  await assert.rejects(profile.save('password-admitted', { operationId: op, userId: sessionId, patch: { name: 'Ada' } }));
  await assert.rejects(profile.save('password-admitted', { operationId: op, patch: { userId: sessionId } }));
  await assert.rejects(profile.save('password-admitted', { operationId: op, patch: { eligible: true } }));
  await assert.rejects(profile.protectedResource('password-admitted'));
  assert.ok(calls.every(actor => actor.userId === userId && actor.sessionId === sessionId));
  revoke();
  await assert.rejects(profile.complete('password-admitted', { operationId: op }));
});

test('profile field validation handles optional mobile, invalid mandatory fields, and operation lookup', async () => {
  const { profile } = fixture();
  for (const patch of [
    { username: 'ab' }, { username: 'a'.repeat(17) }, { name: '' }, { dob: '2023-02-29' },
    { dob: '9999-12-31' }, { sex: '' }, { sex: 'unrecognized' }, { mobile: '12345' },
    { username: null }, { name: ' Ada ' }, { eligible: true }, {},
  ]) await assert.rejects(profile.save('password-admitted', { operationId: op, patch }));
  const patch = { username: 'ada', mobile: '', name: 'Ada', dob: '1990-02-28', sex: 'female' };
  assert.deepEqual(await profile.save('password-admitted', { operationId: op, patch }), { operationId: op });
  assert.deepEqual(await profile.operation('password-admitted', { operationId: op }), {
    operationId: op, patch: { ...patch, mobile: null },
  });
  await profile.save('password-admitted', { operationId: op, patch: { mobile: '+12025550123' } });
});

test('HTTP profile setup rejects unauthenticated callers and uncertain writes report unavailable', async () => {
  const { profile } = fixture();
  const handler = createNativeBrokerHttpHandler({}, null, profile);
  const request = (route, token, body) => new Request(`http://localhost/b2-auth${route}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body && { body: JSON.stringify(body) }),
  });
  assert.equal((await handler(request('/native/profile', 'otp'))).status, 401);
  assert.equal((await handler(request('/native/profile', 'password-admitted'))).status, 200);
  assert.equal((await handler(request('/native/protected-fixture', 'password-admitted'))).status, 404);
  assert.equal((await handler(request('/native/data/read', 'password-admitted'))).status, 404);
  const broken = createNativeBrokerHttpHandler({}, null, { async save() { throw new Error('rpc_outcome_indeterminate'); } });
  assert.equal((await broken(request('/native/profile/save', 'password-admitted', { operationId: op }))).status, 503);
});

test('uncertain dispatched save can be identified by operation readback without replay', async () => {
  let recorded;
  let writes = 0;
  const profile = createNativeProfile({
    broker: { async admittedSession() { return identity; } },
    store: {
      async saveNativeProfile(actor, input) {
        writes++;
        recorded = { operationId: input.operationId, stage: 'name' };
        throw new Error('rpc_outcome_indeterminate');
      },
      async readNativeProfileOperation(actor, input) {
        assert.deepEqual(actor, identity);
        return input.operationId === recorded?.operationId ? recorded : null;
      },
    },
  });
  await assert.rejects(profile.save('password-admitted', { operationId: op, patch: { username: 'alice' } }),
    /rpc_outcome_indeterminate/);
  assert.deepEqual(await profile.operation('password-admitted', { operationId: op }),
    { operationId: op, stage: 'name' });
  assert.equal(writes, 1);
});

test('an RPC gateway error after a dispatched profile write is indeterminate', async () => {
  for (const status of [408, 429, 500, 502, 504]) {
    let calls = 0;
    const store = new LocalSupabaseRpcStore({ url: 'http://127.0.0.1:55821',
      serviceKey: 'synthetic-service-key-32-characters', fetchImpl: async () => {
        calls++;
        return new Response(null, { status });
      } });
    await assert.rejects(store.saveNativeProfile(identity, { operationId: op, patch: { username: 'alice' } }),
      /rpc_outcome_indeterminate/);
    assert.equal(calls, 1);
  }
});

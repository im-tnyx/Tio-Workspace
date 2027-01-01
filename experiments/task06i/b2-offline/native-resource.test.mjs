import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLocalResourceStore, createNativeResource } from './local-supabase/supabase/functions/_shared/native-resource.mjs';
import { createNativeBrokerHttpHandler } from './local-supabase/supabase/functions/_shared/edge-http.mjs';

const userId = '10000000-1000-4000-8000-100000000000';
const sessionId = '20000000-1000-4000-8000-100000000000';
const operationId = '30000000-1000-4000-8000-100000000000';
const actor = { userId, sessionId };
const token = role => `header.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.synthetic-signature`;
const key = token('b2_resource_broker');

test('resource methods derive both identities from live broker admission', async () => {
  const calls = [];
  const resource = createNativeResource({ broker: { async admittedSession(token) {
    if (token !== 'admitted') throw new Error('application_authorization_denied');
    return { ...actor, email: 'test@example.invalid' };
  } }, store: {
    async read(a) { calls.push(a); return { value: null }; },
    async write(a, input) { calls.push(a); return input; },
    async operation(a, input) { calls.push(a); return input; },
    async edge(a) { calls.push(a); return true; },
  } });
  assert.deepEqual(await resource.read('admitted'), { value: null });
  assert.deepEqual(await resource.write('admitted', { operationId, value: 'fixture' }), { operationId, value: 'fixture' });
  assert.deepEqual(await resource.operation('admitted', { operationId }), { operationId });
  assert.deepEqual(await resource.edge('admitted'), { allowed: true });
  assert.deepEqual(calls, [actor, actor, actor, actor]);
  for (const token of ['otp', 'unadmitted', 'revoked']) await assert.rejects(resource.read(token));
});

test('resource methods reject caller-selected ownership, stages and malformed writes', async () => {
  let writes = 0;
  const resource = createNativeResource({ broker: { admittedSession: async () => actor },
    store: { async write() { writes++; } } });
  for (const input of [
    { operationId, value: 'x', userId }, { operationId, value: 'x', sessionId },
    { operationId, value: 'x', eligible: true }, { operationId, value: '' },
    { operationId, value: 'x'.repeat(121) }, { operationId, value: '\n' },
    { operationId: 'bad', value: 'x' }, { operationId },
  ]) await assert.rejects(resource.write('admitted', input));
  await assert.rejects(resource.operation('admitted', { operationId, userId }));
  assert.equal(writes, 0);
});

test('resource store exposes fixed RPCs using the separate scoped bearer', async () => {
  const calls = [];
  const store = createLocalResourceStore({ url: 'http://127.0.0.1:55821', anonKey: 'anon-key', resourceKey: key,
    fetchImpl: async (url, options) => {
      calls.push({ url, headers: options.headers, body: JSON.parse(options.body) });
      return Response.json(url.endsWith('authorize_local_edge') ? true : { value: 'fixture' });
    } });
  await store.read(actor);
  await store.write(actor, { operationId, value: 'fixture' });
  await store.operation(actor, { operationId });
  assert.equal(await store.edge(actor), true);
  assert.deepEqual(calls.map(call => call.url.split('/').at(-1)),
    ['read_local_resource', 'write_local_resource', 'read_local_resource_operation', 'authorize_local_edge']);
  assert.ok(calls.every(call => call.headers.apikey === 'anon-key' && call.headers.Authorization === `Bearer ${key}`));
  assert.ok(calls.every(call => call.body.p_user_id === userId && call.body.p_session_id === sessionId));
});

test('resource store never retries uncertain outcomes and rejects nonlocal endpoints', async () => {
  assert.throws(() => createLocalResourceStore({ url: 'https://example.com', anonKey: 'anon', resourceKey: key }));
  for (const wrong of [token('service_role'), token('authenticated'), token('anon'), 'invalid-key']) {
    assert.throws(() => createLocalResourceStore({ url: 'http://127.0.0.1:55821', anonKey: 'anon', resourceKey: wrong }),
      /resource_key_required/);
  }
  for (const status of [408, 429, 500, 502, 504]) {
    let count = 0;
    const store = createLocalResourceStore({ url: 'http://127.0.0.1:55821', anonKey: 'anon', resourceKey: key,
      fetchImpl: async () => { count++; return new Response(null, { status }); } });
    await assert.rejects(store.write(actor, { operationId, value: 'x' }), /rpc_outcome_indeterminate/);
    assert.equal(count, 1);
  }
});

test('HTTP denies missing authorization and reports uncertain writes as unavailable', async () => {
  const resource = createNativeResource({ broker: { async admittedSession(token) {
    if (token !== 'admitted') throw new Error('application_authorization_denied');
    return actor;
  } }, store: { async edge() { return false; }, async write() { throw new Error('rpc_outcome_indeterminate'); } } });
  const handle = createNativeBrokerHttpHandler({}, null, null, resource);
  const request = (path, token, body) => new Request(`http://localhost/b2-auth${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body && { body: JSON.stringify(body) }),
  });
  assert.equal((await handle(request('/native/edge/authorize', 'otp'))).status, 401);
  assert.equal((await handle(request('/native/edge/authorize', 'admitted'))).status, 401);
  assert.equal((await handle(request('/native/data/write', 'admitted', { operationId, value: 'x' }))).status, 503);
  assert.equal((await handle(request('/native/data/write', 'admitted', { operationId, value: 'x', userId }))).status, 401);
});

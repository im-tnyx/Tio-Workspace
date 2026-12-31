import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { LocalSupabaseAuthAdmin, localSupabaseUrl } from './local-supabase/supabase/functions/_shared/supabase-admin.mjs';
import { LocalSupabaseRpcStore } from './local-supabase/supabase/functions/_shared/supabase-rpc-store.mjs';
import { createEdgeHttpHandler } from './local-supabase/supabase/functions/_shared/edge-http.mjs';

const origin = 'http://127.0.0.1:55821';
const key = 'synthetic-test-service-key-000000000000';

test('provider and RPC adapters reject non-local URLs before any request', () => {
  for (const url of ['https://project.supabase.co', 'http://192.168.1.2:55821',
    'http://localhost.evil.test:55821', 'http://127.0.0.1:55821/auth/v1',
    'http://user:password@127.0.0.1:55821']) {
    assert.throws(() => localSupabaseUrl(url), /non_local_provider_url/);
    assert.throws(() => new LocalSupabaseAuthAdmin({ url, serviceKey: key }), /non_local_provider_url/);
    assert.throws(() => new LocalSupabaseRpcStore({ url, serviceKey: key }), /non_local_provider_url/);
  }
  assert.throws(() => localSupabaseUrl('http://kong:8000'), /non_local_provider_url/);
  assert.equal(localSupabaseUrl('http://kong:8000', { allowDockerInternal: true }), 'http://kong:8000');
});

test('Admin operations use server key, bind identity and never retry ambiguous mutation', async () => {
  const id = randomUUID();
  const operationId = randomUUID();
  const calls = [];
  let user;
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    assert.equal(options.headers.apikey, key);
    assert.equal(options.headers.Authorization, `Bearer ${key}`);
    if (options.method === 'POST') {
      assert.equal(JSON.parse(options.body).email_confirm, false);
      user = { id, email: 'synthetic@example.invalid',
        app_metadata: JSON.parse(options.body).app_metadata };
      return Response.json(user);
    }
    if (options.method === 'PUT') {
      const attributes = JSON.parse(options.body);
      assert.equal(attributes.password, 'synthetic-local-password-123');
      assert.equal(attributes.email_confirm, true);
      user = { ...user, app_metadata: attributes.app_metadata };
      return Response.json(user);
    }
    if (url.endsWith(`/admin/users/${id}`)) return Response.json(user);
    return Response.json({ users: user ? [user] : [] });
  };
  const admin = new LocalSupabaseAuthAdmin({ url: origin, serviceKey: key, fetchImpl });
  assert.equal(await admin.createProvisional({ email: 'SYNTHETIC@example.invalid', operationId }), id);
  assert.equal((await admin.inspectOperation({ email: 'synthetic@example.invalid', operationId })).id, id);
  assert.equal(await admin.enrollPassword({ userId: id, email: 'SYNTHETIC@example.invalid',
    password: 'synthetic-local-password-123',
    operationId }), id);
  assert.equal((await admin.getById(id)).provisional, false);
  assert.equal(calls.filter(call => call.options.method === 'POST').length, 1);
  assert.equal(calls.filter(call => call.options.method === 'PUT').length, 1);

  let ambiguousCalls = 0;
  const ambiguous = new LocalSupabaseAuthAdmin({ url: origin, serviceKey: key,
    fetchImpl: async () => { ambiguousCalls++; throw new Error('secret upstream details'); } });
  await assert.rejects(ambiguous.createProvisional({ email: 'unknown@example.invalid',
    operationId: randomUUID() }), /admin_outcome_indeterminate/);
  assert.equal(ambiguousCalls, 1);
});

test('Admin rejects mismatched UUID, email and lifecycle before password dispatch', async () => {
  for (const provisional of [true, false]) {
    const id = randomUUID();
    const email = 'verified@example.invalid';
    const bound = { id, email, app_metadata: { b2_provisional: provisional } };
    for (const [user, rejection] of [
      [{ ...bound, id: randomUUID() }, /admin_identity_mismatch/],
      [{ ...bound, email: 'different@example.invalid' }, /admin_identity_mismatch/],
      [{ ...bound, app_metadata: { b2_provisional: !provisional } }, /admin_lifecycle_mismatch/],
      [{ id, email }, /admin_lifecycle_mismatch/],
      [{ ...bound, app_metadata: { b2_provisional: String(provisional) } }, /admin_lifecycle_mismatch/],
    ]) {
      const methods = [];
      const admin = new LocalSupabaseAuthAdmin({ url: origin, serviceKey: key,
        fetchImpl: async (_url, options) => {
          methods.push(options.method);
          return Response.json(user);
        } });
      const input = { userId: id, email, password: 'synthetic-local-password-123',
        operationId: randomUUID() };
      await assert.rejects(provisional ? admin.enrollPassword(input) : admin.resetPassword(input), rejection);
      assert.deepEqual(methods, ['GET']);
    }
  }
});

test('Admin detects a changed identity in the password update response', async () => {
  const id = randomUUID();
  const operationId = randomUUID();
  let putCount = 0;
  const admin = new LocalSupabaseAuthAdmin({ url: origin, serviceKey: key,
    fetchImpl: async (_url, options) => {
      if (options.method === 'PUT') {
        putCount++;
        return Response.json({ id, email: 'different@example.invalid',
          app_metadata: { b2_provisional: false, b2_operation_id: operationId } });
      }
      return Response.json({ id, email: 'verified@example.invalid',
        app_metadata: { b2_provisional: false } });
    } });
  await assert.rejects(admin.resetPassword({ userId: id, email: 'verified@example.invalid',
    password: 'synthetic-local-password-123', operationId }), /admin_identity_mismatch/);
  assert.equal(putCount, 1);
});

test('Edge HTTP contract rejects direct mutation and hides internal errors', async () => {
  const handler = createEdgeHttpHandler({
    requestOtp: async () => { throw new Error(`secret-${key}`); },
    verifyOtp: async () => ({ grantId: randomUUID() }),
  });
  const url = `${origin}/functions/v1/b2-auth/signup/request`;
  const response = await handler(new Request(url, { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'synthetic@example.invalid' }) }));
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: 'request_rejected' });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const bypass = await handler(new Request(`${origin}/functions/v1/b2-auth/password/update`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }));
  assert.equal(bypass.status, 400);
  assert.ok(!(await bypass.text()).includes(key));
  const largeBody = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('😀'.repeat(600))); controller.close(); },
  });
  const oversized = await handler(new Request(url, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: largeBody, duplex: 'half' }));
  assert.equal(oversized.status, 400);
});

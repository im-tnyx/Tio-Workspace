import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createNativeBrokerHttpHandler } from './local-supabase/supabase/functions/_shared/edge-http.mjs';
import { createNativeStorage } from './local-supabase/supabase/functions/_shared/native-storage.mjs';

const key = role => 'local.' + Buffer.from(JSON.stringify({ role })).toString('base64url') + '.test';
const keys = { anonKey: key('anon'), brokerKey: key('b2_storage_broker'), ioKey: key('b2_storage_io') };
const who = { userId: randomUUID(), sessionId: randomUUID() };
const id = randomUUID();
const operationId = randomUUID();
const upload = { operationId, size: 4096, sample: 'A' };
const ticket = (action, dispatch, done) => ({ operationId, action, dispatch, done, object: dispatch ? id : null });
const json = value => Response.json(value);
function fixture(...responses) {
  const calls = [], admissions = [];
  const broker = { async admittedSession(token) {
    admissions.push(token);
    if (token !== 'live') throw new Error('denied');
    return who;
  } };
  const storage = createNativeStorage({ ...keys, broker, async fetchImpl(url, options) {
    calls.push({ url, ...options });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  } });
  const handle = createNativeBrokerHttpHandler(broker, null, null, {}, storage);
  const request = (action, body = {}, token = 'live') => handle(new Request(
    'http://localhost/b2-auth/native/storage/' + action, { method: 'POST', body: JSON.stringify(body),
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' } }));
  return { request, calls, admissions };
}

test('storage rejects broad and swapped roles and stays unavailable without opt-in', async () => {
  for (const ioKey of [keys.anonKey, keys.brokerKey, key('service_role'), undefined])
    assert.throws(() => createNativeStorage({ ...keys, ioKey }));
  assert.throws(() => createNativeStorage({ ...keys, brokerKey: keys.ioKey }));
  const off = createNativeBrokerHttpHandler({});
  assert.equal((await off(new Request('http://localhost/native/storage/upload', { method: 'POST' }))).status, 404);
});

test('storage validates every session and fails closed before object access', async () => {
  const { request, calls, admissions } = fixture(new Response(null, { status: 403 }), new Error('offline'));
  for (const [action, body] of [['download', {}], ['cleanup', { operationId }], ['upload', upload],
    ['operation', { operationId }]]) assert.equal((await request(action, body, 'revoked')).status, 401);
  assert.equal((await request('download')).status, 401);
  assert.equal((await request('download')).status, 503);
  assert.equal(admissions.length, 6);
  assert.equal(calls.length, 2);
  assert.deepEqual(JSON.parse(calls[0].body), { p_action: 'download', p_user_id: who.userId,
    p_session_id: who.sessionId, p_operation_id: null, p_sample: null, p_size: null });
});

test('storage rejects ownership, arbitrary content, path, extra fields and unbounded input', async () => {
  const { request, calls } = fixture();
  for (const patch of [{ userId: id }, { object: id }, { path: '../file' }, { size: 4097 }, { size: -1 },
    { size: 0 }, { size: 1.5 }, { sample: 'data' }, { operationId: 'bad' }, { sample: 'A'.repeat(3000) }])
    assert.equal((await request('upload', { ...upload, ...patch })).status, 401);
  assert.equal((await request('cleanup', { operationId, bucket: 'x' })).status, 401);
  assert.equal((await request('download?owner=1')).status, 400);
  assert.equal((await request('sign')).status, 404);
  assert.equal(calls.length, 0);
});

test('storage streams one bounded synthetic upload then checks the catalog without leaking keys', async () => {
  const { request, calls } = fixture(json(ticket('upload', true, false)), json({}), json(ticket('upload', false, true)));
  const result = await request('upload', upload);
  assert.deepEqual(await result.json(), { operationId, action: 'upload', state: 'complete' });
  assert.equal(calls.length, 3);
  assert.equal(calls[0].headers.Authorization, 'Bearer ' + keys.brokerKey);
  assert.equal(calls[1].url, 'http://storage:5000/object/b2-synthetic/' + id);
  assert.equal(calls[1].headers.Authorization, 'Bearer ' + keys.ioKey);
  assert.equal(calls[1].headers['x-upsert'], 'false');
  assert.equal(await new Response(calls[1].body).text(), 'A'.repeat(4096));
  assert.equal(JSON.parse(calls[2].body).p_action, 'operation');
  assert.ok(calls.every(call => call.redirect === 'error' && call.signal));
});

test('storage uncertain writes reconcile by owner-scoped readback without repeating IO', async () => {
  for (const action of ['upload', 'cleanup']) {
    const pending = ticket(action, false, false);
    const { request, calls } = fixture(json(ticket(action, true, false)), new Error('lost reply'),
      json(pending), json(pending), json(ticket(action, false, true)));
    const body = action === 'upload' ? upload : { operationId };
    assert.equal((await request(action, body)).status, 503);
    assert.equal((await request(action, body)).status, 202);
    assert.equal((await request('operation', { operationId })).status, 202);
    assert.equal((await (await request('operation', { operationId })).json()).state, 'complete');
    assert.equal(calls.filter(c => c.url.startsWith('http://storage:')).length, 1);
    assert.equal(calls[1].method, action === 'cleanup' ? 'DELETE' : 'POST');
  }
});

test('storage download bounds bytes, suppresses upstream metadata and rejects corrupt streams', async () => {
  for (const content of ['AA', 'AB', 'A', 'AAA']) {
    const { request } = fixture(json({ object: id, size: 2, sample: 'A' }), new Response(content, { headers: {
      'content-type': 'application/octet-stream', 'content-length': '2', 'x-secret': 'private' } }));
    const result = await request('download');
    assert.equal(result.headers.get('cache-control'), 'private, no-store');
    assert.equal(result.headers.has('x-secret'), false);
    if (content === 'AA') assert.equal(await result.text(), content);
    else await assert.rejects(result.text());
  }
});

test('storage rejects malformed reservations, readback dispatch and indeterminate finalization', async () => {
  for (const row of [null, {}, { ...ticket('upload', true, false), object: '../key' },
    ticket('cleanup', true, false), { ...ticket('upload', true, false), operationId: id }]) {
    const { request, calls } = fixture(json(row));
    assert.equal((await request('upload', upload)).status, 503);
    assert.equal(calls.length, 1);
  }
  const bad = fixture(json(ticket('cleanup', true, false)));
  assert.equal((await bad.request('operation', { operationId })).status, 503);
  assert.equal(bad.calls.length, 1);
  const lost = fixture(json(ticket('cleanup', true, false)), json({}), new Response(null, { status: 503 }));
  assert.equal((await lost.request('cleanup', { operationId })).status, 503);
});

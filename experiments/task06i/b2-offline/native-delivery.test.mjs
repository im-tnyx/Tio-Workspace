import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { createNativeBrokerHttpHandler } from './local-supabase/supabase/functions/_shared/edge-http.mjs';
import { createLocalDeliveryHook } from './local-supabase/supabase/functions/_shared/native-delivery.mjs';

const now = Date.UTC(2027, 0, 1);
const endpoint = 'http://127.0.0.1:55821/functions/v1/b2-auth/native/send-email';
const key = Buffer.alloc(32, 1);
const role = name => 'fixture.' + Buffer.from(JSON.stringify({ role: name })).toString('base64url') + '.fixture';
const settings = {
  clock: () => now, anonKey: 'synthetic-public', brokerKey: role('b2_delivery_broker'),
  secret: 'v1,whsec_' + key.toString('base64'), ledgerKey: Buffer.alloc(32, 2).toString('base64'),
};
const id = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const event = () => ({
  metadata: { uuid: id(1), time: new Date(now).toISOString(), name: 'send-email' },
  user: { id: id(2), email: 'Test@Example.invalid' },
  email_data: { email_action_type: 'signup', token: '000001', token_hash: 'unused' },
});

function signed(payload = event(), { attempt = id(3), time = now, secret = key, suffix = '' } = {}) {
  const raw = JSON.stringify(payload);
  const stamp = String(time / 1000);
  const signature = createHmac('sha256', secret).update(attempt + '.' + stamp + '.' + raw).digest('base64');
  return new Request(endpoint, { method: 'POST', body: raw + suffix, headers: {
    'content-type': 'application/json', 'webhook-id': attempt, 'webhook-timestamp': stamp,
    'webhook-signature': 'v1,' + signature,
  } });
}

function fixture(replies) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, options, body, action: body.p_action ?? 'mail' });
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    if (reply instanceof Response) return reply;
    return Response.json(reply);
  };
  const handler = createLocalDeliveryHook({ ...settings, fetchImpl });
  return { hook: createNativeBrokerHttpHandler({}, null, null, null, null, handler),
    calls, actions: () => calls.map(c => c.action) };
}

test('local delivery is opt-in and requires separate signing, recipient and scoped RPC credentials', async () => {
  assert.equal((await createNativeBrokerHttpHandler({})(signed())).status, 404);
  for (const override of [
    { secret: '' }, { secret: settings.secret + ',' }, { ledgerKey: key.toString('base64') },
    { anonKey: '' }, { brokerKey: settings.anonKey }, { brokerKey: role('service_role') },
    { brokerKey: role('b2_resource_broker') }, { ledgerKey: 'missing' },
  ]) assert.throws(() => createLocalDeliveryHook({ ...settings, ...override }), /delivery_unavailable/);
});

test('authenticate the exact body, fresh timestamp and attempt ID before any parsing or I/O', async () => {
  const { hook, calls } = fixture([]);
  const unsigned = signed();
  unsigned.headers.delete('webhook-signature');
  const changed = signed();
  changed.headers.set('webhook-id', id(4));
  const duplicate = signed();
  duplicate.headers.append('webhook-signature', duplicate.headers.get('webhook-signature'));
  for (const request of [unsigned, changed, duplicate, signed(event(), { suffix: ' ' }),
    signed(event(), { time: now - 61000 }), signed(event(), { time: now + 61000 }),
    signed(event(), { secret: Buffer.alloc(32, 3) })]) {
    const result = await hook(request);
    assert.equal(result.status, 401);
    assert.equal(await result.text(), '');
  }
  assert.equal(calls.length, 0);
});

test('reject unbounded bodies and routes outside the single JSON POST contract', async () => {
  const { hook, calls } = fixture([]);
  const type = signed();
  type.headers.set('content-type', 'text/plain');
  const large = signed();
  large.headers.set('content-length', '17000');
  for (const req of [new Request(endpoint), type, large, new Request(endpoint + '?test=1', signed())])
    assert.equal((await hook(req)).status, 400);
  assert.equal((await hook(signed({ ...event(), extra: 'x'.repeat(16384) }))).status, 401);
  assert.equal(calls.length, 0);
});

test('the signed envelope must match the pinned hook and the synthetic OTP delivery scope', async () => {
  const { hook, calls } = fixture([]);
  for (const [group, property, value] of [
    ['metadata', 'uuid', null], ['metadata', 'name', 'send-sms'],
    ['metadata', 'time', new Date(now - 61000).toISOString()], ['user', 'id', 'missing'],
    ['user', 'email', 'test@example.org'], ['user', 'email', 'test\n@example.invalid'],
    ['email_data', 'token', 123456], ['email_data', 'token', '12345'],
    ['email_data', 'email_action_type', 'email_change'], ['email_data', 'email_action_type', '__proto__'],
  ]) {
    const valueToSend = event();
    valueToSend[group][property] = value;
    assert.equal((await hook(signed(valueToSend))).status, 400);
  }
  assert.equal(calls.length, 0);
});

test('signup, recovery and magic link share one opaque recipient budget and fixed local destinations', async () => {
  const recipients = new Set();
  const bindings = new Set();
  for (const [index, purpose] of ['signup', 'recovery', 'magiclink'].entries()) {
    const { hook, calls, actions } = fixture(['dispatch', { ID: 'fixture' }, 'sent']);
    const body = event();
    body.metadata.uuid = id(index + 10);
    body.email_data.email_action_type = purpose;
    if (index) body.user.email = ' test@example.invalid ';
    const reply = await hook(signed(body));
    assert.equal(reply.status, 204);
    assert.equal(reply.headers.get('cache-control'), 'no-store');
    assert.deepEqual(actions(), ['reserve', 'mail', 'finish']);
    const [reserve, mail, finish] = calls;
    assert.ok(calls.every(c => c.options.redirect === 'error' && c.options.method === 'POST' && c.options.signal));
    assert.equal(reserve.url, 'http://kong:8000/rest/v1/rpc/local_native_delivery');
    assert.equal(finish.url, reserve.url);
    assert.ok(reserve.options.headers.Authorization === 'Bearer ' + settings.brokerKey);
    assert.equal(reserve.options.headers['Content-Profile'], 'private_auth');
    assert.deepEqual(Object.keys(reserve.body).sort(), ['p_action', 'p_binding', 'p_event', 'p_key_tag', 'p_recipient']);
    assert.ok(reserve.body.p_event === body.metadata.uuid);
    for (const field of ['p_recipient', 'p_binding', 'p_key_tag'])
      assert.ok(/^[a-f0-9]{64}$/.test(reserve.body[field]) && reserve.body[field] === finish.body[field]);
    recipients.add(reserve.body.p_recipient);
    bindings.add(reserve.body.p_binding);
    assert.equal(mail.url, 'http://mailpit:8025/api/v1/send');
    assert.deepEqual(Object.keys(mail.options.headers), ['Content-Type']);
    assert.ok(mail.body.To.length === 1 && mail.body.To[0].Email === 'test@example.invalid' &&
      mail.body.Text === 'Tio local verification code: ' + body.email_data.token && !mail.body.HTML);
  }
  assert.equal(recipients.size, 1);
  assert.equal(bindings.size, 3);
});

test('retry with a new attempt header keeps the event identity and never re-dispatches a sent event', async () => {
  const { hook, actions, calls } = fixture(['dispatch', { ID: 'ok' }, 'sent', 'sent', 'conflict']);
  assert.equal((await hook(signed())).status, 204);
  assert.equal((await hook(signed(event(), { attempt: id(7), time: now + 1000 }))).status, 204);
  assert.deepEqual(calls[0].body, calls[3].body);
  const altered = event();
  altered.email_data.token = '000002';
  assert.equal((await hook(signed(altered))).status, 503);
  assert.notEqual(calls[0].body.p_binding, calls[4].body.p_binding);
  assert.deepEqual(actions(), ['reserve', 'mail', 'finish', 'reserve', 'reserve']);
});

test('throttle maps to the pinned structured error and reveals no delivery details', async () => {
  const { hook, actions } = fixture(['denied']);
  const res = await hook(signed());
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { error: { http_code: 429, message: 'request_rejected' } });
  assert.equal(res.headers.has('retry-after'), false);
  assert.deepEqual(actions(), ['reserve']);
});

test('failed, conflicting or unknown ledger reservations cannot authorize dispatch', async () => {
  for (const state of ['pending', 'conflict', false, null, new Error('lost'), new Response(null, { status: 500 })]) {
    const { hook, actions } = fixture([state]);
    const result = await hook(signed());
    assert.equal(result.status, 503);
    assert.equal(await result.text(), '');
    assert.deepEqual(actions(), ['reserve']);
  }
});

test('missing Mailpit acknowledgement fences the operation even on a retry', async () => {
  for (const failure of [new Error('lost'), {}, new Response(null, { status: 500 })]) {
    const { hook, actions } = fixture(['dispatch', failure, 'pending']);
    assert.equal((await hook(signed())).status, 503);
    assert.equal((await hook(signed(event(), { attempt: id(9) }))).status, 503);
    assert.deepEqual(actions(), ['reserve', 'mail', 'reserve']);
  }
});

test('lost finalization reads back the same operation once and only accepts durable success', async () => {
  for (const state of ['sent', 'pending', new Error('unavailable')]) {
    const { hook, calls, actions } = fixture(['dispatch', { ID: 'ok' }, new Error('lost'), state]);
    assert.equal((await hook(signed())).status, state === 'sent' ? 204 : 503);
    assert.deepEqual(actions(), ['reserve', 'mail', 'finish', 'read']);
    assert.deepEqual(calls[3].body, { ...calls[0].body, p_action: 'read' });
  }
});

import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { beforeEach, test } from 'node:test';
import { classifyBrevoReceipt, previewBrevoRequest } from './brevo-delivery.local.mjs';
import { createLocalDeliveryHook } from './local-supabase/supabase/functions/_shared/native-delivery.mjs';

const now = Date.UTC(2027, 0, 1);
const key = Buffer.alloc(32, 7);
const id = n => '20000000-0000-4000-8000-' + String(n).padStart(12, '0');
const digits = String(7).padStart(6, '0');
const recipient = 'fixture+local@example.invalid';
const example = { messageId: '<synthetic@relay.example.invalid>' };
const message = {
  From: { Email: 'local@example.invalid' }, To: [{ Email: recipient }],
  Subject: 'Confirm your email address', Text: 'Tio local verification code: ' + digits,
};

beforeEach(t => {
  const blocked = t.mock.method(globalThis, 'fetch', () => { throw new Error('offline_only'); });
  t.after(() => assert.equal(blocked.mock.callCount(), 0));
});

function signed(action, attempt) {
  const raw = JSON.stringify({
    metadata: { uuid: id(1), time: new Date(now).toISOString(), name: 'send-email' },
    user: { id: id(2), email: '  Fixture+Local@Example.invalid  ', user_metadata: { name: 'ignored' } },
    email_data: { email_action_type: action, token: digits, token_hash: 'unused', redirect_to: 'unused' },
  });
  const stamp = String(now / 1000);
  const signature = createHmac('sha256', key).update(id(attempt) + '.' + stamp + '.' + raw).digest('base64');
  return new Request('http://127.0.0.1/functions/v1/b2-auth/native/send-email', {
    method: 'POST', body: raw, headers: {
      'content-type': 'application/json', 'webhook-id': id(attempt),
      'webhook-timestamp': stamp, 'webhook-signature': 'v1,' + signature,
    },
  });
}

// Replace both existing fetch destinations in memory. Only the local hook decides
// when to dispatch or settle. Scripted ledger replies do not exercise PostgreSQL.
function fixture(ledger, status = 201, receipt = example) {
  const actions = [];
  const previews = [];
  let reservation;
  async function fetchImpl(url, options) {
    if (options.method !== 'POST' || options.redirect !== 'error' || options.signal.aborted)
      throw new Error('unexpected_request');
    if (url === 'http://kong:8000/rest/v1/rpc/local_native_delivery') {
      const { p_action: action, ...identity } = JSON.parse(options.body);
      if (!['reserve', 'finish', 'read'].includes(action)) throw new Error('unexpected_action');
      reservation ??= JSON.stringify(identity);
      if (identity.p_event !== id(1) || JSON.stringify(identity) !== reservation)
        throw new Error('changed_operation');
      actions.push(action);
      const state = ledger.shift();
      if (state instanceof Error) throw state;
      return Response.json(state);
    }
    if (url !== 'http://mailpit:8025/api/v1/send' ||
        Object.keys(options.headers).length !== 1 || options.headers['Content-Type'] !== 'application/json')
      throw new Error('unexpected_destination');
    actions.push('preview');
    const draft = previewBrevoRequest(options.body);
    if (!draft) return new Response(null, { status: 400 });
    previews.push(draft);
    if (receipt instanceof Error) throw receipt;
    // Translate a simulated acceptance into the local sink's acknowledgement only here.
    return classifyBrevoReceipt(status, receipt) === 'accepted'
      ? Response.json({ ID: 'synthetic' }) : new Response(null, { status: 503 });
  }
  const role = Buffer.from(JSON.stringify({ role: 'b2_delivery_broker' })).toString('base64url');
  const hook = createLocalDeliveryHook({
    fetchImpl, clock: () => now, anonKey: 'fixture', brokerKey: 'fixture.' + role + '.fixture',
    secret: 'v1,whsec_' + key.toString('base64'), ledgerKey: Buffer.alloc(32, 8).toString('base64'),
  });
  return { invoke: (action = 'signup', attempt = 3) => hook(signed(action, attempt)), actions, previews };
}

test('the hook projects one synthetic plain-text message per allowed purpose without metadata', async () => {
  for (const [purpose, subject] of [
    ['signup', message.Subject], ['recovery', 'Reset your password'], ['magiclink', 'Your local sign-in code'],
  ]) {
    const { invoke, actions, previews } = fixture(['dispatch', 'sent']);
    const result = await invoke(purpose);
    assert.equal(result.status, 204);
    assert.equal(result.body, null);
    assert.deepEqual(actions, ['reserve', 'preview', 'finish']);
    const expected = {
      method: 'POST', path: '/v3/smtp/email',
      body: { sender: { email: message.From.Email }, to: [{ email: recipient }], subject, textContent: message.Text },
    };
    // Do not print payloads on failure.
    assert.ok(JSON.stringify(previews) === JSON.stringify([expected]));
    assert.ok(Object.isFrozen(previews[0].body.to[0]));
  }
});

test('reject extra fields, multiple or non-synthetic addresses, ambiguous JSON and changed content', () => {
  const raw = JSON.stringify(message);
  for (const invalid of [
    null, '{', 'null', '[]', ' '.repeat(513), '{"To":[],' + raw.slice(1),
    ...[
      { From: { Email: 'other@example.invalid' } }, { To: [] }, { To: [...message.To, ...message.To] },
      { To: [{ Email: 'fixture@example.org' }] }, { To: [{ Email: recipient, Name: 'extra' }] },
      { To: [{ Email: [recipient] }] }, { Bcc: [] }, { Headers: {} }, { Subject: 'unapproved' },
      { Text: message.Text + '\r\n' }, { Text: message.Text.slice(0, -1) }, { Text: [message.Text] },
    ].map(change => JSON.stringify({ ...message, ...change })),
  ]) assert.ok(previewBrevoRequest(invalid) === null);
});

test('only the single-message acceptance example settles a dispatch', () => {
  assert.equal(classifyBrevoReceipt(201, example), 'accepted');
  for (const status of [200, 202, 204, 302, 400, 401, 429, 500, '201'])
    assert.equal(classifyBrevoReceipt(status, example), 'pending');
  for (const body of [null, {}, [example], { messageIds: [example.messageId] }, { ...example, error: 'unused' },
    ...['', ' ', '<>', '<.@.>', 'unknown', example.messageId + '\n', [example.messageId],
      '<' + 'a'.repeat(256) + '@example.invalid>'].map(messageId => ({ messageId }))])
    assert.equal(classifyBrevoReceipt(201, body), 'pending');
});

test('denied, pending, conflicting and settled reservations never reach the preview', async () => {
  for (const [state, status] of [['denied', 200], ['pending', 503], ['conflict', 503], ['sent', 204]]) {
    const { invoke, actions } = fixture([state]);
    const response = await invoke();
    assert.equal(response.status, status);
    if (state === 'denied') assert.equal((await response.json()).error.http_code, 429);
    assert.deepEqual(actions, ['reserve']);
  }
});

test('ambiguous receipts and errors leave the reservation pending without fallback or redispatch', async () => {
  for (const [status, body] of [[201, {}], [429, example], [503, example], [0, new Error('timeout')]]) {
    const { invoke, actions } = fixture(['dispatch', 'pending'], status, body);
    for (const attempt of [3, 4]) {
      const response = await invoke('recovery', attempt);
      assert.equal(response.status, 503);
      assert.equal(response.body, null);
    }
    assert.deepEqual(actions, ['reserve', 'preview', 'reserve']);
  }
});

test('lost settlement response permits just one readback before deciding the hook result', async () => {
  for (const [state, status] of [['sent', 204], ['pending', 503], [new Error('unavailable'), 503]]) {
    const { invoke, actions } = fixture(['dispatch', new Error('write_unknown'), state]);
    assert.equal((await invoke()).status, status);
    assert.deepEqual(actions, ['reserve', 'preview', 'finish', 'read']);
  }
});

test('an acknowledged event replay returns an empty acknowledgement without another preview', async () => {
  const { invoke, actions } = fixture(['dispatch', 'sent', 'sent']);
  for (const attempt of [3, 4]) {
    const response = await invoke('signup', attempt);
    assert.equal(response.status, 204);
    assert.equal(response.body, null);
  }
  assert.deepEqual(actions, ['reserve', 'preview', 'finish', 'reserve']);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { AuthApiError, AuthRetryableFetchError } from '@supabase/supabase-js';
import { cachedSessionOwner, checkSessionError, createDeviceStore, eligibleDeviceOwner, publishSession,
  type Binding, type DevicePorts } from '../src/platform/auth/deviceStore.ts';

const owner = randomUUID();
const other = randomUUID();
const admitted = async () => owner;

test('only an intact same-owner SDK session supports offline use, including after token expiry', () => {
  const saved = { user: { id: owner }, access_token: 'synthetic', refresh_token: 'synthetic',
    token_type: 'bearer', expires_at: 1 };
  assert.equal(cachedSessionOwner(owner, JSON.stringify(saved)), owner);
  assert.equal(cachedSessionOwner(other, JSON.stringify(saved)), null);
  for (const field of Object.keys(saved)) {
    assert.equal(cachedSessionOwner(owner, JSON.stringify({ ...saved, [field]: undefined })), null);
  }
  for (const invalid of [null, '{', JSON.stringify({ user: saved.user })])
    assert.equal(cachedSessionOwner(owner, invalid), null);
});

test('stale sign-in is rejected during admission, binding publication or refresh startup', async () => {
  for (const at of [1, 2, 3]) {
    let calls = 0;
    const next = async () => { calls++; };
    await assert.rejects(publishSession(() => calls !== at, async () => { await next(); return true; }, next, next));
    assert.equal(calls, at);
  }
  const { gate, ports } = fixture();
  ports.exists = async () => { gate.pause(); return false; };
  assert.equal(await gate.accepts(owner), false);
});

test('transient broker outages preserve only previously verified offline access across restart', async () => {
  for (const status of [0, 408, 429, 503, 401, 403]) {
    const { gate, ports } = fixture();
    const unavailable = () => eligibleDeviceOwner('http://127.0.0.1:55821', 'anon', 'synthetic', async () => {
      if (!status) throw new TypeError('network unavailable');
      return new Response(null, { status });
    });
    await assert.rejects(gate.online(unavailable));
    await assert.rejects(gate.offline(admitted));
    await gate.online(admitted);
    await assert.rejects(gate.online(unavailable));
    const restart = createDeviceStore(ports);
    if (status === 401 || status === 403) await assert.rejects(restart.offline(admitted));
    else assert.equal(await restart.offline(admitted), 'local-only');
  }
});

test('retryable SDK refresh outage retains expired offline session, invalid refresh revokes it', async () => {
  const { gate, ports } = fixture();
  const saved = JSON.stringify({ user: { id: owner }, token_type: 'bearer', expires_at: 1,
    access_token: 'synthetic', refresh_token: 'expired' });
  const cached = async () => cachedSessionOwner(owner, saved);
  await gate.online(admitted);
  for (const error of [new AuthRetryableFetchError('offline', 0), new AuthApiError('busy', 503, undefined),
    new AuthApiError('invalid', 400, 'refresh_token_not_found')]) {
    await assert.rejects(gate.online(async () => { checkSessionError(error); return owner; }));
    const restart = createDeviceStore(ports);
    if (error.status === 400) await assert.rejects(restart.offline(cached));
    else assert.equal(await restart.offline(cached), 'local-only');
  }
});

test('pause and ambiguous final writes re-lock before any queued offline reader', async () => {
  for (const fault of ['pause', 'lost-ack']) {
    const { gate, ports } = fixture();
    const save = ports.save;
    ports.save = async value => {
      await save(value);
      if (JSON.parse(value).phase === 'verified') {
        if (fault === 'pause') gate.pause();
        else throw new Error('lost ack');
      }
    };
    await assert.rejects(gate.online(admitted));
    await assert.rejects(createDeviceStore(ports).offline(admitted));
  }
});

function fixture() {
  const state = { secure: null as string | null, file: null as Binding | null, creates: 0, reads: 0 };
  const ports: DevicePorts = {
    async read() { return state.secure; },
    async save(value) { state.secure = value; },
    async randomHex() { return randomBytes(32).toString('hex'); },
    async exists() { return state.file !== null; },
    async check(binding, create) {
      if (create) {
        if (state.file) throw new Error('duplicate');
        state.creates++;
        state.file = { ...binding };
      } else state.reads++;
      if (state.file?.key !== binding.key || state.file.installation !== binding.installation ||
          state.file.owner !== binding.owner || state.file.version !== binding.version) throw new Error('unreadable');
    },
  };
  return { state, ports, gate: createDeviceStore(ports) };
}

test('first local setup needs two live checks, one create and a separate open', async () => {
  const { state, gate, ports } = fixture();
  let checks = 0;
  await assert.rejects(gate.offline(admitted));
  assert.equal(await gate.online(async () => { checks++; return owner; }), 'verified');
  assert.equal(checks, 2);
  assert.equal(state.creates, 1);
  assert.equal(state.reads, 1);
  const restart = createDeviceStore(ports);
  assert.equal(await restart.offline(admitted), 'local-only');
  await assert.rejects(restart.offline(async () => other));
  assert.equal(await restart.online(admitted), 'verified');
  assert.equal(state.creates, 1);
});

test('logout retains ciphertext and binding but fences offline access across process restart', async () => {
  const { gate, state, ports } = fixture();
  await gate.online(admitted);
  const file = state.file;
  await gate.lock();
  const restarted = createDeviceStore(ports);
  await assert.rejects(restarted.offline(admitted));
  assert.equal(await restarted.accepts(other), false);
  await assert.rejects(restarted.online(async () => other));
  assert.equal(state.file === file, true);
  assert.equal(await restarted.online(admitted), 'verified');
  assert.equal(state.creates, 1);
});

test('never repair a missing key, missing store, invalid record or mismatched marker by creating another file', async () => {
  for (const fault of ['lost-key', 'lost-file', 'corrupt', 'wrong-key', 'wrong-owner', 'wrong-installation']) {
    const { gate, state } = fixture();
    await gate.online(admitted);
    if (fault === 'lost-key') state.secure = null;
    if (fault === 'lost-file') state.file = null;
    if (fault === 'corrupt') state.secure = '{';
    if (fault === 'wrong-key') state.file!.key = '0'.repeat(64);
    if (fault === 'wrong-owner') state.file!.owner = other;
    if (fault === 'wrong-installation') state.file!.installation = '1'.repeat(64);
    await assert.rejects(gate.offline(admitted));
    await assert.rejects(gate.online(admitted));
    assert.equal(state.creates, 1);
  }
});

test('ambiguous secure write and interrupted encrypted initialization resume only for the original account', async () => {
  for (const phase of ['reserved', 'created']) {
    const { gate, state, ports } = fixture();
    const save = ports.save, check = ports.check;
    if (phase === 'reserved') ports.save = async v => { await save(v); throw new Error('interrupted'); };
    else ports.check = async (b, create) => { await check(b, create); throw new Error('interrupted'); };
    await assert.rejects(gate.online(admitted));
    ports.save = save;
    ports.check = check;
    const restarted = createDeviceStore(ports);
    await assert.rejects(restarted.offline(admitted));
    await assert.rejects(restarted.online(async () => other));
    assert.equal(await restarted.online(admitted), 'verified');
    assert.equal(state.creates, 1);
  }
});

test('denied, inconsistent and ambiguous live checks leave readiness closed', async () => {
  const { gate, state, ports } = fixture();
  await assert.rejects(gate.online(async () => { throw new Error('unadmitted'); }));
  assert.equal(state.secure, null);
  let checks = 0;
  await assert.rejects(gate.online(async () => ++checks === 1 ? owner : other));
  await assert.rejects(gate.offline(admitted));
  await gate.online(admitted);
  await assert.rejects(gate.online(async () => { throw new Error('revoked'); }));
  await assert.rejects(createDeviceStore(ports).offline(admitted));
});

test('overlapping callers never create a second binding or publish stale readiness after pause/logout', async () => {
  const { gate, state, ports } = fixture();
  const racing = await Promise.allSettled([gate.online(admitted), gate.online(async () => other)]);
  assert.deepEqual(racing.map(r => r.status), ['fulfilled', 'rejected']);
  assert.equal(state.creates, 1);
  for (const action of ['pause', 'lock'] as const) {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<string>();
    const work = gate.online(() => { started.resolve(); return release.promise; });
    await started.promise;
    const closing = gate[action]();
    release.resolve(owner);
    await assert.rejects(work);
    await closing;
    await assert.rejects(createDeviceStore(ports).offline(admitted));
  }
});

test('online device owner requires matching local broker session and current Edge policy with the same bearer', async () => {
  const origin = 'http://127.0.0.1:55821';
  const perform: typeof fetch = async (url, init) => {
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer synthetic');
    return Response.json(String(url).endsWith('/session') ? { userId: owner } : { allowed: true });
  };
  assert.equal(await eligibleDeviceOwner(origin, 'anon', 'synthetic', perform), owner);
  await assert.rejects(eligibleDeviceOwner('https://example.invalid', 'anon', 'synthetic', perform));
  for (const invalid of [{ allowed: false }, { allowed: 'true' }, { userId: owner }, null]) {
    await assert.rejects(eligibleDeviceOwner(origin, 'anon', 'synthetic', async url =>
      Response.json(String(url).endsWith('/session') ? { userId: owner } : invalid)));
  }
  await assert.rejects(eligibleDeviceOwner(origin, 'anon', 'synthetic', async () => new Response(null, { status: 401 })));
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { DevelopmentAuth } from '../src/features/onboarding/application/developmentAuth.ts';
import { localAuthConfig } from '../src/platform/auth/localAuthConfig.ts';
import { boundSessionStorage, localBindingKey } from '../src/platform/auth/boundSessionStorage.ts';
import { foregroundRefresh } from '../src/platform/auth/foregroundRefresh.ts';

const address = 'synthetic@example.invalid';
const key = `header.${Buffer.from(JSON.stringify({ role: 'anon' })).toString('base64url')}.signature`;
function fixture() {
  const calls: string[] = [];
  const transport = {
    async edge(path: string, _body: Record<string, string>): Promise<Record<string, unknown>> {
      calls.push(path);
      return path.endsWith('/verify') ? { grantId: 'synthetic-grant' } : { completed: true };
    },
    async signIn() { calls.push('signin'); },
    async signOut() { calls.push('signout'); },
  };
  return { auth: new DevelopmentAuth(transport), calls, transport };
}
test('release and unconfigured development cannot enable local Auth', () => {
  assert.equal(localAuthConfig(false, 'local-b2', 'http://127.0.0.1:55821', key), null);
  assert.equal(localAuthConfig(true), null);
  assert.ok(localAuthConfig(true, 'local-b2', 'http://127.0.0.1:55821', key));
  for (const url of ['https://project.supabase.co', 'http://0.0.0.0:55821', 'http://127.0.0.1:55821.evil']) {
    assert.throws(() => localAuthConfig(true, 'local-b2', url, key));
  }
  const service = `header.${Buffer.from('{"role":"service_role"}').toString('base64url')}.signature`;
  assert.throws(() => localAuthConfig(true, 'local-b2', 'http://127.0.0.1:55821', service));
});
test('signup requires verification and explicit password sign-in after enrollment', async () => {
  const { auth, calls } = fixture();
  await assert.rejects(auth.complete(address, 'synthetic', 'signup'));
  await auth.request(address, 'signup');
  await auth.verify(address, '123456', 'signup');
  await auth.complete(address, 'synthetic', 'signup');
  assert.deepEqual(calls, ['/signup/request', '/signup/verify', '/signup/enroll']);
  await assert.rejects(auth.complete(address, 'synthetic', 'signup'));
  await auth.signIn(address, 'synthetic');
  assert.equal(calls.at(-1), 'signin');
});
test('recovery requires its own grant and clears session without signing in', async () => {
  const { auth, calls } = fixture();
  await auth.verify(address, '123456', 'signup');
  await assert.rejects(auth.complete(address, 'synthetic', 'recovery'));
  await auth.verify(address, '123456', 'recovery');
  await auth.complete(address, 'synthetic', 'recovery');
  assert.deepEqual(calls.slice(-2), ['/recovery/reset', 'signout']);
  assert.ok(!calls.includes('signin'));
});
test('wrong identity, navigation, and pending verify completion cannot retain a grant', async () => {
  const { auth, transport } = fixture();
  await auth.verify(address, '123456', 'signup');
  await assert.rejects(auth.complete('other@example.invalid', 'synthetic', 'signup'));
  let resolve!: (value: Record<string, unknown>) => void;
  transport.edge = () => new Promise(done => { resolve = done; });
  const verification = auth.verify(address, '123456', 'signup');
  auth.clear();
  resolve({ grantId: 'synthetic' });
  await assert.rejects(verification);
  await assert.rejects(auth.complete(address, 'synthetic', 'signup'));
});

test('non-synthetic identities cause no provider request', async () => {
  const { auth, calls } = fixture();
  await assert.rejects(auth.request('person@example.com', 'signup'));
  await assert.rejects(auth.signIn('person@example.com', 'synthetic'));
  assert.deepEqual(calls, []);
});

test('restored session is supplied to SDK only for the retained synthetic binding', async () => {
  const data = new Map<string, string>();
  const storage = boundSessionStorage({
    async getItem(name) { return data.get(name) ?? null; },
    async setItem(name, value) { data.set(name, value); },
    async removeItem(name) { data.delete(name); },
  });
  data.set('session', JSON.stringify({ user: { id: 'same-user' } }));
  assert.equal(await storage.getItem('session'), null);
  data.set(localBindingKey, 'same-user');
  data.set('session', JSON.stringify({ user: { id: 'other-user' } }));
  assert.equal(await storage.getItem('session'), null);
  assert.equal(data.get(localBindingKey), 'same-user');
  const matching = JSON.stringify({ user: { id: 'same-user' } });
  data.set('session', matching);
  assert.equal(await storage.getItem('session'), matching);
  data.set('session', '{broken');
  assert.equal(await storage.getItem('session'), null);
});

test('late foreground work cannot restart refresh after background', async () => {
  let starts = 0;
  let stops = 0;
  let finish!: () => void;
  const refresh = foregroundRefresh(async () => {
    starts++; await new Promise<void>(resolve => { finish = resolve; });
  }, async () => { stops++; });
  const generation = refresh.enter();
  const starting = refresh.start(generation);
  await refresh.pause();
  finish();
  await starting;
  assert.equal(starts, 1);
  assert.equal(stops, 2, 'a start already in flight must be stopped after it resolves');
  await refresh.start(generation);
  assert.equal(starts, 1, 'delayed identity check must not start the SDK');
});

test('old start completion preserves the newer verified foreground refresh', async () => {
  const completions: (() => void)[] = [];
  let stops = 0;
  const refresh = foregroundRefresh(() => new Promise<void>(resolve => { completions.push(resolve); }),
    async () => { stops++; });
  const older = refresh.start(refresh.enter());
  await refresh.pause();
  const newer = refresh.start(refresh.enter());
  completions[1]();
  await newer;
  completions[0]();
  await older;
  assert.equal(stops, 1, 'older completion must not stop the current foreground refresh');
});


test('logout fences old refresh work and permits same-foreground re-login only', async () => {
  let starts = 0;
  let stops = 0;
  let finish!: () => void;
  const refresh = foregroundRefresh(async () => {
    starts++;
    if (starts === 1) await new Promise<void>(resolve => { finish = resolve; });
  }, async () => { stops++; });
  const oldGeneration = refresh.enter();
  const pending = refresh.start(oldGeneration);
  await refresh.invalidate();
  assert.notEqual(refresh.current(), oldGeneration);
  finish();
  await pending;
  assert.equal(stops, 2, 'logout and stale completion stop old SDK refresh');
  await refresh.start(oldGeneration);
  assert.equal(starts, 1);
  await refresh.start(refresh.current());
  assert.equal(starts, 2, 'same-foreground explicit re-login can restart refresh');
  await refresh.pause();
  await refresh.invalidate();
  await refresh.start(refresh.current());
  assert.equal(starts, 2, 'logout while backgrounded cannot enable refresh');
});


test('resend preserves purpose and invalidates an earlier verified grant without signing in', async () => {
  for (const purpose of ['signup', 'recovery'] as const) {
    const { auth, calls } = fixture();
    await auth.verify(address, '123456', purpose);
    await auth.request(address, purpose);
    assert.equal(calls.at(-1), `/${purpose}/request`);
    await assert.rejects(auth.complete(address, 'synthetic', purpose));
    assert.ok(!calls.includes('signin'));
    await auth.verify(address, '123456', purpose);
    await auth.complete(address, 'synthetic', purpose);
  }
});

test('resend fences an older in-flight verification response', async () => {
  const { auth, transport } = fixture();
  let finish!: (value: Record<string, unknown>) => void;
  transport.edge = path => path.endsWith('/verify')
    ? new Promise(resolve => { finish = resolve; })
    : Promise.resolve({ accepted: true });
  const oldVerification = auth.verify(address, '123456', 'signup');
  await auth.request(address, 'signup');
  finish({ grantId: 'stale-before-resend' });
  await assert.rejects(oldVerification);
  await assert.rejects(auth.complete(address, 'synthetic', 'signup'));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { readFileSync } from 'node:fs';
import { LocalChallengeStore, OfflineAuthGateway, Purpose } from './offline-auth.mjs';
import { FakeAuthAdmin, FakeMailTransport } from './fake-providers.mjs';
import { createLocalHandlers } from './handlers.mjs';
import { createPsqlTransport } from './postgres-store.mjs';

function setup() {
  let now = 1_000_000;
  let nextCode = 123456;
  const store = new LocalChallengeStore();
  const admin = new FakeAuthAdmin();
  const mail = new FakeMailTransport();
  const gateway = new OfflineAuthGateway({
    store, admin, mail, pepper: randomBytes(32).toString('hex'), clock: () => now,
    code: () => String(nextCode++).padStart(6, '0'), requestMinDurationMs: 0,
  });
  return { store, admin, mail, gateway, handlers: createLocalHandlers(gateway),
    advance: ms => { now += ms; } };
}

test('server signup/reset password boundaries preserve a grant on invalid input and exact accepted input', async () => {
  assert.match(readFileSync(new URL('./local-supabase/supabase/config.toml', import.meta.url), 'utf8'), /^minimum_password_length = 8$/m);
  const compose = readFileSync(new URL('./local-compose/compose.b2.yaml', import.meta.url), 'utf8');
  assert.match(compose, /GOTRUE_PASSWORD_MIN_LENGTH: "8"/);
  assert.match(compose, /GOTRUE_PASSWORD_REQUIRED_CHARACTERS: ""/);
  const cases = [
    ['😀'.repeat(7), false], ['😀'.repeat(8), true], ['a'.repeat(61) + '😀'.repeat(2), true],
    ['', false], ...[7, 8, 9, 63, 64, 65].map(n => ['x'.repeat(n), n >= 8 && n <= 64]),
    ['😀'.repeat(17) + 'abc', true], ['😀'.repeat(18), true],
    ['😀'.repeat(18) + 'a', false], ['é'.repeat(36), true], ['é'.repeat(37), false],
    ['e\u0301'.repeat(24), true], ['e\u0301'.repeat(25), false],
    [' '.repeat(8), true], [' é😀abcd ', true], ['\ud800'.repeat(8), false],
  ];
  for (const purpose of ['signup', 'recovery']) {
    for (const [password, expected] of cases) {
      const { handlers, mail, store, admin, advance } = setup();
      const email = 'boundary@example.invalid';
      await handlers.requestSignupOtp({ email });
      let verified = await handlers.verifySignupOtp({ email, code: mail.latest().code });
      if (purpose === 'recovery') {
        assert.equal((await handlers.enrollPassword({ email, grantId: verified.body.grantId,
          password: 'initial888' })).status, 200);
        advance(60_000);
        await handlers.requestRecoveryOtp({ email });
        verified = await handlers.verifyRecoveryOtp({ email, code: mail.latest().code });
      }
      const complete = purpose === 'signup' ? handlers.enrollPassword : handlers.resetPassword;
      const before = store.operationCount();
      const result = await complete({ email, grantId: verified.body.grantId, password });
      assert.equal(result.status, expected ? 200 : 400);
      if (!expected) {
        assert.equal(store.operationCount(), before);
        assert.equal((await complete({ email, grantId: verified.body.grantId,
          password: 'correct888' })).status, 200);
      } else assert.equal(admin.verifyFakePassword(email, password), true);
    }
  }
});

test('public OTP request floor covers eligible and ineligible local paths', async () => {
  const store = new LocalChallengeStore();
  const admin = new FakeAuthAdmin();
  const mail = new FakeMailTransport();
  const handlers = createLocalHandlers(new OfflineAuthGateway({
    store, admin, mail, pepper: randomBytes(32).toString('hex'), code: () => '123456',
  }));
  for (const request of [
    () => handlers.requestSignupOtp({ email: 'timing-local-new@example.invalid' }),
    () => handlers.requestRecoveryOtp({ email: 'timing-local-unknown@example.invalid' }),
  ]) {
    const started = performance.now();
    const response = await request();
    assert.equal(response.status, 200);
    assert.ok(performance.now() - started >= 700);
  }
});

test('signup vertical slice: one OTP, one grant, one password-complete identity', async () => {
  const { handlers, mail, store, admin } = setup();
  const issued = await handlers.requestSignupOtp({ email: 'A@example.com' });
  assert.equal(issued.status, 200);
  assert.deepEqual(issued.body, { success: true, message: 'If eligible, an email has been sent' });
  assert.equal(mail.latest().purpose, Purpose.signup);
  const input = { email: 'a@example.com', code: mail.latest().code };
  const verified = await handlers.verifySignupOtp(input);
  assert.equal(verified.status, 200);
  assert.equal((await handlers.verifySignupOtp(input)).status, 400);
  const enrolled = await handlers.enrollPassword({
    email: 'a@example.com', grantId: verified.body.grantId, password: 'local-only-password-123',
  });
  assert.equal(enrolled.status, 200);
  assert.equal(store.lifecycle('a@example.com').stage, 'password_complete');
  assert.equal(admin.getByEmail('a@example.com').id, enrolled.body.userId);
  assert.equal(admin.verifyFakePassword('a@example.com', 'local-only-password-123'), true);
  assert.equal((await handlers.enrollPassword({
    email: 'a@example.com', grantId: verified.body.grantId, password: 'local-only-password-456',
  })).status, 400);
  assert.equal(store.operationCount(), 2);
  assert.ok(!JSON.stringify(enrolled).includes('local-only-password'));
});

test('parallel verification grants exactly once', async () => {
  const { handlers, mail } = setup();
  const issued = await handlers.requestSignupOtp({ email: 'race@example.com' });
  const attempts = await Promise.all(Array.from({ length: 10 }, () =>
    handlers.verifySignupOtp({ email: 'race@example.com', code: mail.latest().code })));
  assert.equal(attempts.filter(result => result.status === 200).length, 1);
  assert.equal(attempts.filter(result => result.status === 400).length, 9);
});

test('fifth wrong OTP commits cooldown before a concurrent correct attempt', async () => {
  const { handlers, mail, advance } = setup();
  const issued = await handlers.requestSignupOtp({ email: 'lock@example.com' });
  const wrong = { email: 'lock@example.com', code: '000000' };
  for (let i = 0; i < 4; i++) assert.equal((await handlers.verifySignupOtp(wrong)).status, 400);
  const fifth = handlers.verifySignupOtp(wrong);
  const valid = handlers.verifySignupOtp({ ...wrong, code: mail.latest().code });
  const outcomes = await Promise.all([fifth, valid]);
  assert.deepEqual(outcomes.map(row => row.status), [400, 400]);
  const blocked = await handlers.requestSignupOtp({ email: 'lock@example.com' });
  assert.equal(blocked.status, 200);
  assert.equal(mail.messages.length, 1);
  advance(15 * 60_000);
  const fresh = await handlers.requestSignupOtp({ email: 'lock@example.com' });
  assert.equal(fresh.status, 200);
  assert.equal(mail.messages.length, 2);
});

test('resend does not reset the identity-level wrong-code budget', async () => {
  const { handlers, mail, advance } = setup();
  const first = await handlers.requestSignupOtp({ email: 'resend@example.com' });
  for (let i = 0; i < 4; i++) assert.equal((await handlers.verifySignupOtp({
    email: 'resend@example.com', code: '000000',
  })).status, 400);
  advance(60_000);
  const second = await handlers.requestSignupOtp({ email: 'resend@example.com' });
  assert.equal(mail.messages.length, 2);
  assert.equal((await handlers.verifySignupOtp({
    email: 'resend@example.com', code: '000000',
  })).status, 400);
  assert.equal((await handlers.verifySignupOtp({
    email: 'resend@example.com', code: mail.latest().code,
  })).status, 400);
});

test('expiry, resend cooldown, and hourly send budget are server-owned', async () => {
  const { handlers, mail, advance } = setup();
  const first = await handlers.requestSignupOtp({ email: 'time@example.com' });
  await handlers.requestSignupOtp({ email: 'time@example.com' });
  assert.equal(mail.messages.length, 1);
  advance(10 * 60_000);
  assert.equal((await handlers.verifySignupOtp({
    email: 'time@example.com', code: mail.latest().code,
  })).status, 400);
  for (let i = 1; i < 5; i++) {
    await handlers.requestSignupOtp({ email: 'time@example.com' });
    advance(60_000);
  }
  assert.equal(mail.messages.length, 5);
  await handlers.requestSignupOtp({ email: 'time@example.com' });
  assert.equal(mail.messages.length, 5);
});

test('provisioning grant expires at the approved five-minute boundary', async () => {
  const { handlers, mail, advance, admin } = setup();
  const issued = await handlers.requestSignupOtp({ email: 'grant@example.com' });
  const grant = await handlers.verifySignupOtp({ email: 'grant@example.com',
    code: mail.latest().code });
  advance(5 * 60_000);
  assert.equal((await handlers.enrollPassword({ email: 'grant@example.com',
    grantId: grant.body.grantId, password: 'local-password-123' })).status, 400);
  assert.equal(admin.getByEmail('grant@example.com'), undefined);
});

test('queued verification uses time after transaction admission', async () => {
  const { handlers, mail, store, advance } = setup();
  await handlers.requestSignupOtp({ email: 'queued@example.com' });
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const blocker = store.transaction(() => held);
  const pending = handlers.verifySignupOtp({ email: 'queued@example.com', code: mail.latest().code });
  advance(10 * 60_000);
  release();
  await blocker;
  assert.equal((await pending).status, 400);
});

test('signup and recovery purposes cannot cross', async () => {
  const { handlers, mail, advance } = setup();
  const signup = await handlers.requestSignupOtp({ email: 'purpose@example.com' });
  const signupCode = mail.latest().code;
  assert.equal((await handlers.verifyRecoveryOtp({
    email: 'purpose@example.com', code: signupCode,
  })).status, 400);
  const grant = await handlers.verifySignupOtp({
    email: 'purpose@example.com', code: signupCode,
  });
  assert.equal((await handlers.resetPassword({
    email: 'purpose@example.com', grantId: grant.body.grantId, password: 'recovery-password-123',
  })).status, 400);
  await handlers.enrollPassword({ email: 'purpose@example.com', grantId: grant.body.grantId,
    password: 'signup-password-123' });
  advance(60_000);
  const recovery = await handlers.requestRecoveryOtp({ email: 'purpose@example.com' });
  assert.equal((await handlers.verifySignupOtp({
    email: 'purpose@example.com', code: mail.latest().code,
  })).status, 400);
});

test('recovery preserves identity, rejects wrong email and invalidates fake sessions', async () => {
  const { handlers, mail, admin, store, advance } = setup();
  const signup = await handlers.requestSignupOtp({ email: 'owner@example.com' });
  const grant = await handlers.verifySignupOtp({ email: 'owner@example.com',
    code: mail.latest().code });
  const enrolled = await handlers.enrollPassword({ email: 'owner@example.com',
    grantId: grant.body.grantId, password: 'initial-password-123' });
  const sessionId = admin.addFakeSession(enrolled.body.userId);
  advance(60_000);
  const recovery = await handlers.requestRecoveryOtp({ email: 'owner@example.com' });
  assert.equal((await handlers.verifyRecoveryOtp({ email: 'wrong@example.com',
    code: mail.latest().code })).status, 400);
  const recoveryGrant = await handlers.verifyRecoveryOtp({ email: 'owner@example.com',
    code: mail.latest().code });
  assert.equal((await handlers.resetPassword({ email: 'wrong@example.com',
    grantId: recoveryGrant.body.grantId, password: 'recovery-password-123' })).status, 400);
  const reset = await handlers.resetPassword({ email: 'owner@example.com',
    grantId: recoveryGrant.body.grantId, password: 'recovery-password-123' });
  assert.equal(reset.status, 200);
  assert.equal(reset.body.userId, enrolled.body.userId);
  assert.equal(store.lifecycle('owner@example.com').userId, enrolled.body.userId);
  assert.equal(admin.hasFakeSession(enrolled.body.userId, sessionId), false);
  assert.equal(admin.verifyFakePassword('owner@example.com', 'initial-password-123'), false);
  assert.equal(admin.verifyFakePassword('owner@example.com', 'recovery-password-123'), true);
});

test('interrupted Admin mutation remains quarantined and cannot be blindly retried', async () => {
  const { handlers, mail, admin, store, advance } = setup();
  const issued = await handlers.requestSignupOtp({ email: 'uncertain@example.com' });
  const grant = await handlers.verifySignupOtp({ email: 'uncertain@example.com',
    code: mail.latest().code });
  admin.failAfterMutation = true;
  assert.equal((await handlers.enrollPassword({ email: 'uncertain@example.com',
    grantId: grant.body.grantId, password: 'uncertain-password-123' })).status, 400);
  assert.ok(admin.getByEmail('uncertain@example.com'));
  assert.equal(store.operationCount(), 1);
  advance(60_000);
  const second = await handlers.requestSignupOtp({ email: 'uncertain@example.com' });
  const secondGrant = await handlers.verifySignupOtp({ email: 'uncertain@example.com',
    code: mail.latest().code });
  assert.equal((await handlers.enrollPassword({ email: 'uncertain@example.com',
    grantId: secondGrant.body.grantId, password: 'another-password-123' })).status, 400);
  assert.equal(store.operationCount(), 1);
});

test('active operation blocks a second verified grant for the same identity', async () => {
  const { handlers, mail, admin, store, advance } = setup();
  const first = await handlers.requestSignupOtp({ email: 'active@example.com' });
  const firstGrant = await handlers.verifySignupOtp({ email: 'active@example.com',
    code: mail.latest().code });
  let release;
  const create = admin.createProvisional.bind(admin);
  const held = new Promise(resolve => { release = resolve; });
  admin.createProvisional = async args => { await held; return create(args); };
  const pending = handlers.enrollPassword({ email: 'active@example.com',
    grantId: firstGrant.body.grantId, password: 'local-password-123' });
  await Promise.resolve();
  advance(60_000);
  const second = await handlers.requestSignupOtp({ email: 'active@example.com' });
  const secondGrant = await handlers.verifySignupOtp({ email: 'active@example.com',
    code: mail.latest().code });
  assert.equal((await handlers.enrollPassword({ email: 'active@example.com',
    grantId: secondGrant.body.grantId, password: 'local-password-456' })).status, 400);
  assert.equal(store.operationCount(), 1);
  release();
  assert.equal((await pending).status, 200);
});

test('ambiguous enrollment is quarantined after provisional creation', async () => {
  const { handlers, mail, admin, store, advance } = setup();
  const first = await handlers.requestSignupOtp({ email: 'enrollment@example.com' });
  const grant = await handlers.verifySignupOtp({ email: 'enrollment@example.com',
    code: mail.latest().code });
  const enroll = admin.enrollPassword.bind(admin);
  admin.enrollPassword = async args => { await enroll(args); throw new Error('timeout_after_mutation'); };
  assert.equal((await handlers.enrollPassword({ email: 'enrollment@example.com',
    grantId: grant.body.grantId, password: 'local-password-123' })).status, 400);
  assert.equal(admin.verifyFakePassword('enrollment@example.com', 'local-password-123'), true);
  assert.equal(store.operationCount(), 2);
  advance(60_000);
  const second = await handlers.requestSignupOtp({ email: 'enrollment@example.com' });
  const secondGrant = await handlers.verifySignupOtp({ email: 'enrollment@example.com',
    code: mail.latest().code });
  assert.equal((await handlers.enrollPassword({ email: 'enrollment@example.com',
    grantId: secondGrant.body.grantId, password: 'local-password-456' })).status, 400);
});

test('safe provisional identity resumes with a fresh signup challenge', async () => {
  const { handlers, mail, admin, store, advance } = setup();
  await handlers.requestSignupOtp({ email: 'resume@example.com' });
  const firstGrant = await handlers.verifySignupOtp({ email: 'resume@example.com',
    code: mail.latest().code });
  const create = admin.createProvisional.bind(admin);
  admin.createProvisional = async args => { const id = await create(args); advance(5 * 60_000); return id; };
  assert.equal((await handlers.enrollPassword({ email: 'resume@example.com',
    grantId: firstGrant.body.grantId, password: 'local-password-123' })).status, 400);
  const provisionalId = admin.getByEmail('resume@example.com').id;
  assert.equal(store.lifecycle('resume@example.com').stage, 'provisional_created');
  await handlers.requestSignupOtp({ email: 'resume@example.com' });
  const freshGrant = await handlers.verifySignupOtp({ email: 'resume@example.com',
    code: mail.latest().code });
  const result = await handlers.enrollPassword({ email: 'resume@example.com',
    grantId: freshGrant.body.grantId, password: 'local-password-456' });
  assert.equal(result.status, 200);
  assert.equal(result.body.userId, provisionalId);
  assert.equal(store.operationCount(), 2);
});

test('OTP request responses do not disclose identity eligibility or rate limit', async () => {
  const { handlers, mail } = setup();
  const missing = await handlers.requestRecoveryOtp({ email: 'missing@example.com' });
  const first = await handlers.requestSignupOtp({ email: 'generic@example.com' });
  const limited = await handlers.requestSignupOtp({ email: 'generic@example.com' });
  assert.deepEqual(missing, first);
  assert.deepEqual(limited, first);
  assert.equal(mail.messages.length, 1);
});

test('wrong provisional UUID cannot enroll another identity', async () => {
  const { handlers, mail, admin, store } = setup();
  const otherId = await admin.createProvisional({ email: 'other@example.com', operationId: 'other-operation' });
  admin.createProvisional = async () => otherId;
  await handlers.requestSignupOtp({ email: 'target@example.com' });
  const grant = await handlers.verifySignupOtp({ email: 'target@example.com', code: mail.latest().code });
  assert.equal((await handlers.enrollPassword({ email: 'target@example.com',
    grantId: grant.body.grantId, password: 'local-password-123' })).status, 400);
  assert.equal(store.lifecycle('target@example.com'), undefined);
  assert.equal(admin.verifyFakePassword('other@example.com', 'local-password-123'), false);
  assert.equal(store.operationCount(), 1);
});

test('public contracts reject purpose overrides and direct password mutation', async () => {
  const { handlers } = setup();
  assert.equal('updateUser' in handlers, false);
  assert.equal((await handlers.requestSignupOtp({
    email: 'a@example.com', purpose: Purpose.recovery,
  })).status, 400);
  assert.equal((await handlers.enrollPassword({
    email: 'a@example.com', grantId: 'forged', password: 'valid-password-123',
    userId: 'forged',
  })).status, 400);
});

test('PostgreSQL transport requires fail-fast and stdin-only psql flags', () => {
  const base = ['exec', '-i', 'approved-local-only', 'psql',
    '-X', '-q', '-t', '-A', '-w', '-U', 'postgres', '-d', 'postgres'];
  assert.throws(() => createPsqlTransport({ command: 'docker', args: base }),
    /missing_psql_error_stop/);
  assert.throws(() => createPsqlTransport({ command: 'docker',
    args: [...base, '-v', 'ON_ERROR_STOP=1', '-c', 'SELECT 1'] }), /psql_stdin_required/);
  assert.ok(createPsqlTransport({ command: 'docker',
    args: [...base, '-v', 'ON_ERROR_STOP=1'] }));
});

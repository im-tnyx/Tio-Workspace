// Opt in only on an exclusive, fresh six-service B2 stack. Never print mail or Auth bodies.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createPsqlTransport } from './postgres-store.mjs';

const origin = 'http://127.0.0.1:55821';
const mailpit = 'http://127.0.0.1:55824/api/v1/';
const env = process.env;
const enabled = env.B2_LOCAL_NATIVE_OTP_PROOF === '1' && env.B2_LOCAL_NATIVE_BROKER_MODE === '1' &&
  env.B2_LOCAL_STORAGE_MODE !== '1' && env.B2_LOCAL_API_URL === origin && env.B2_LOCAL_ANON_KEY &&
  env.B2_PSQL_COMMAND && env.B2_PSQL_ARGS_JSON && env.B2_EXPECTED_SYSTEM_IDENTIFIER;
const local = { skip: enabled ? false : 'LOCAL_NATIVE_OTP_NOT_EXECUTED', timeout: 45000 };
const address = () => 'otp-' + randomUUID() + '@example.invalid';

async function database() {
  const db = createPsqlTransport({ command: env.B2_PSQL_COMMAND, args: JSON.parse(env.B2_PSQL_ARGS_JSON) });
  const identity = await db.one('SELECT system_identifier::text AS id FROM pg_control_system()', 'postgres');
  assert.ok(identity?.id === env.B2_EXPECTED_SYSTEM_IDENTIFIER, 'disposable database identity');
  return db;
}

// SQL values below are only generated test addresses, fixed purposes and fixture constants.
// The owner seeds boundary times in private_auth. Broker operations default to service_role.
const reserve = (db, email, purpose) => db.one(`SELECT
  private_auth.reserve_local_native_otp('${email}', '${purpose}') IS NOT NULL AS allowed`);
const start = (db, email, purpose) => db.one(`SELECT
  private_auth.start_local_native_verification('${email}', '${purpose}') IS NOT NULL AS allowed`);
const move = (db, id, from, to) => db.one(`SELECT
  private_auth.move_local_native_workflow('${id}', '${from}', '${to}') AS moved`);
const pending = async (db, email) => {
  const id = randomUUID();
  await db.exec(`INSERT INTO private_auth.local_native_workflows
    (id, email, state, purpose, sends, expires_at)
    VALUES ('${id}', '${email}', 'waiting', 'signup',
      ARRAY[clock_timestamp() - interval '2 minutes'], clock_timestamp() + interval '8 minutes')`);
  return id;
};

async function post(path, body, bearer = env.B2_LOCAL_ANON_KEY) {
  return fetch(origin + path, {
    method: 'POST', headers: { apikey: env.B2_LOCAL_ANON_KEY, Authorization: 'Bearer ' + bearer,
      'Content-Type': 'application/json' }, body: JSON.stringify(body),
    redirect: 'error', signal: AbortSignal.timeout(15000),
  });
}

async function request(email, purpose) {
  const res = await post('/functions/v1/b2-auth/' + purpose + '/request', { email });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.success === true && body.message === 'If eligible, an email has been sent' &&
    Object.keys(body).length === 2, 'generic acknowledgement');
}

test('the shared rolling hour admits one last slot and accounts for a delayed send once', local, async () => {
  const db = await database();
  const email = address();
  const rights = await db.one(`SELECT count(*)::int AS functions,
    bool_and(has_function_privilege('service_role', p.oid, 'EXECUTE')
      AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
      AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')) AS private
    FROM pg_proc p WHERE pronamespace = 'private_auth'::regnamespace
    AND proname IN ('reserve_local_native_otp', 'start_local_native_verification',
      'move_local_native_workflow', 'save_local_native_workflow', 'claim_local_native_workflow')`, 'postgres');
  assert.deepEqual(rights, { functions: 5, private: true });
  await db.exec(`INSERT INTO private_auth.local_native_workflows (email, sends)
    VALUES ('${email}', ARRAY[clock_timestamp() - interval '59 minutes',
      clock_timestamp() - interval '30 minutes', clock_timestamp() - interval '20 minutes',
      clock_timestamp() - interval '10 minutes', clock_timestamp() - interval '2 minutes'])`);
  assert.deepEqual(await reserve(db, email, 'signup'), { allowed: false });
  await db.exec(`UPDATE private_auth.local_native_workflows SET sends[1] = clock_timestamp() - interval '1 hour'
    WHERE email = '${email}'`);
  const both = await Promise.all(['signup', 'recovery'].map(purpose => reserve(db, email, purpose)));
  assert.equal(both.filter(r => r.allowed).length, 1);
  const row = await db.one(`SELECT id, cardinality(sends) AS slots,
    expires_at - sends[5] = interval '10 minutes' AS lifetime
    FROM private_auth.local_native_workflows WHERE email = '${email}'`, 'postgres');
  assert.ok(row.slots === 5 && row.lifetime && /^[0-9a-f-]{36}$/.test(row.id));
  await db.exec(`UPDATE private_auth.local_native_workflows SET sends[5] = clock_timestamp() - interval '65 seconds',
    expires_at = expires_at - interval '65 seconds' WHERE email = '${email}'`);
  assert.deepEqual(await move(db, row.id, 'sending', 'waiting'), { moved: true });
  assert.deepEqual(await move(db, row.id, 'sending', 'waiting'), { moved: false });
  assert.deepEqual(await db.one(`SELECT cardinality(sends) AS slots,
    sends[5] > clock_timestamp() - interval '60 seconds' AS anchored,
    expires_at - sends[5] < interval '9 minutes' AS bounded
    FROM private_auth.local_native_workflows WHERE email = '${email}'`, 'postgres'),
  { slots: 5, anchored: true, bounded: true });
  assert.deepEqual(await reserve(db, email, 'recovery'), { allowed: false });
});

test('the 60-second interval applies across purposes below the hourly quota', local, async () => {
  const db = await database();
  for (const purpose of ['signup', 'recovery']) {
    const email = address();
    const id = await pending(db, email);
    await db.exec(`UPDATE private_auth.local_native_workflows SET sends[1] = clock_timestamp() - interval '59 seconds',
      purpose = '${purpose === 'signup' ? 'recovery' : 'signup'}' WHERE id = '${id}';
      SET LOCAL ROLE service_role;
      DO $$ BEGIN
        IF private_auth.reserve_local_native_otp('${email}', '${purpose}') IS NOT NULL THEN
          RAISE EXCEPTION 'early reservation';
        END IF;
      END $$`);
    await db.exec(`UPDATE private_auth.local_native_workflows SET sends[1] = clock_timestamp() - interval '60 seconds'
      WHERE id = '${id}'`);
    assert.deepEqual(await reserve(db, email, purpose), { allowed: true });
  }
});

test('one fifth attempt closes its challenge, blocks both purposes and recovers at cooldown expiry', local, async () => {
  const db = await database();
  const email = address();
  const id = await pending(db, email);
  await db.exec(`UPDATE private_auth.local_native_workflows SET attempts = 4 WHERE id = '${id}'`);
  assert.deepEqual(await start(db, email, 'recovery'), { allowed: false });
  const contenders = await Promise.all([start(db, email, 'signup'), start(db, email, 'signup')]);
  assert.equal(contenders.filter(r => r.allowed).length, 1);
  assert.deepEqual(await move(db, id, 'verifying', 'wrong_code'), { moved: true });
  assert.deepEqual(await move(db, id, 'verifying', 'wrong_code'), { moved: false });
  const fresh = await database();
  await request(email.toUpperCase(), 'signup');
  await request(email, 'recovery');
  assert.deepEqual(await start(fresh, email, 'signup'), { allowed: false });
  assert.deepEqual(await fresh.one(`SELECT attempts, state, cardinality(sends) AS sends,
    cooldown_until - clock_timestamp() BETWEEN interval '14 minutes' AND interval '15 minutes' AS cooldown
    FROM private_auth.local_native_workflows WHERE id = '${id}'`, 'postgres'),
  { attempts: 5, state: 'closed', sends: 1, cooldown: true });
  assert.deepEqual(await reserve(fresh, address(), 'signup'), { allowed: true });
  await fresh.exec(`UPDATE private_auth.local_native_workflows SET cooldown_until = clock_timestamp()
    WHERE id = '${id}'`);
  assert.deepEqual(await reserve(fresh, email, 'recovery'), { allowed: true });
  assert.deepEqual(await fresh.one(`SELECT attempts, cooldown_until IS NULL AS clear, id <> '${id}' AS renewed
    FROM private_auth.local_native_workflows WHERE email = '${email}'`, 'postgres'),
  { attempts: 0, clear: true, renewed: true });
});

// The holder signals readiness with a separate transaction-scoped advisory lock.
// The statement start and denial must fall on opposite sides of server expiry.
async function acrossExpiry(db, id, lock, operation) {
  await db.exec(`UPDATE private_auth.local_native_workflows SET expires_at = clock_timestamp() + interval '3 seconds'
    WHERE id = '${id}'`);
  const holder = db.exec(`${lock};
    SELECT pg_advisory_xact_lock(hashtextextended('${id}', 0)); SELECT pg_sleep(4)`);
  try {
    let locked = false;
    for (let i = 0; i < 10 && !locked; i++)
      locked = (await db.one(`SELECT NOT pg_try_advisory_xact_lock(hashtextextended('${id}', 0)) AS held`,
        'postgres')).held;
    assert.ok(locked);
    const result = await db.one(`SELECT statement_timestamp() < expires_at AS began_before, ${operation} IS NULL AS denied
      FROM private_auth.local_native_workflows WHERE id = '${id}'`, 'postgres');
    assert.deepEqual(result, { began_before: true, denied: true });
  } finally { await holder; }
}

test('expiry during a row lock or provider round trip cannot issue a workflow grant', local, async () => {
  const db = await database();
  const email = address();
  const id = await pending(db, email);
  await acrossExpiry(db, id, `SELECT 1 FROM private_auth.local_native_workflows WHERE id = '${id}' FOR UPDATE`,
    `private_auth.start_local_native_verification('${email}', 'signup')`);
  assert.deepEqual(await db.one(`SELECT attempts, expires_at <= clock_timestamp() AS expired
    FROM private_auth.local_native_workflows WHERE id = '${id}'`, 'postgres'), { attempts: 0, expired: true });
  await db.exec(`UPDATE private_auth.local_native_workflows SET state = 'verifying', attempts = 1
    WHERE id = '${id}'`);
  assert.deepEqual(await db.one(`SELECT private_auth.save_local_native_workflow('${id}', gen_random_uuid(),
    gen_random_uuid(), repeat('a', 64), '{"fixture":true}',
    extract(epoch from now() + interval '4 minutes')::bigint) AS saved`), { saved: false });
  assert.deepEqual(await move(db, id, 'verifying', 'quarantined'), { moved: true });
  assert.deepEqual(await reserve(db, email, 'recovery'), { allowed: false });
});

test('a recovery claim that expires behind the account lock clears its grant without committing', local, async () => {
  const db = await database();
  const email = address();
  const id = await pending(db, email);
  const user = randomUUID();
  await db.exec(`UPDATE private_auth.local_native_workflows SET purpose = 'recovery', state = 'verified',
    user_id = '${user}', session_id = gen_random_uuid(), handle_digest = repeat('c', 64), sealed = '{"fixture":true}'
    WHERE id = '${id}'`);
  await acrossExpiry(db, id, `SELECT pg_advisory_xact_lock(hashtextextended('b2-native-recovery:${user}', 0))`,
    `private_auth.claim_local_native_workflow('${email}', 'recovery', repeat('c', 64))`);
  assert.deepEqual(await db.one(`SELECT state, handle_digest IS NULL AND sealed IS NULL AS erased
    FROM private_auth.local_native_workflows WHERE id = '${id}'`, 'postgres'), { state: 'closed', erased: true });
});

test('an unexpired synthetic grant is single-use and carries no Tio admission', local, async () => {
  const db = await database();
  const email = address();
  const id = await pending(db, email);
  const user = randomUUID();
  const session = randomUUID();
  assert.deepEqual(await start(db, email, 'signup'), { allowed: true });
  assert.deepEqual(await db.one(`SELECT private_auth.save_local_native_workflow('${id}', '${user}',
    '${session}', repeat('b', 64), '{"fixture":true}',
    extract(epoch from now() + interval '4 minutes')::bigint) AS saved`), { saved: true });
  const claim = () => db.one(`SELECT private_auth.claim_local_native_workflow(
    '${email}', 'signup', repeat('b', 64)) IS NOT NULL AS claimed`);
  assert.deepEqual(await claim(), { claimed: true });
  assert.deepEqual(await claim(), { claimed: false });
  assert.deepEqual(await move(db, id, 'committing', 'closed'), { moved: true });
  assert.deepEqual(await db.one(`SELECT private_auth.has_local_native_session(
    '${user}', '${session}') AS admitted`), { admitted: false });
});

async function mail(path) {
  const response = await fetch(mailpit + path, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  return response.json();
}

async function issue(db, email, purpose) {
  const before = performance.now();
  await request(email, purpose);
  const subject = purpose === 'signup' ? 'Confirm your email address' : 'Reset your password';
  for (let i = 0; i < 40; i++) {
    const messages = (await mail('messages')).messages.filter(m =>
      m.Subject === subject && m.To?.some(recipient => recipient.Address === email));
    if (messages.length) {
      assert.equal(messages.length, 1);
      const body = await mail('message/' + encodeURIComponent(messages[0].ID));
      const code = /Tio local verification code: ([0-9]{6})\b/.exec(body.Text || body.HTML)?.[1];
      assert.ok(code, 'expected one synthetic six-digit email');
      const row = await db.one(`SELECT state, purpose, cardinality(sends) AS reserved
        FROM private_auth.local_native_workflows WHERE email = '${email}'`, 'postgres');
      assert.deepEqual(row, { state: 'waiting', purpose, reserved: purpose === 'signup' ? 1 : 2 });
      return { email, purpose, code, before, after: performance.now() };
    }
    await delay(250);
  }
  throw new Error('local_mail_timeout');
}

// Each synthetic message is used exactly once at the public verification interface.
// No direct send, guessed code, automatic retry or change to the gateway policy.
async function verifyNative(db, challenge, expired) {
  const { email, code, purpose, before, after } = challenge;
  // Read only an aggregate over this synthetic identity, never any provider token value.
  const outstanding = () => db.one(`SELECT count(*)::int AS pending FROM auth.one_time_tokens t
    JOIN auth.users u ON t.user_id = u.id WHERE u.email = '${email}'`, 'postgres');
  if (!expired) assert.deepEqual(await outstanding(), { pending: 1 });
  const age = performance.now();
  if (expired) assert.ok(age - after >= 600_000);
  else assert.ok(age - before < 600_000);
  const response = await post('/auth/v1/verify', { email, type: purpose, token: code });
  const body = await response.json();
  if (expired) {
    assert.equal(response.status, 403);
    assert.ok(body.error_code === 'otp_expired' && !body.access_token && !body.refresh_token);
    assert.deepEqual(await start(db, email, purpose), { allowed: false });
  } else {
    assert.equal(response.status, 200);
    assert.ok(body.user?.email === email && typeof body.access_token === 'string');
    assert.deepEqual(await outstanding(), { pending: 0 });
    assert.equal((await post('/auth/v1/logout?scope=local', {}, body.access_token)).status, 204);
  }
  return Math.floor((age - (expired ? after : before)) / 1000);
}

test('local Mailpit and Auth independently enforce the configured signup and recovery lifetimes', {
  ...local, timeout: 780_000,
}, async t => {
  const db = await database();
  const first = address();
  const second = address();
  const signup = await issue(db, first, 'signup');
  await request(' ' + first.toUpperCase() + ' ', 'recovery');
  assert.deepEqual(await db.one(`SELECT purpose, cardinality(sends) AS reserved
    FROM private_auth.local_native_workflows WHERE email = '${first}'`, 'postgres'),
  { purpose: 'signup', reserved: 1 });
  await verifyNative(db, signup, false);
  await verifyNative(db, await issue(db, second, 'signup'), false);
  const nearSignup = await issue(db, address(), 'signup');
  const pastSignup = await issue(db, address(), 'signup');
  // Keep real provider time. Do not change Auth tables, timers, or the host clock.
  await delay(61_000);
  const nearRecovery = await issue(db, first, 'recovery');
  const pastRecovery = await issue(db, second, 'recovery');
  const ages = [];
  for (const [challenge, past] of [[nearSignup, pastSignup], [nearRecovery, pastRecovery]]) {
    await delay(Math.max(0, challenge.before + 590_000 - performance.now()));
    ages.push(await verifyNative(db, challenge, false));
    await delay(Math.max(0, past.after + 602_000 - performance.now()));
    ages.push(await verifyNative(db, past, true));
  }
  const messages = (await mail('messages')).messages;
  assert.equal(messages.length, 6);
  assert.deepEqual(await db.one(`SELECT
    (SELECT count(*)::int FROM private_auth.local_native_admissions) AS admissions,
    (SELECT count(*)::int FROM auth.sessions) AS sessions,
    (SELECT count(*)::int FROM private_auth.local_native_workflows WHERE sealed IS NOT NULL
      OR handle_digest IS NOT NULL) AS grants`, 'postgres'), { admissions: 0, sessions: 0, grants: 0 });
  t.diagnostic('OTP_SECONDS_SIGNUP_THEN_RECOVERY=' + ages.join(','));
});

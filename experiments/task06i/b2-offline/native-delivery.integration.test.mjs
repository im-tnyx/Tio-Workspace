// Opt in on the exclusive six-service fixture after the documented Functions restart.
// Only counters, status codes and static stage labels may leave this process.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createPsqlTransport } from './postgres-store.mjs';

const origin = 'http://127.0.0.1:55821';
const env = process.env;
const enabled = env.B2_LOCAL_DELIVERY_PROOF === '1' && env.B2_LOCAL_NATIVE_BROKER_MODE === '1' &&
  env.B2_LOCAL_STORAGE_MODE !== '1' && env.B2_LOCAL_API_URL === origin && env.B2_LOCAL_ANON_KEY &&
  env.B2_PSQL_COMMAND && env.B2_PSQL_ARGS_JSON && env.B2_EXPECTED_SYSTEM_IDENTIFIER &&
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(env.B2_DELIVERY_PROOF_ID) &&
  !env.B2_LOCAL_SEND_EMAIL_SECRET && !env.B2_DELIVERY_BROKER_KEY && !env.B2_LOCAL_DELIVERY_LEDGER_KEY &&
  !env.B2_LOCAL_SERVICE_KEY && !env.SERVICE_ROLE_KEY && !env.JWT_SECRET;
const local = { skip: enabled ? false : 'LOCAL_DELIVERY_NOT_EXECUTED', timeout: 45000 };
const tag = () => randomBytes(32).toString('hex');
const address = () => 'delivery-' + randomUUID() + '@example.invalid';
const table = 'private_auth.local_native_deliveries';

async function database() {
  const db = createPsqlTransport({ command: env.B2_PSQL_COMMAND, args: JSON.parse(env.B2_PSQL_ARGS_JSON) });
  const identity = await db.one('SELECT system_identifier::text AS id FROM pg_control_system()', 'postgres');
  assert.ok(identity?.id === env.B2_EXPECTED_SYSTEM_IDENTIFIER, 'disposable database identity');
  return db;
}

async function post(path, body, bearer = env.B2_LOCAL_ANON_KEY) {
  return fetch(origin + path, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { apikey: env.B2_LOCAL_ANON_KEY, Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
    body: JSON.stringify(body) });
}

async function request(email, purpose) {
  const res = await post('/functions/v1/b2-auth/' + purpose + '/request', { email });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.success === true && body.message === 'If eligible, an email has been sent' &&
    Object.keys(body).length === 2, 'generic acknowledgement');
}

async function mail(path = 'messages') {
  const res = await fetch('http://127.0.0.1:55824/api/v1/' + path, {
    redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  assert.equal(res.status, 200);
  return res.json();
}

async function messages(email, subject) {
  return (await mail()).messages.filter(m => m.Subject === subject &&
    m.To?.length === 1 && m.To[0].Address === email);
}

// Each synthetic signup used for recovery setup is confirmed just once, then signed out.
// No guessing, expired-code campaign, replay or application admission.
async function confirm(email) {
  const inbox = await messages(email, 'Confirm your email address');
  assert.equal(inbox.length, 1);
  const message = await mail('message/' + encodeURIComponent(inbox[0].ID));
  const token = /^Tio local verification code: ([0-9]{6})$/.exec(message.Text.trim())?.[1];
  assert.ok(token, 'synthetic signup format');
  const res = await post('/auth/v1/verify', { email, type: 'signup', token });
  assert.equal(res.status, 200);
  const result = await res.json();
  assert.ok(result.user?.email === email && typeof result.access_token === 'string');
  assert.equal((await post('/auth/v1/logout?scope=local', {}, result.access_token)).status, 204);
}

async function newestRecipient(db) {
  const row = await db.one(`SELECT recipient FROM ${table} WHERE state='sent'
    ORDER BY charged_at DESC LIMIT 1`, 'postgres');
  assert.ok(/^[0-9a-f]{64}$/.test(row?.recipient));
  return row.recipient;
}

// All interpolations are test-generated UUIDs, validated tags and fixed fixture constants.
async function counts(db, recipient) {
  return db.one(`SELECT count(charged_at)::int AS charged,
    count(*) FILTER (WHERE state='pending')::int AS pending,
    count(*) FILTER (WHERE state='denied')::int AS denied
    FROM ${table} WHERE recipient='${recipient}'`, 'postgres');
}

const workflow = (db, email) => db.one(`SELECT state, cardinality(sends) AS slots
  FROM private_auth.local_native_workflows WHERE email='${email}'`, 'postgres');

// Aggregate observations cannot establish which challenge is valid or usable.
async function outstanding(db, email) {
  const row = await db.one(`SELECT count(*)::int AS n FROM auth.one_time_tokens t
    JOIN auth.users u ON u.id=t.user_id WHERE u.email='${email}'`, 'postgres');
  return row.n;
}

test('the delivery role owns no data and only its fixed RPC accepts a reservation', local, async () => {
  const db = await database();
  const rights = await db.one(`SELECT count(*)::int AS tables, bool_and(relrowsecurity
    AND NOT has_table_privilege('anon',oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
    AND NOT has_table_privilege('authenticated',oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
    AND NOT has_table_privilege('service_role',oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
    AND NOT has_table_privilege('b2_delivery_broker',oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
    ) AS private FROM pg_class WHERE relnamespace='private_auth'::regnamespace
    AND relname IN ('local_delivery_config','local_native_deliveries')`, 'postgres');
  assert.deepEqual(rights, { tables: 2, private: true });
  assert.deepEqual(await db.one(`SELECT count(*)::int AS grants, bool_and(
    proname='local_native_delivery' AND prosecdef AND NOT has_function_privilege('anon',oid,'EXECUTE')
    AND NOT has_function_privilege('authenticated',oid,'EXECUTE')
    AND NOT has_function_privilege('service_role',oid,'EXECUTE')) AS scoped FROM pg_proc
    WHERE pronamespace='private_auth'::regnamespace
    AND has_function_privilege('b2_delivery_broker',oid,'EXECUTE')`, 'postgres'), { grants: 1, scoped: true });
  assert.equal((await post('/functions/v1/b2-auth/native/send-email', {})).status, 401);
  assert.equal(await db.exec(`SELECT count(*) FROM ${table}`), '5');
});

test('pinned Auth delivers once per event and enforces one recipient window after worker restart', {
  ...local, timeout: 180000,
}, async t => {
  const db = await database();
  const restart = 'restart-' + env.B2_DELIVERY_PROOF_ID + '@example.invalid';
  const prior = await newestRecipient(db);
  assert.deepEqual(await counts(db, prior), { charged: 5, pending: 0, denied: 0 });
  assert.deepEqual(await workflow(db, restart), { state: 'waiting', slots: 1 });
  assert.equal((await mail()).messages.length, 1);
  await confirm(restart);
  const signup = async () => {
    const email = address();
    await request(' ' + email.toUpperCase() + ' ', 'signup');
    const recipient = await newestRecipient(db);
    assert.deepEqual(await counts(db, recipient), { charged: 1, pending: 0, denied: 0 });
    assert.deepEqual(await workflow(db, email), { state: 'waiting', slots: 1 });
    assert.equal((await messages(email, 'Confirm your email address')).length, 1);
    return { recipient, email };
  };
  const normal = await signup();
  const recent = await signup();
  const resend = await signup();
  const allowed = await signup();
  assert.equal(new Set([prior, normal.recipient, recent.recipient, resend.recipient, allowed.recipient]).size, 5);
  await confirm(normal.email);
  await confirm(recent.email);
  t.diagnostic('DELIVERY_SIGNUPS=5');
  await delay(61000);

  // One pre-restart dispatch + four synthetic older private charges. Only
  // the hook sees a full hour here. The broker has room for this preflight.
  const beforeRecovery = await outstanding(db, restart);
  await request(restart.toUpperCase(), 'recovery');
  t.diagnostic('DELIVERY_RECOVERY_ROWS=' + beforeRecovery + ',' + await outstanding(db, restart));
  assert.deepEqual(await counts(db, prior), { charged: 5, pending: 0, denied: 1 });
  const limited = await workflow(db, restart);
  assert.ok(limited.slots === 2 && ['closed', 'quarantined'].includes(limited.state));
  assert.equal((await messages(restart, 'Reset your password')).length, 0);
  t.diagnostic('DELIVERY_HOURLY_DENIED=1');

  await request(normal.email, 'recovery');
  assert.deepEqual(await counts(db, normal.recipient), { charged: 2, pending: 0, denied: 0 });
  assert.deepEqual(await workflow(db, normal.email), { state: 'waiting', slots: 2 });
  const recovery = await messages(normal.email, 'Reset your password');
  assert.equal(recovery.length, 1);
  const delivered = await mail('message/' + encodeURIComponent(recovery[0].ID));
  assert.ok(/^Tio local verification code: [0-9]{6}$/.test(delivered.Text.trim()));
  t.diagnostic('DELIVERY_RECOVERY=1');

  // Simulate a recent delivery only in the private ledger. The real Auth
  // frequency, broker clock, gateway rules and provider tables are unchanged.
  await db.exec(`UPDATE ${table} SET charged_at=clock_timestamp()
    WHERE recipient IN ('${recent.recipient}','${resend.recipient}')`);
  await request(recent.email, 'recovery');
  assert.deepEqual(await counts(db, recent.recipient), { charged: 1, pending: 0, denied: 1 });
  assert.equal((await messages(recent.email, 'Reset your password')).length, 0);
  t.diagnostic('DELIVERY_SHARED_INTERVAL_DENIED=1');

  // Use the supported public confirmation resend route. Direct OTP and
  // recovery initiation remain blocked by the unmodified gateway.
  const direct = email => post('/auth/v1/resend', { type: 'signup', email });
  const beforeResend = await outstanding(db, resend.email);
  const early = await direct(resend.email);
  t.diagnostic('DELIVERY_RESEND_ROWS=' + beforeResend + ',' + await outstanding(db, resend.email));
  t.diagnostic('DELIVERY_RESEND_DENIAL_STATUS=' + early.status);
  assert.deepEqual(await counts(db, resend.recipient), { charged: 1, pending: 0, denied: 1 });
  assert.equal((await messages(resend.email, 'Confirm your email address')).length, 1);
  const accepted = await direct(allowed.email);
  assert.equal(accepted.status, 200);
  assert.deepEqual(await counts(db, allowed.recipient), { charged: 2, pending: 0, denied: 0 });
  assert.deepEqual(await workflow(db, allowed.email), { state: 'waiting', slots: 1 });
  assert.equal((await messages(allowed.email, 'Confirm your email address')).length, 2);
  assert.equal((await mail()).messages.length, 7);
  assert.deepEqual(await db.one(`SELECT
    (SELECT count(*)::int FROM private_auth.local_native_admissions) AS admissions,
    (SELECT count(*)::int FROM auth.sessions) AS sessions,
    (SELECT count(*)::int FROM private_auth.local_native_workflows WHERE sealed IS NOT NULL
      OR handle_digest IS NOT NULL) AS grants`, 'postgres'), { admissions: 0, sessions: 0, grants: 0 });
  t.diagnostic('DELIVERY_MAILPIT=7');
});

async function setupRpc() {
  const db = await database();
  const value = await db.one('SELECT key_tag FROM private_auth.local_delivery_config', 'postgres');
  assert.ok(/^[0-9a-f]{64}$/.test(value?.key_tag));
  const recipient = tag();
  const binding = tag();
  const rpc = (event, action = 'reserve', body = binding, key = value.key_tag) =>
    db.exec(`SET LOCAL ROLE b2_delivery_broker;
      SELECT private_auth.local_native_delivery('${action}','${event}','${recipient}','${body}','${key}')`);
  return { db, recipient, rpc };
}

test('concurrent attempts for one event reserve once and acknowledgement is durable', local, async () => {
  const { db, recipient, rpc } = await setupRpc();
  const id = randomUUID();
  assert.deepEqual((await Promise.all([rpc(id), rpc(id)])).sort(), ['dispatch', 'pending']);
  assert.equal(await rpc(id, 'read'), 'pending');
  assert.equal(await rpc(id, 'reserve', tag()), 'conflict');
  assert.equal(await rpc(id, 'finish'), 'sent');
  const first = await db.exec(`SELECT charged_at FROM ${table} WHERE event_id='${id}'`);
  assert.equal(await rpc(id, 'finish'), 'sent');
  assert.equal(await rpc(id), 'sent');
  assert.equal(await rpc(id, 'read'), 'sent');
  assert.equal(await db.exec(`SELECT charged_at FROM ${table} WHERE event_id='${id}'`), first);
  assert.deepEqual(await counts(db, recipient), { charged: 1, pending: 0, denied: 0 });
});

test('only one new event gets the last slot and a throttled retry cannot become a new send', local, async () => {
  const { db, recipient, rpc } = await setupRpc();
  await db.exec(`INSERT INTO ${table}(recipient,event_id,binding,state,charged_at)
    SELECT '${recipient}',gen_random_uuid(),repeat('c',64),'sent',clock_timestamp()-n*interval '2 minutes'
    FROM generate_series(1,4) n`);
  const ids = [randomUUID(), randomUUID()];
  const verdicts = await Promise.all(ids.map(id => rpc(id)));
  assert.equal(verdicts.filter(v => v === 'dispatch').length, 1);
  assert.equal(verdicts.filter(v => v === 'denied').length, 1);
  assert.equal(await rpc(ids[verdicts.indexOf('dispatch')], 'finish'), 'sent');
  assert.deepEqual(await counts(db, recipient), { charged: 5, pending: 0, denied: 1 });
  await db.exec(`UPDATE ${table} SET charged_at=clock_timestamp()-interval '1 hour'
    WHERE recipient='${recipient}' AND state='sent'`);
  assert.equal(await rpc(ids[verdicts.indexOf('denied')]), 'denied');
  assert.equal(await rpc(randomUUID()), 'dispatch');
});

test('key drift and uncertain sends fail closed across fresh connections even outside the window', local, async () => {
  const { db, recipient, rpc } = await setupRpc();
  const event = randomUUID();
  assert.equal(await rpc(event, 'reserve', tag(), tag()), 'conflict');
  assert.equal(await rpc(event, 'finish'), 'conflict');
  assert.equal(await rpc(event), 'dispatch');
  await db.exec(`UPDATE ${table} SET charged_at=clock_timestamp()-interval '2 hours'
    WHERE event_id='${event}'`);
  assert.equal(await rpc(event), 'pending');
  assert.equal(await rpc(randomUUID()), 'denied');
  assert.deepEqual(await counts(db, recipient), { charged: 1, pending: 1, denied: 1 });
  assert.equal(await rpc(event, 'finish'), 'sent');
  assert.equal(await rpc(randomUUID()), 'denied');
  await db.exec(`UPDATE ${table} SET charged_at=clock_timestamp()-interval '60 seconds'
    WHERE event_id='${event}'`);
  assert.equal(await rpc(randomUUID()), 'dispatch');
});

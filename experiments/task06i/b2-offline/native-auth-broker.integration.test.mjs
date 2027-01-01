// Opt in only on the disposable B2 stack with the broker fixture installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createPsqlTransport } from './postgres-store.mjs';

const origin = 'http://127.0.0.1:55821';
const configured = process.env.B2_LOCAL_NATIVE_BROKER_MODE === '1' &&
  process.env.B2_LOCAL_API_URL === origin && process.env.B2_LOCAL_ANON_KEY &&
  process.env.B2_LOCAL_SERVICE_KEY && process.env.B2_PSQL_COMMAND &&
  process.env.B2_PSQL_ARGS_JSON && process.env.B2_EXPECTED_SYSTEM_IDENTIFIER;

test('disposable provider sessions require separate broker admission', {
  skip: configured ? false : 'LOCAL_NATIVE_BROKER_NOT_EXECUTED',
}, async t => {
  const db = createPsqlTransport({
    command: process.env.B2_PSQL_COMMAND, args: JSON.parse(process.env.B2_PSQL_ARGS_JSON),
  });
  const identity = await db.one('SELECT system_identifier::text AS id FROM pg_control_system()', 'postgres');
  assert.equal(identity.id, process.env.B2_EXPECTED_SYSTEM_IDENTIFIER);
  const anon = process.env.B2_LOCAL_ANON_KEY;
  const service = process.env.B2_LOCAL_SERVICE_KEY;
  const email = `broker-${randomUUID()}@example.invalid`;
  const password = `Local-B2-${randomUUID()}`;

  const request = (path, { token = anon, body = {}, apikey = anon, headers = {} } = {}) =>
    fetch(`${origin}${path}`, {
      method: 'POST', redirect: 'error', headers: {
        apikey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers,
      },
      body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
    });

  const setup = await request('/auth/v1/admin/users', {
    apikey: service, token: service, body: { email, password, email_confirm: true },
  });
  assert.equal(setup.status, 200, 'create synthetic user');
  const setupBody = await setup.json();
  const userId = (setupBody.user ?? setupBody).id;
  assert.match(userId, /^[a-f0-9-]{36}$/);
  const session = token => request('/functions/v1/b2-auth/native/session', { token });

  const direct = await request('/auth/v1/token?grant_type=password', { body: { email, password } });
  assert.equal(direct.status, 200, 'direct provider password sign-in');
  const directSession = await direct.json();
  const directToken = directSession.access_token;
  assert.equal((await session(directToken)).status, 401, 'unadmitted provider session');
  assert.equal((await request('/functions/v1/b2-auth/native/refresh', {
    body: { refresh_token: directSession.refresh_token },
  })).status, 401, 'provider refresh cannot create admission');

  const signIn = await request('/functions/v1/b2-auth/native/sign-in', { body: { email, password } });
  assert.equal(signIn.status, 200, 'broker password sign-in');
  const admitted = await signIn.json();
  assert.equal(admitted.userId, userId);
  assert.equal((await session(admitted.access_token)).status, 200, 'admitted broker session');
  const privateRead = await request('/rest/v1/rpc/has_local_native_session', {
    token: admitted.access_token, body: { p_user_id: userId, p_session_id: userId },
    headers: { 'Content-Profile': 'private_auth', 'Accept-Profile': 'private_auth' },
  });
  assert.ok([401, 403, 404].includes(privateRead.status), 'client cannot invoke private RPC');

  const siblingSignIn = await request('/functions/v1/b2-auth/native/sign-in', { body: { email, password } });
  assert.equal(siblingSignIn.status, 200);
  const sibling = await siblingSignIn.json();
  const revoked = await request('/functions/v1/b2-auth/native/logout', { token: admitted.access_token });
  assert.equal(revoked.status, 204, 'broker and provider session revocation');
  assert.equal((await session(admitted.access_token)).status, 401, 'new check denies revoked session');
  assert.equal((await request('/functions/v1/b2-auth/native/refresh', {
    body: { refresh_token: admitted.refresh_token },
  })).status, 401);
  assert.equal((await session(sibling.access_token)).status, 200, 'unrelated session remains admitted');

  const facts = await db.one(`SELECT
    (SELECT count(*)::int FROM private_auth.local_native_admissions WHERE user_id = '${userId}') AS admissions,
    (SELECT relrowsecurity FROM pg_class WHERE oid = 'private_auth.local_native_admissions'::regclass) AS rls,
    has_table_privilege('authenticated', 'private_auth.local_native_admissions', 'SELECT') AS client_read,
    has_function_privilege('authenticated', 'private_auth.admit_local_native_session(uuid,uuid)', 'EXECUTE') AS client_admit`, 'postgres');
  assert.deepEqual(facts, { admissions: 1, rls: true, client_read: false, client_admit: false });
  t.diagnostic(JSON.stringify({ directPassword: direct.status, brokerPassword: signIn.status,
    withoutAdmission: 401, withAdmission: 200, brokerLogout: 204, subsequentAuthorization: 401,
    otherSameAccountAdmission: 200,
    privateRpc: privateRead.status, ...facts }));
});

test('abandoned confirmed signup resumes on the original UUID after fresh recovery verification', {
  skip: configured ? false : 'LOCAL_NATIVE_BROKER_NOT_EXECUTED', timeout: 150000,
}, async t => {
  const db = createPsqlTransport({
    command: process.env.B2_PSQL_COMMAND, args: JSON.parse(process.env.B2_PSQL_ARGS_JSON),
  });
  const database = await db.one('SELECT system_identifier::text AS id FROM pg_control_system()', 'postgres');
  assert.equal(database.id, process.env.B2_EXPECTED_SYSTEM_IDENTIFIER);
  const anon = process.env.B2_LOCAL_ANON_KEY;
  const email = `resume-${randomUUID()}@example.invalid`;
  const unknown = `unknown-${randomUUID()}@example.invalid`;
  const password = ` Resume-${randomUUID()} `;
  const edge = (path, body) => fetch(`${origin}/functions/v1/b2-auth${path}`, {
    method: 'POST', redirect: 'error', headers: {
      apikey: anon, Authorization: `Bearer ${anon}`, 'Content-Type': 'application/json',
    }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
  });
  assert.equal((await edge('/signup/request', { email })).status, 200);
  const signupCode = await localOtp(email, 'Confirm your email address');
  const signup = await edge('/signup/verify', { email, code: signupCode });
  assert.equal(signup.status, 200);
  const abandoned = await signup.json();
  assert.deepEqual(Object.keys(abandoned), ['grantId']);
  const prior = await db.one(`SELECT user_id::text, session_id::text,
    signup_resume_user_id = user_id AS pinned FROM private_auth.local_native_workflows
    WHERE email = '${email}'`, 'postgres');
  assert.equal(prior.pinned, true);
  assert.match(prior.user_id, /^[0-9a-f-]{36}$/);
  assert.match(prior.session_id, /^[0-9a-f-]{36}$/);

  // Age only the application fixture. The native session is deliberately still
  // live to distinguish deleting a sealed credential from provider logout.
  await db.exec(`UPDATE private_auth.local_native_workflows
    SET expires_at = now() - interval '1 second' WHERE email = '${email}';`);
  const expiredAt = Date.now();
  let swept;
  for (let attempt = 0; attempt < 75; attempt++) {
    swept = await db.one(`SELECT state, sealed IS NULL AND handle_digest IS NULL AS erased,
      EXISTS (SELECT 1 FROM auth.sessions WHERE id = '${prior.session_id}') AS provider_session,
      (SELECT count(*)::int FROM private_auth.local_native_admissions
        WHERE user_id = '${prior.user_id}') AS admissions
      FROM private_auth.local_native_workflows WHERE email = '${email}'`, 'postgres');
    if (swept.erased) break;
    await delay(1000);
  }
  assert.deepEqual(swept, { state: 'closed', erased: true, provider_session: true, admissions: 0 });
  assert.deepEqual(await db.one(`SELECT EXISTS (SELECT 1 FROM cron.job_run_details
    JOIN cron.job USING (jobid) WHERE jobname = 'b2-local-native-expiry' AND status = 'succeeded') AS ran`,
  'postgres'), { ran: true });
  assert.equal((await edge('/signup/enroll', { email, grantId: abandoned.grantId, password })).status, 401);
  // Keep the real send interval. No request was sent while waiting for cleanup.
  await delay(Math.max(0, 61_000 - (Date.now() - expiredAt)));
  const known = await edge('/recovery/request', { email });
  const absent = await edge('/recovery/request', { email: unknown });
  assert.equal(known.status, 200);
  assert.equal(absent.status, known.status);
  assert.deepEqual(await absent.json(), await known.json());
  const recoveryCode = await localOtp(email, 'Reset your password');
  const recovery = await edge('/recovery/verify', { email, code: recoveryCode });
  assert.equal(recovery.status, 200);
  const fresh = await recovery.json();
  assert.deepEqual(Object.keys(fresh), ['grantId']);
  assert.notEqual(fresh.grantId, abandoned.grantId);
  const completed = await edge('/recovery/reset', { email, ...fresh, password });
  assert.equal(completed.status, 200);
  assert.deepEqual(await completed.json(), { completed: true, userId: prior.user_id });
  assert.deepEqual(await db.one(`SELECT
    (SELECT count(*)::int FROM private_auth.local_native_admissions WHERE user_id = '${prior.user_id}') AS admissions,
    (SELECT count(*)::int FROM auth.sessions WHERE user_id = '${prior.user_id}') AS provider_sessions`, 'postgres'),
  { admissions: 0, provider_sessions: 0 });
  assert.equal((await edge('/native/sign-in', { email, password })).status, 200);
  t.diagnostic(JSON.stringify({ sameUuidAfterFreshRecovery: true, autonomousCleanup: true,
    providerSessionSurvivedSweep: true, brokerRecoveryRemovedProviderSessions: true,
    abandonedHandle: 401, enumerationResponseMatches: true, automaticAdmission: false }));
});

test('native provider OTP sessions and their refresh cannot create broker admission', {
  skip: configured ? false : 'LOCAL_NATIVE_BROKER_NOT_EXECUTED',
}, async t => {
  const email = `native-otp-${randomUUID()}@example.invalid`;
  const anon = process.env.B2_LOCAL_ANON_KEY;
  const send = (path, body, bearer = anon) => fetch(`${origin}${path}`, {
    method: 'POST', redirect: 'error', headers: {
      apikey: anon, Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json',
    }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
  });
  assert.equal((await send('/functions/v1/b2-auth/signup/request', { email })).status, 200);
  const code = await localOtp(email, 'Confirm your email address');
  const otp = await send('/auth/v1/verify', { email, token: code, type: 'signup' });
  assert.equal(otp.status, 200, 'native provider OTP session exists');
  const tokens = await otp.json();
  const direct = await send('/functions/v1/b2-auth/native/session', {}, tokens.access_token);
  assert.equal(direct.status, 401);
  assert.equal((await send('/functions/v1/b2-auth/native/profile', {}, tokens.access_token)).status, 401);
  assert.equal((await send('/functions/v1/b2-auth/native/protected-fixture', {}, tokens.access_token)).status,
    process.env.B2_LOCAL_RESOURCE_MODE === '1' ? 401 : 404);
  const refreshed = await send('/functions/v1/b2-auth/native/refresh', { refresh_token: tokens.refresh_token });
  assert.equal(refreshed.status, 401);
  assert.equal((await send('/auth/v1/logout?scope=local', {}, tokens.access_token)).status, 204);
  t.diagnostic(JSON.stringify({ nativeOtpIssued: 200, nativeOtpAdmission: 401, nativeOtpRefreshAdmission: 401 }));
});

test('private workflow limits and quarantine survive independent database calls', {
  skip: configured ? false : 'LOCAL_NATIVE_BROKER_NOT_EXECUTED',
}, async t => {
  const db = createPsqlTransport({
    command: process.env.B2_PSQL_COMMAND, args: JSON.parse(process.env.B2_PSQL_ARGS_JSON),
  });
  const database = await db.one('SELECT system_identifier::text AS id FROM pg_control_system()', 'postgres');
  assert.equal(database.id, process.env.B2_EXPECTED_SYSTEM_IDENTIFIER);
  const email = `limits-${randomUUID()}@example.invalid`;
  const other = `limits-${randomUUID()}@example.invalid`;
  const first = await db.one(`SELECT private_auth.reserve_local_native_otp('${email}', 'signup') AS id`, 'postgres');
  assert.match(first.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(await db.one(`SELECT private_auth.move_local_native_workflow('${first.id}', 'sending', 'waiting') AS ok`,
    'postgres'), { ok: true });
  assert.deepEqual(await db.one(`SELECT private_auth.reserve_local_native_otp('${email}', 'recovery') AS id`, 'postgres'),
    { id: null }, '60 second limit spans both broker purposes');
  for (let attempt = 0; attempt < 5; attempt++) {
    assert.deepEqual(await db.one(`SELECT private_auth.start_local_native_verification('${email}', 'signup') AS id`,
      'postgres'), { id: first.id });
    assert.deepEqual(await db.one(`SELECT private_auth.move_local_native_workflow('${first.id}', 'verifying', 'wrong_code') AS ok`,
      'postgres'), { ok: true });
  }
  assert.deepEqual(await db.one(`SELECT private_auth.start_local_native_verification('${email}', 'signup') AS id`,
    'postgres'), { id: null });
  const cooldown = await db.one(`SELECT attempts, cooldown_until > now() + interval '14 minutes'
    AND cooldown_until <= now() + interval '15 minutes' AS cooldown FROM private_auth.local_native_workflows
    WHERE email = '${email}'`, 'postgres');
  assert.deepEqual(cooldown, { attempts: 5, cooldown: true });
  await db.exec(`UPDATE private_auth.local_native_workflows
    SET cooldown_until = NULL, sends = ARRAY(SELECT now() - n * interval '2 minutes' FROM generate_series(1,5) AS n)
    WHERE id = '${first.id}';`);
  assert.deepEqual(await db.one(`SELECT private_auth.reserve_local_native_otp('${email}', 'recovery') AS id`, 'postgres'),
    { id: null }, 'rolling per-email ceiling');
  const user = randomUUID();
  const a = randomUUID();
  const b = randomUUID();
  const handleA = 'a'.repeat(64);
  const handleB = 'b'.repeat(64);
  const differentUser = randomUUID();
  await db.exec(`UPDATE private_auth.local_native_workflows SET
    purpose = 'recovery', state = 'verifying', expires_at = now() + interval '3 minutes',
    signup_resume_user_id = '${user}' WHERE id = '${first.id}';`);
  assert.deepEqual(await db.one(`SELECT private_auth.save_local_native_workflow(
    '${first.id}', '${differentUser}', '${a}', '${handleA}', '{"fixture":true}',
    extract(epoch from now() + interval '3 minutes')::bigint) AS saved`, 'postgres'), { saved: false });
  await db.exec(`SELECT private_auth.admit_local_native_session('${differentUser}', '${b}');`);
  // Synthetic application-only fixtures, without any provider identity mutation.
  await db.exec(`UPDATE private_auth.local_native_workflows SET
    purpose = 'recovery', state = 'verified', expires_at = now() + interval '3 minutes',
    user_id = '${user}', session_id = '${a}', handle_digest = '${handleA}', sealed = '{"fixture":true}'
    WHERE id = '${first.id}';
    INSERT INTO private_auth.local_native_workflows
        (email, purpose, state, expires_at, user_id, session_id, handle_digest, sealed)
    VALUES ('${other}', 'signup', 'verified', now() + interval '3 minutes',
        '${user}', '${b}', '${handleB}', '{"fixture":true}');`);
  assert.deepEqual(await db.one(`SELECT private_auth.claim_local_native_workflow(
    '${email}', 'recovery', '${handleA}') IS NOT NULL AS claimed`, 'postgres'), { claimed: true });
  assert.deepEqual(await db.one(`SELECT private_auth.claim_local_native_workflow(
    '${other}', 'signup', '${handleB}') IS NULL AS denied`, 'postgres'), { denied: true });
  await db.exec(`SELECT private_auth.move_local_native_workflow('${first.id}', 'committing', 'quarantined');
    UPDATE private_auth.local_native_workflows SET expires_at = now() - interval '1 second'
    WHERE email = '${other}';`);
  assert.deepEqual(await db.one('SELECT private_auth.clear_expired_local_native_workflows() AS cleared', 'postgres'),
    { cleared: 1 });
  assert.deepEqual(await db.one(`SELECT state, (handle_digest IS NULL AND sealed IS NULL) AS erased
    FROM private_auth.local_native_workflows WHERE email = '${other}'`, 'postgres'), { state: 'closed', erased: true });
  assert.deepEqual(await db.one(`SELECT state FROM private_auth.local_native_workflows WHERE id = '${first.id}'`,
    'postgres'), { state: 'quarantined' });
  assert.deepEqual(await db.one(`SELECT private_auth.has_local_native_session('${differentUser}', '${b}') AS retained`,
    'postgres'), { retained: true });
  t.diagnostic(JSON.stringify({ brokerSendIntervalSeconds: 60, brokerSendsPerEmailHour: 5,
    brokerAttempts: 5, brokerCooldownMinutes: 15, sameUuidConcurrentDenied: true, expiredSecretsCleared: true }));
});

async function localOtp(email, subject) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const list = await fetch('http://127.0.0.1:55824/api/v1/messages', { redirect: 'error' });
    assert.equal(list.status, 200);
    const match = (await list.json()).messages?.find(message =>
      message.Subject === subject && message.To?.some(to => to.Address === email));
    if (match) {
      const raw = await fetch(`http://127.0.0.1:55824/api/v1/message/${encodeURIComponent(match.ID)}`, {
        redirect: 'error',
      });
      assert.equal(raw.status, 200);
      const body = await raw.json();
      const code = /Tio local verification code: (\d{6})\b/.exec(body.Text || body.HTML)?.[1];
      if (!code) throw new Error('local OTP template did not render a six-digit code');
      return code;
    }
    await delay(250);
  }
  throw new Error('synthetic OTP email not received');
}

test('native enrollment and recovery retain UUID and require explicit password admission', {
  skip: configured ? false : 'LOCAL_NATIVE_BROKER_NOT_EXECUTED', timeout: 125000,
}, async t => {
  const anon = process.env.B2_LOCAL_ANON_KEY;
  const email = `lifecycle-${randomUUID()}@example.invalid`;
  const password = ` Local-${randomUUID()} `;
  const replacement = ` Changed-${randomUUID()} `;
  const post = (path, body, token = anon) => fetch(`${origin}${path}`, {
    method: 'POST', redirect: 'error', headers: {
      apikey: anon, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
    }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
  });
  const edge = (path, body = {}, token) => post(`/functions/v1/b2-auth${path}`, body, token);
  const db = createPsqlTransport({
    command: process.env.B2_PSQL_COMMAND, args: JSON.parse(process.env.B2_PSQL_ARGS_JSON),
  });
  const database = await db.one('SELECT system_identifier::text AS id FROM pg_control_system()', 'postgres');
  assert.equal(database.id, process.env.B2_EXPECTED_SYSTEM_IDENTIFIER);
  const request = await edge('/signup/request', { email });
  assert.equal(request.status, 200);
  const code = await localOtp(email, 'Confirm your email address');
  const wrongPurpose = await edge('/recovery/verify', { email, code });
  assert.equal(wrongPurpose.status, 401);
  const verification = await edge('/signup/verify', { email, code });
  assert.equal(verification.status, 200, 'native signup verification');
  const verified = await verification.json();
  assert.deepEqual(Object.keys(verified), ['grantId']);
  const before = await db.one(`SELECT user_id::text, state,
    sealed IS NOT NULL AS sealed, handle_digest IS NOT NULL AS digest
    FROM private_auth.local_native_workflows WHERE email = '${email}'`, 'postgres');
  assert.match(before.user_id, /^[a-f0-9-]{36}$/);
  assert.deepEqual({ ...before, user_id: undefined }, {
    user_id: undefined, state: 'verified', sealed: true, digest: true,
  });
  const wrongWorkflow = await edge('/recovery/reset', { email, grantId: verified.grantId, password });
  assert.equal(wrongWorkflow.status, 401);
  assert.equal((await edge('/signup/enroll', { email, grantId: verified.grantId, password: 'short' })).status, 401);
  const attempts = await Promise.all([1, 2].map(() =>
    edge('/signup/enroll', { email, grantId: verified.grantId, password })));
  assert.deepEqual(attempts.map(response => response.status).sort(), [200, 401]);
  const enrolled = await attempts.find(response => response.ok).json();
  assert.deepEqual(enrolled, { completed: true, userId: before.user_id });
  const userId = enrolled.userId;
  const sessionReadback = () => db.one(`SELECT
    (SELECT count(*)::int FROM auth.sessions WHERE user_id = '${userId}') AS sessions,
    (SELECT count(*)::int FROM private_auth.local_native_admissions WHERE user_id = '${userId}') AS admissions,
    (SELECT sealed IS NULL AND handle_digest IS NULL
        FROM private_auth.local_native_workflows WHERE email = '${email}') AS cleared`, 'postgres');
  assert.deepEqual(await sessionReadback(), { sessions: 0, admissions: 0, cleared: true });
  const signedIn = await edge('/native/sign-in', { email, password });
  assert.equal(signedIn.status, 200);
  const old = await signedIn.json();
  assert.equal(old.userId, userId);
  const refreshedResponse = await edge('/native/refresh', { refresh_token: old.refresh_token });
  assert.equal(refreshedResponse.status, 200);
  const refreshed = await refreshedResponse.json();
  const sid = jwt => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url')).session_id;
  assert.equal(sid(refreshed.access_token), sid(old.access_token));
  assert.equal((await edge('/native/session', {}, refreshed.access_token)).status, 200);
  assert.equal((await sessionReadback()).admissions, 1);

  // The same email has a shared send interval for both purposes.
  await delay(61_000);
  assert.equal((await edge('/recovery/request', { email })).status, 200);
  const recoveryCode = await localOtp(email, 'Reset your password');
  const recoveryVerify = await edge('/recovery/verify', { email, code: recoveryCode });
  assert.equal(recoveryVerify.status, 200, 'native recovery verification');
  const recovery = await recoveryVerify.json();
  assert.deepEqual(Object.keys(recovery), ['grantId']);
  assert.equal((await edge('/signup/enroll', { email, grantId: recovery.grantId, password: replacement })).status, 401);
  const reset = await edge('/recovery/reset', { email, grantId: recovery.grantId, password: replacement });
  assert.equal(reset.status, 200);
  assert.deepEqual(await reset.json(), { completed: true, userId });
  assert.deepEqual(await sessionReadback(), { sessions: 0, admissions: 0, cleared: true });
  const replay = await edge('/recovery/reset', { email, grantId: recovery.grantId, password: replacement });
  assert.equal(replay.status, 401);
  assert.equal((await edge('/native/session', {}, refreshed.access_token)).status, 401);
  assert.equal((await edge('/native/refresh', { refresh_token: refreshed.refresh_token })).status, 401);
  assert.equal((await edge('/native/sign-in', { email, password })).status, 401);
  const replacementSignIn = await edge('/native/sign-in', { email, password: replacement });
  assert.equal(replacementSignIn.status, 200);
  assert.equal((await replacementSignIn.json()).userId, userId);
  t.diagnostic(JSON.stringify({ nativeEnrollment: 200, nativeRecovery: 200, sameUuid: true, replay: 401,
    afterResetOldBearer: 401, afterResetOldRefresh: 401, afterResetOldPassword: 401,
    afterResetSessions: 0, afterResetAdmissions: 0, refreshedSameSession: true, sealedStateCleared: true }));
});

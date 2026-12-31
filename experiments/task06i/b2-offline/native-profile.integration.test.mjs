// Run only against the identified disposable B2 stack with both local fixtures.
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

test('disposable provider enforces private profile ownership and eligibility', {
  skip: configured ? false : 'LOCAL_NATIVE_PROFILE_NOT_EXECUTED',
}, async () => {
  const db = createPsqlTransport({ command: process.env.B2_PSQL_COMMAND,
    args: JSON.parse(process.env.B2_PSQL_ARGS_JSON) });
  assert.equal((await db.one('SELECT system_identifier::text AS id FROM pg_control_system()', 'postgres')).id,
    process.env.B2_EXPECTED_SYSTEM_IDENTIFIER);
  const anon = process.env.B2_LOCAL_ANON_KEY;
  const service = process.env.B2_LOCAL_SERVICE_KEY;
  const request = (path, body, token = anon, apikey = anon, headers = {}) => fetch(`${origin}${path}`, {
    method: 'POST', redirect: 'error', headers: { apikey, Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const edge = (route, token, body = {}) => request(`/functions/v1/b2-auth/native/${route}`, body, token);
  async function account() {
    const email = `profile-${randomUUID()}@example.invalid`;
    const password = `Local-B2-${randomUUID()}`;
    const created = await request('/auth/v1/admin/users', { email, password, email_confirm: true }, service, service);
    assert.equal(created.status, 200);
    const body = await created.json();
    const id = (body.user ?? body).id;
    const direct = await request('/auth/v1/token?grant_type=password', { email, password });
    assert.equal(direct.status, 200);
    const directToken = (await direct.json()).access_token;
    const signed = await edge('sign-in', anon, { email, password });
    assert.equal(signed.status, 200);
    const session = await signed.json();
    assert.equal(session.userId, id);
    return { id, token: session.access_token, directToken, email, password };
  }
  const a = await account();
  const b = await account();
  assert.equal((await edge('profile', a.directToken)).status, 401);
  assert.equal((await edge('protected-fixture', a.token)).status, process.env.B2_LOCAL_RESOURCE_MODE === '1' ? 401 : 404);
  const first = randomUUID();
  const payload = { operationId: first, patch: { username: 'alice', mobile: '' } };
  const saves = await Promise.all([edge('profile/save', a.token, payload), edge('profile/save', a.token, payload)]);
  assert.deepEqual(saves.map(response => response.status), [200, 200]);
  const saveBodies = await Promise.all(saves.map(response => response.json()));
  assert.deepEqual(saveBodies[0], saveBodies[1]);
  assert.equal(saveBodies[0].stage, 'name');
  assert.equal((await (await edge('profile', a.token)).json()).stage, 'name');
  assert.equal((await edge('profile/complete', a.token, { operationId: randomUUID() })).status, 401);
  assert.equal((await edge('profile/save', a.token, { operationId: randomUUID(), patch: { dob: '2023-02-29' } })).status, 401);
  assert.equal((await edge('profile/save', a.token, { operationId: randomUUID(), patch: { eligible: true } })).status, 401);
  assert.equal((await edge('profile/save', a.token, { ...payload, userId: b.id })).status, 401);
  const other = await (await edge('profile', b.token)).json();
  assert.equal(other.stage, 'account_setup');
  assert.equal(other.profile.username, null);
  const replay = await (await edge('profile/save', a.token, payload)).json();
  assert.equal(replay.operationId, first);
  assert.equal((await (await edge('profile/operation', a.token, { operationId: first })).json()).operationId, first);
  assert.equal((await edge('profile/save', a.token, { operationId: first, patch: { username: 'other' } })).status, 401);
  const saveRest = await edge('profile/save', a.token, { operationId: randomUUID(),
    patch: { name: 'Alice', dob: '1990-02-28', sex: 'female' } });
  assert.equal(saveRest.status, 200);
  assert.equal((await saveRest.json()).stage, 'completion');
  const completionId = randomUUID();
  const completions = await Promise.all([
    edge('profile/complete', a.token, { operationId: completionId }),
    edge('profile/complete', a.token, { operationId: completionId }),
  ]);
  assert.deepEqual(completions.map(response => response.status), [200, 200]);
  const completionBodies = await Promise.all(completions.map(response => response.json()));
  assert.deepEqual(completionBodies[0], completionBodies[1]);
  assert.equal(completionBodies[0].eligible, true);
  const operations = await db.one(`SELECT count(*)::int AS n FROM private_auth.local_native_profile_operations
    WHERE user_id = '${a.id}' AND operation_id IN ('${first}', '${completionId}')`, 'postgres');
  assert.equal(operations.n, 2);
  assert.equal((await edge('protected-fixture', a.token)).status, process.env.B2_LOCAL_RESOURCE_MODE === '1' ? 200 : 404);
  assert.equal((await edge('protected-fixture', b.token)).status, process.env.B2_LOCAL_RESOURCE_MODE === '1' ? 401 : 404);
  const direct = await request('/rest/v1/rpc/local_native_profile', { p_user_id: a.id,
    p_session_id: a.id, p_action: 'read' }, a.token, anon,
  { 'Content-Profile': 'private_auth', 'Accept-Profile': 'private_auth' });
  assert.ok([401, 403, 404].includes(direct.status));
  const facts = await db.one(`SELECT
    has_table_privilege('authenticated', 'private_auth.local_native_profiles', 'SELECT') AS client_read,
    has_table_privilege('authenticated', 'private_auth.local_native_profile_operations', 'SELECT') AS operation_read,
    (SELECT relrowsecurity FROM pg_class WHERE oid = 'private_auth.local_native_profiles'::regclass) AS rls`, 'postgres');
  assert.deepEqual(facts, { client_read: false, operation_read: false, rls: true });
  // Hold the revision row before dispatch. The blocked request must re-check
  // the committed revision before it may change a profile.
  const appName = `b2-revision-${randomUUID()}`;
  const revision = db.exec(`SET LOCAL application_name = '${appName}';
    SELECT revision FROM private_auth.local_native_authorization_revisions WHERE user_id = '${a.id}' FOR UPDATE;
    SELECT pg_sleep(8);
    UPDATE private_auth.local_native_authorization_revisions SET revision = revision + 1 WHERE user_id = '${a.id}'`);
  let locked = false;
  for (let i = 0; i < 40; i++) {
    const state = await db.one(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
      WHERE application_name = '${appName}' AND wait_event = 'PgSleep') AS locked`, 'postgres');
    if (state.locked) { locked = true; break; }
    await delay(50);
  }
  assert.equal(locked, true, 'revision transaction acquired lock');
  const racingWrite = edge('profile/save', a.token, { operationId: randomUUID(), patch: { name: 'Race' } });
  let requestBlocked = false;
  try {
    for (let i = 0; i < 100; i++) {
      const state = await db.one(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
        WHERE wait_event_type = 'Lock' AND query ILIKE '%local_native_profile%') AS blocked`, 'postgres');
      if (state.blocked) { requestBlocked = true; break; }
      await delay(50);
    }
  } finally {
    await revision;
  }
  assert.equal(requestBlocked, true, 'profile RPC reached the revision lock before the update committed');
  assert.equal((await racingWrite).status, 401, 'stale revision cannot write after revocation commits');
  assert.equal((await edge('profile', a.token)).status, 401, 'revision invalidates existing admission');
  assert.equal((await edge('profile', b.token)).status, 200, 'revision is account scoped');
  const newSession = await edge('sign-in', anon, { email: a.email, password: a.password });
  assert.equal(newSession.status, 200);
  const renewed = await newSession.json();
  assert.equal(renewed.userId, a.id);
  assert.equal((await edge('protected-fixture', renewed.access_token)).status, process.env.B2_LOCAL_RESOURCE_MODE === '1' ? 200 : 404);
  assert.equal((await (await edge('profile', renewed.access_token)).json()).profile.name, 'Alice');
  assert.equal((await edge('logout', renewed.access_token)).status, 204);
  assert.equal((await edge('profile', renewed.access_token)).status, 401);
});

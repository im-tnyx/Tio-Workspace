// Opt in only against the verified disposable B2 stack with all four fixtures.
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

test('disposable provider enforces protected resource, Edge and database transaction boundaries', {
  skip: configured ? false : 'LOCAL_NATIVE_RESOURCE_NOT_EXECUTED', timeout: 90000,
}, async () => {
  const db = createPsqlTransport({ command: process.env.B2_PSQL_COMMAND, args: JSON.parse(process.env.B2_PSQL_ARGS_JSON) });
  assert.equal((await db.one('SELECT system_identifier::text AS id FROM pg_control_system()', 'postgres')).id,
    process.env.B2_EXPECTED_SYSTEM_IDENTIFIER);
  const anon = process.env.B2_LOCAL_ANON_KEY;
  const service = process.env.B2_LOCAL_SERVICE_KEY;
  const request = (path, body, token = anon, apiKey = anon, headers = {}) => fetch(`${origin}${path}`, {
    method: 'POST', redirect: 'error', headers: { apikey: apiKey, Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
  });
  const edge = (route, token, body = {}) => request(`/functions/v1/b2-auth/native/${route}`, body, token);
  async function account() {
    const email = `resource-${randomUUID()}@example.invalid`;
    const password = `Local-B2-${randomUUID()}`;
    const created = await request('/auth/v1/admin/users', { email, password, email_confirm: true }, service, service);
    assert.equal(created.status, 200);
    const body = await created.json();
    const id = (body.user ?? body).id;
    const direct = await request('/auth/v1/token?grant_type=password', { email, password });
    assert.equal(direct.status, 200);
    const directToken = (await direct.json()).access_token;
    const sign = await edge('sign-in', anon, { email, password });
    assert.equal(sign.status, 200);
    const session = await sign.json();
    assert.equal(session.userId, id);
    return { id, email, password, token: session.access_token, directToken };
  }
  async function eligible(a, username) {
    assert.equal((await edge('profile/save', a.token, { operationId: randomUUID(),
      patch: { username, name: 'Synthetic', dob: '1990-02-28', sex: 'female' } })).status, 200);
    assert.equal((await edge('profile/complete', a.token, { operationId: randomUUID() })).status, 200);
  }
  const a = await account();
  const b = await account();
  const incomplete = await account();
  assert.equal((await edge('data/read', incomplete.token)).status, 401);
  assert.equal((await edge('edge/authorize', incomplete.token)).status, 401);
  assert.equal((await edge('data/read', a.directToken)).status, 401);
  await eligible(a, 'alice');
  await eligible(b, 'bob');
  assert.equal((await edge('edge/authorize', a.token)).status, 200);
  assert.equal((await edge('protected-fixture', a.token)).status, 200);
  const op = randomUUID();
  const write = { operationId: op, value: 'alpha' };
  const simultaneous = await Promise.all([edge('data/write', a.token, write), edge('data/write', a.token, write)]);
  assert.deepEqual(simultaneous.map(r => r.status), [200, 200]);
  assert.deepEqual(await simultaneous[0].json(), await simultaneous[1].json());
  assert.equal((await (await edge('data/read', a.token)).json()).value, 'alpha');
  assert.equal((await (await edge('data/read', b.token)).json()).value, null);
  assert.equal((await (await edge('data/operation', a.token, { operationId: op })).json()).operationId, op);
  assert.equal(await (await edge('data/operation', b.token, { operationId: op })).json(), null);
  assert.equal((await edge('data/write', a.token, { ...write, userId: b.id })).status, 401);
  assert.equal((await edge('data/write', a.token, { operationId: op, value: 'different' })).status, 401);
  for (const table of ['local_native_resource', 'local_native_resource_operations']) {
    for (const token of [anon, a.directToken, a.token]) {
      const response = await fetch(`${origin}/rest/v1/${table}`, { method: 'GET', redirect: 'error',
        headers: { apikey: anon, Authorization: `Bearer ${token}`, 'Accept-Profile': 'private_auth' },
        signal: AbortSignal.timeout(15000) });
      assert.ok([401, 403, 404].includes(response.status), 'direct GET denied');
    }
  }
  const privateRpc = await request('/rest/v1/rpc/read_local_resource', { p_user_id: a.id, p_session_id: a.id }, a.token, anon,
    { 'Content-Profile': 'private_auth', 'Accept-Profile': 'private_auth' });
  assert.ok([401, 403, 404].includes(privateRpc.status));
  const grants = await db.one(`SELECT
    (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='private_auth' AND c.relname IN ('local_native_resource','local_native_resource_operations')) AS table_count,
    (SELECT bool_and(c.relrowsecurity) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='private_auth' AND c.relname IN ('local_native_resource','local_native_resource_operations')) AS rls,
    (SELECT NOT bool_or(has_table_privilege(r.role_name,c.oid,p.privilege)) FROM pg_class c
      JOIN pg_namespace n ON n.oid=c.relnamespace
      CROSS JOIN (VALUES ('anon'),('authenticated'),('service_role'),('b2_resource_broker')) r(role_name)
      CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) p(privilege)
      WHERE n.nspname='private_auth' AND c.relname IN ('local_native_resource','local_native_resource_operations')) AS table_denied,
    (SELECT bool_and(NOT has_function_privilege(r.role_name,f.signature,'EXECUTE'))
      FROM (VALUES ('anon'),('authenticated'),('service_role')) r(role_name)
      CROSS JOIN (VALUES ('private_auth.read_local_resource(uuid,uuid)'),
        ('private_auth.write_local_resource(uuid,uuid,uuid,text)'),
        ('private_auth.read_local_resource_operation(uuid,uuid,uuid)'),
        ('private_auth.authorize_local_edge(uuid,uuid)')) f(signature)) AS others_rpc_denied,
    (SELECT bool_and(has_function_privilege('b2_resource_broker',f.signature,'EXECUTE'))
      FROM (VALUES ('private_auth.read_local_resource(uuid,uuid)'),
        ('private_auth.write_local_resource(uuid,uuid,uuid,text)'),
        ('private_auth.read_local_resource_operation(uuid,uuid,uuid)'),
        ('private_auth.authorize_local_edge(uuid,uuid)')) f(signature)) AS role_rpc_allowed`, 'postgres');
  assert.deepEqual(grants, { table_count: 2, rls: true, table_denied: true,
    others_rpc_denied: true, role_rpc_allowed: true });
  const effective = await db.one(`SELECT count(*)::int AS unexpected FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','private_auth')
    AND p.prokind='f' AND has_schema_privilege('b2_resource_broker',n.oid,'USAGE')
    AND has_function_privilege('b2_resource_broker',p.oid,'EXECUTE')
    AND p.oid NOT IN ('private_auth.read_local_resource(uuid,uuid)'::regprocedure,
      'private_auth.write_local_resource(uuid,uuid,uuid,text)'::regprocedure,
      'private_auth.read_local_resource_operation(uuid,uuid,uuid)'::regprocedure,
      'private_auth.authorize_local_edge(uuid,uuid)'::regprocedure)`, 'postgres');
  assert.equal(effective.unexpected, 0, 'resource role cannot execute other exposed RPCs through PUBLIC grants');
  await db.exec(`UPDATE private_auth.local_native_authorization_revisions SET restricted=true WHERE user_id='${a.id}'`);
  assert.equal((await edge('data/read', a.token)).status, 401);
  assert.equal((await edge('edge/authorize', a.token)).status, 401);
  assert.equal((await edge('protected-fixture', a.token)).status, 401);
  assert.equal((await edge('data/read', b.token)).status, 200);
  await db.exec(`UPDATE private_auth.local_native_authorization_revisions SET restricted=false WHERE user_id='${a.id}'`);

  async function raceState(table, selected, update, restore) {
    const name = `b2-resource-state-${randomUUID()}`;
    const txn = db.exec(`SET LOCAL application_name = '${name}'; SELECT ${selected} FROM private_auth.${table}
      WHERE user_id='${a.id}' FOR UPDATE; SELECT pg_sleep(8); ${update}`);
    let locked = false;
    for (let i = 0; i < 40; i++) {
      const row = await db.one(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name='${name}'
        AND wait_event='PgSleep') AS locked`, 'postgres');
      if (row.locked) { locked = true; break; }
      await delay(50);
    }
    assert.equal(locked, true);
    const pending = edge('data/write', a.token, { operationId: randomUUID(), value: 'forbidden' });
    let waiting = false;
    try {
      for (let i = 0; i < 100; i++) {
        const row = await db.one(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
          WHERE wait_event_type='Lock' AND query ILIKE '%write_local_resource%') AS waiting`, 'postgres');
        if (row.waiting) { waiting = true; break; }
        await delay(50);
      }
    } finally { await txn; }
    assert.equal(waiting, true);
    assert.equal((await pending).status, 401);
    await db.exec(restore);
    assert.equal((await (await edge('data/read', a.token)).json()).value, 'alpha');
  }
  await raceState('local_native_authorization_revisions', 'restricted',
    `UPDATE private_auth.local_native_authorization_revisions SET restricted=true WHERE user_id='${a.id}'`,
    `UPDATE private_auth.local_native_authorization_revisions SET restricted=false WHERE user_id='${a.id}'`);
  await raceState('local_native_profiles', 'eligible',
    `UPDATE private_auth.local_native_profiles SET eligible=false WHERE user_id='${a.id}'`,
    `UPDATE private_auth.local_native_profiles SET eligible=true WHERE user_id='${a.id}'`);

  const appName = `b2-resource-revision-${randomUUID()}`;
  const revocation = db.exec(`SET LOCAL application_name = '${appName}';
    SELECT revision FROM private_auth.local_native_authorization_revisions WHERE user_id='${a.id}' FOR UPDATE;
    SELECT pg_sleep(8);
    UPDATE private_auth.local_native_authorization_revisions SET revision=revision+1 WHERE user_id='${a.id}'`);
  let acquired = false;
  for (let i = 0; i < 40; i++) {
    const state = await db.one(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name='${appName}'
      AND wait_event='PgSleep') AS locked`, 'postgres');
    if (state.locked) { acquired = true; break; }
    await delay(50);
  }
  assert.equal(acquired, true);
  const concurrent = edge('data/write', a.token, { operationId: randomUUID(), value: 'late' });
  let blocked = false;
  try {
    for (let i = 0; i < 100; i++) {
      const state = await db.one(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
        WHERE wait_event_type='Lock' AND query ILIKE '%write_local_resource%') AS blocked`, 'postgres');
      if (state.blocked) { blocked = true; break; }
      await delay(50);
    }
  } finally { await revocation; }
  assert.equal(blocked, true);
  assert.equal((await concurrent).status, 401);
  assert.equal((await edge('data/read', a.token)).status, 401);
  const renewed = await edge('sign-in', anon, { email: a.email, password: a.password });
  assert.equal(renewed.status, 200);
  const renewedToken = (await renewed.json()).access_token;
  assert.equal((await (await edge('data/read', renewedToken)).json()).value, 'alpha');
  await db.exec(`DELETE FROM private_auth.local_native_admissions WHERE user_id='${a.id}'`);
  assert.equal((await edge('data/read', renewedToken)).status, 401);
  assert.equal((await edge('edge/authorize', renewedToken)).status, 401);
  assert.equal((await edge('data/read', b.token)).status, 200);
  assert.equal((await request('/auth/v1/logout?scope=local', {}, b.token)).status, 204);
  assert.equal((await db.one(`SELECT count(*)::int AS n FROM private_auth.local_native_admissions WHERE user_id='${b.id}'`,
    'postgres')).n, 1, 'provider logout leaves the independent application admission');
  assert.equal((await edge('data/read', b.token)).status, 401, 'live provider session revalidation denies');
  assert.equal((await edge('edge/authorize', b.token)).status, 401);
});

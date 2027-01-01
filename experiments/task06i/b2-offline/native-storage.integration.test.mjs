// Opt in only against the verified disposable B2 stack with the Storage extension.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPsqlTransport } from './postgres-store.mjs';

const origin = 'http://127.0.0.1:55821';
const configured = process.env.B2_LOCAL_STORAGE_MODE === '1' && process.env.B2_LOCAL_NATIVE_BROKER_MODE === '1' &&
  process.env.B2_LOCAL_API_URL === origin && process.env.B2_LOCAL_ANON_KEY &&
  process.env.B2_LOCAL_SERVICE_KEY && process.env.B2_PSQL_COMMAND &&
  process.env.B2_PSQL_ARGS_JSON && process.env.B2_EXPECTED_SYSTEM_IDENTIFIER;

test('disposable provider enforces private Storage access, operation recovery and session boundaries', {
  skip: configured ? false : 'LOCAL_NATIVE_STORAGE_NOT_EXECUTED', timeout: 90000,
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
    const email = `storage-${randomUUID()}@example.invalid`;
    const password = `Local-B2-${randomUUID()}`;
    const created = await request('/auth/v1/admin/users', { email, password, email_confirm: true }, service, service);
    assert.equal(created.status, 200);
    const body = await created.json();
    const id = (body.user ?? body).id;
    assert.match(id, /^[a-f0-9-]{36}$/);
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
  const call = (action, token, input) => edge('storage/' + action, token, input);
  const op = { operationId: randomUUID() };
  const upload = { ...op, sample: 'A', size: 4096 };
  const clean = { operationId: randomUUID() };
  const catalog = () => db.one(`SELECT count(*)::int AS n FROM storage.objects WHERE bucket_id='b2-synthetic'`, 'postgres');
  const grants = await db.one(`SELECT
    (SELECT NOT public AND file_size_limit=4096 AND versioning_status='DISABLED'
      FROM storage.buckets WHERE id='b2-synthetic') AS private_bucket,
    (SELECT count(*)=4 AND bool_and(relrowsecurity) FROM pg_class WHERE oid IN
      ('private_auth.local_storage_slots'::regclass,'private_auth.local_storage_operations'::regclass,
       'storage.objects'::regclass,'storage.buckets'::regclass)) AS rls,
    (SELECT NOT bool_or(has_table_privilege(r,t,p)) FROM
      unnest(ARRAY['anon','authenticated','service_role','b2_storage_broker','b2_storage_io','b2_resource_broker']) r,
      unnest(ARRAY['private_auth.local_storage_operations','private_auth.local_storage_slots']) t,
      unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','TRIGGER','REFERENCES']) p) AS tables_denied,
    (SELECT NOT bool_or(has_function_privilege(r,
      'private_auth.local_storage_step(uuid,uuid,text,uuid,integer,text)','EXECUTE')) FROM
      unnest(ARRAY['anon','authenticated','service_role','b2_storage_io','b2_resource_broker']) r) AS rpc_denied,
    (SELECT count(*)=0 FROM pg_proc p JOIN pg_namespace n ON p.pronamespace=n.oid
      WHERE n.nspname IN ('public','private_auth') AND p.prokind='f'
      AND has_function_privilege('b2_storage_broker',p.oid,'EXECUTE')
      AND p.oid<>'private_auth.local_storage_step(uuid,uuid,text,uuid,integer,text)'::regprocedure) AS no_extra_rpc,
    NOT has_table_privilege('b2_storage_io','storage.objects','UPDATE') AND
    pg_has_role('supabase_storage_admin','b2_storage_io','MEMBER') AND
    NOT has_schema_privilege('b2_storage_io','private_auth','USAGE') AND
    NOT has_table_privilege('b2_storage_broker','storage.objects','INSERT') AS scoped_io`, 'postgres');
  assert.deepEqual(grants, { private_bucket: true, rls: true, tables_denied: true, rpc_denied: true,
    no_extra_rpc: true, scoped_io: true });
  assert.equal((await catalog()).n, 0);
  await eligible(a, 'alpha');
  await eligible(b, 'bravo');
  async function denied(token) {
    for (const [action, body] of [['upload', upload], ['download', {}], ['operation', op], ['cleanup', clean]])
      assert.equal((await call(action, token, body)).status, 401, action);
  }
  await denied(incomplete.token);
  await denied(a.directToken);
  await denied(anon);
  // Simulate failure in the second DB transaction after a real object write.
  // The committed reservation remains. Remove only this test constraint.
  async function interrupt(action, input) {
    await db.exec('ALTER TABLE private_auth.local_storage_operations ADD CONSTRAINT b2_test_interrupt CHECK (NOT done) NOT VALID');
    try {
      assert.equal((await call(action, a.token, input)).status, 503);
      assert.equal((await call(action, a.token, input)).status, 202);
    } finally {
      await db.exec('ALTER TABLE private_auth.local_storage_operations DROP CONSTRAINT b2_test_interrupt');
    }
    const result = await call('operation', a.token, { operationId: input.operationId });
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { action, operationId: input.operationId, state: 'complete' });
  }
  await interrupt('upload', upload);
  assert.equal((await catalog()).n, 1);
  assert.equal((await call('upload', a.token, upload)).status, 200);
  assert.equal((await call('upload', a.token, { ...upload, size: 42 })).status, 401);
  assert.equal(await (await call('operation', b.token, op)).json(), null);
  assert.equal((await call('download', b.token)).status, 401);
  assert.equal((await call('cleanup', b.token, clean)).status, 401);
  const mapping = await db.one(`SELECT object_id::text AS key FROM private_auth.local_storage_slots
    WHERE user_id='${a.id}' AND phase='ready'`, 'postgres');
  assert.match(mapping.key, /^[0-9a-f-]{36}$/);
  assert.equal((await call('download', b.token, { object: mapping.key })).status, 401);
  for (const token of [anon, a.directToken, a.token, b.token]) {
    const direct = await request('/rest/v1/rpc/local_storage_step', {
      p_user_id: a.id, p_session_id: a.id, p_action: 'download', p_operation_id: null, p_sample: null, p_size: null,
    }, token, anon, { 'Content-Profile': 'private_auth', 'Accept-Profile': 'private_auth' });
    assert.ok([401, 403, 404].includes(direct.status), 'direct mapping RPC denied');
    const headers = { apikey: anon, Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' };
    for (const [method, path] of [['GET', 'authenticated/b2-synthetic/' + mapping.key],
      ['GET', 'public/b2-synthetic/' + mapping.key], ['DELETE', 'b2-synthetic/' + mapping.key],
      ['POST', 'b2-synthetic/' + randomUUID()]]) {
      const response = await fetch(origin + '/storage/v1/object/' + path, {
        method, headers, redirect: 'error', signal: AbortSignal.timeout(10000),
        body: method === 'POST' ? 'A' : undefined });
      assert.ok([400, 401, 403, 404].includes(response.status), 'direct object access denied: ' + method);
    }
    const sign = await request('/storage/v1/object/sign/b2-synthetic/' + mapping.key, { expiresIn: 60 }, token);
    assert.ok([400, 401, 403, 404].includes(sign.status), 'direct signing denied');
  }
  assert.equal((await catalog()).n, 1);
  const other = { operationId: randomUUID(), sample: 'B', size: 17 };
  assert.equal((await call('upload', b.token, other)).status, 200);
  const download = await call('download', a.token);
  assert.equal(download.status, 200);
  assert.match(download.headers.get('cache-control'), /no-store/);
  assert.ok((await download.text()) === 'A'.repeat(4096));
  assert.ok((await (await call('download', b.token)).text()) === 'B'.repeat(17));
  const revision = 'private_auth.local_native_authorization_revisions';
  for (const [table, column, value] of [[revision, 'restricted', true],
    ['private_auth.local_native_profiles', 'eligible', false]]) {
    await db.exec(`UPDATE ${table} SET ${column}=${value} WHERE user_id='${a.id}'`);
    await denied(a.token);
    await db.exec(`UPDATE ${table} SET ${column}=${!value} WHERE user_id='${a.id}'`);
  }
  await interrupt('cleanup', clean);
  assert.equal((await catalog()).n, 1);
  assert.equal((await call('cleanup', a.token, clean)).status, 200);
  assert.equal((await call('download', a.token)).status, 401);
  assert.ok((await (await call('download', b.token)).text()) === 'B'.repeat(17));
  assert.equal((await call('cleanup', b.token, { operationId: randomUUID() })).status, 200);
  assert.equal((await catalog()).n, 0);
  assert.equal((await db.one('SELECT count(*)::int AS n FROM private_auth.local_storage_slots', 'postgres')).n, 0);
  await db.exec(`UPDATE ${revision} SET revision=revision+1 WHERE user_id='${a.id}'`);
  await denied(a.token);
  const renewed = await edge('sign-in', anon, { email: a.email, password: a.password });
  assert.equal(renewed.status, 200);
  const fresh = (await renewed.json()).access_token;
  assert.equal((await call('operation', fresh, clean)).status, 200);
  await db.exec(`DELETE FROM private_auth.local_native_admissions WHERE user_id='${a.id}'`);
  await denied(fresh);
  assert.equal((await request('/auth/v1/logout?scope=local', {}, b.token)).status, 204);
  await denied(b.token);
});

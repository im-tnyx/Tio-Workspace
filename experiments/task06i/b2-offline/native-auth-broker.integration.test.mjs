// Opt in only on the disposable B2 stack with the broker fixture installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
  const directToken = (await direct.json()).access_token;
  assert.equal((await session(directToken)).status, 401, 'unadmitted provider session');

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

  const revoked = await request('/auth/v1/logout?scope=local', { token: admitted.access_token });
  assert.equal(revoked.status, 204, 'provider session revocation');
  assert.equal((await session(admitted.access_token)).status, 401, 'new check denies revoked session');

  const facts = await db.one(`SELECT
    (SELECT count(*)::int FROM private_auth.local_native_admissions WHERE user_id = '${userId}') AS admissions,
    (SELECT relrowsecurity FROM pg_class WHERE oid = 'private_auth.local_native_admissions'::regclass) AS rls,
    has_table_privilege('authenticated', 'private_auth.local_native_admissions', 'SELECT') AS client_read,
    has_function_privilege('authenticated', 'private_auth.admit_local_native_session(uuid,uuid)', 'EXECUTE') AS client_admit`, 'postgres');
  assert.deepEqual(facts, { admissions: 1, rls: true, client_read: false, client_admit: false });
  t.diagnostic(JSON.stringify({ directPassword: direct.status, brokerPassword: signIn.status,
    withoutAdmission: 401, withAdmission: 200, afterProviderRevocation: 401,
    privateRpc: privateRead.status, ...facts }));
});

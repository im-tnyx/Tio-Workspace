// Opt-in diagnostic for the disposable B2 Compose project. Never a migration.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPsqlTransport } from '../b2-offline/postgres-store.mjs';
import { localSupabaseUrl } from '../b2-offline/local-supabase/supabase/functions/_shared/supabase-admin.mjs';

const configured = process.env.B2_LOCAL_API_URL && process.env.B2_LOCAL_SERVICE_KEY &&
  process.env.B2_PSQL_COMMAND && process.env.B2_PSQL_ARGS_JSON && process.env.B2_EXPECTED_SYSTEM_IDENTIFIER;

test('unmodified Admin calls lack a distinct database authorization context',
  { skip: configured ? false : 'B2_PROVENANCE_NOT_EXECUTED' }, async t => {
    const origin = localSupabaseUrl(process.env.B2_LOCAL_API_URL);
    assert.equal(origin, 'http://127.0.0.1:55821');
    const args = JSON.parse(process.env.B2_PSQL_ARGS_JSON);
    assert.ok(args.includes('tio-06i-b2-local-db'), 'dedicated B2 database required');
    const db = createPsqlTransport({ command: process.env.B2_PSQL_COMMAND, args });
    const actual = await db.one('SELECT system_identifier::text AS id FROM pg_control_system()', 'postgres');
    assert.equal(actual.id, process.env.B2_EXPECTED_SYSTEM_IDENTIFIER);
    const admin = async (method, path, body, extraHeaders = {}) => {
      const response = await fetch(`${origin}/auth/v1/admin/users${path}`, {
        method, headers: { apikey: process.env.B2_LOCAL_SERVICE_KEY,
          Authorization: `Bearer ${process.env.B2_LOCAL_SERVICE_KEY}`,
          'Content-Type': 'application/json', ...extraHeaders },
        body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
      });
      assert.equal(response.status, 200);
      return response.json();
    };
    const created = await admin('POST', '', { email: `provenance-${randomUUID()}@example.invalid`,
      password: `synthetic-${randomUUID()}`, email_confirm: true });
    const id = (created.user ?? created).id;
    assert.match(id, /^[a-f0-9-]{36}$/);
    // Observe only context presence and non-secret operation markers. No hashes,
    // request headers, claims, keys or passwords are stored in diagnostic rows.
    await db.exec(`CREATE SCHEMA b2_provenance_probe;
      CREATE TABLE b2_provenance_probe.observations (
        tx bigint, phase text, db_role text, login_role text,
        has_claims boolean, has_headers boolean, has_operation_context boolean,
        operation_marker text);
      GRANT USAGE ON SCHEMA b2_provenance_probe TO supabase_auth_admin;
      GRANT INSERT ON b2_provenance_probe.observations TO supabase_auth_admin;
      CREATE FUNCTION b2_provenance_probe.observe() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE marker text;
      BEGIN
        SELECT raw_app_meta_data->>'b2_operation_id' INTO marker FROM auth.users WHERE id=NEW.id;
        INSERT INTO b2_provenance_probe.observations VALUES (
          txid_current(), TG_ARGV[0], current_user, session_user,
          coalesce(current_setting('request.jwt.claims', true), '') <> '',
          coalesce(current_setting('request.headers', true), '') <> '',
          coalesce(current_setting('b2.operation', true), '') <> '', marker);
        RETURN NEW;
      END $$;
      CREATE TRIGGER b2_provenance_immediate AFTER UPDATE OF encrypted_password ON auth.users
        FOR EACH ROW EXECUTE FUNCTION b2_provenance_probe.observe('immediate');
      CREATE CONSTRAINT TRIGGER b2_provenance_deferred AFTER UPDATE ON auth.users
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
        WHEN (OLD.encrypted_password IS DISTINCT FROM NEW.encrypted_password)
        EXECUTE FUNCTION b2_provenance_probe.observe('deferred');`);
    try {
      const operationId = randomUUID();
      await admin('PUT', `/${id}`, { password: `synthetic-${randomUUID()}`,
        app_metadata: { b2_operation_id: operationId } },
      { 'X-B2-Operation': randomUUID(), 'X-Request-ID': randomUUID() });
      // A competing privileged caller uses the same ordinary marker. This is a
      // controlled negative fixture, not an authorization grant.
      await admin('PUT', `/${id}`, { password: `synthetic-${randomUUID()}`,
        app_metadata: { b2_operation_id: operationId } });
      const facts = await db.one(`SELECT count(*)::int AS observations,
        count(DISTINCT tx)::int AS transactions,
        bool_and(db_role='supabase_auth_admin') AS shared_role,
        bool_and(login_role='supabase_auth_admin') AS shared_login,
        bool_and(NOT has_claims AND NOT has_headers AND NOT has_operation_context) AS no_request_context,
        count(*) FILTER (WHERE phase='deferred' AND operation_marker='${operationId}')::int AS same_final_marker
        FROM b2_provenance_probe.observations`, 'postgres');
      assert.deepEqual(facts, { observations: 4, transactions: 2, shared_role: true,
        shared_login: true, no_request_context: true, same_final_marker: 2 });
      t.diagnostic(JSON.stringify({ intendedAdminStatus: 200, competingAdminStatus: 200,
        ...facts, disposition: 'REJECTED',
        reason: 'No authenticated operation context distinguishes the two provider transactions' }));
    } finally {
      await db.exec(`DROP TRIGGER b2_provenance_immediate ON auth.users;
        DROP TRIGGER b2_provenance_deferred ON auth.users;
        DROP SCHEMA b2_provenance_probe CASCADE;`);
    }
  });

// Offline PostgreSQL adapter. Each psql invocation is an independent connection.
// The caller supplies an already-approved disposable local psql command/args.
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { FakeAuthAdmin } from './fake-providers.mjs';
import { Purpose } from './offline-auth.mjs';

const roles = new Set(['postgres', 'service_role', 'anon', 'authenticated', 'supabase_auth_admin']);
const quote = value => {
  if (value === null || value === undefined) return 'NULL';
  const text = String(value);
  if (text.includes('\0')) throw new Error('invalid_sql_value');
  return `'${text.replaceAll("'", "''")}'`;
};
const identity = email => email.trim().toLowerCase();
const idempotency = (...values) => createHash('sha256').update(values.join(':')).digest('hex');
const check = (condition, code) => { if (!condition) throw new Error(code); };

export function createPsqlTransport({ command, args, env = process.env, timeoutMs = 15_000 }) {
  check(typeof command === 'string' && command.length > 0 && Array.isArray(args), 'invalid_psql_command');
  const executable = basename(command).toLowerCase();
  let psqlArgs;
  if (executable === 'docker' || executable === 'docker.exe') {
    check(args[0] === 'exec' && args[1] === '-i' &&
      typeof args[2] === 'string' && args[2].length > 0 &&
      /^psql(?:\.exe)?$/i.test(args[3]), 'existing_container_exec_only');
    psqlArgs = args.slice(4);
  } else {
    check(executable === 'psql' || executable === 'psql.exe', 'psql_only');
    psqlArgs = args;
  }
  for (const flag of ['-X', '-q', '-t', '-A', '-w'])
    check(psqlArgs.includes(flag), 'missing_required_psql_flag');
  check(psqlArgs.some((value, index) =>
    (value === '-v' && psqlArgs[index + 1] === 'ON_ERROR_STOP=1') ||
    value === '--set=ON_ERROR_STOP=1'), 'missing_psql_error_stop');
  check(!psqlArgs.some(value => ['-c', '--command', '-f', '--file'].includes(value)),
    'psql_stdin_required');
  const invoke = script => new Promise((resolve, reject) => {
    const child = spawn(command, [...args, '-v', 'VERBOSITY=sqlstate'],
      { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', data => { stdout += data; });
    child.stderr.on('data', data => { stderr += data; });
    child.on('error', error => { clearTimeout(timer); reject(new Error(`psql_unavailable:${error.code ?? 'spawn'}`)); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) {
        // Surface only SQLSTATE; never expose SQL, OTPs, passwords or pepper.
        const state = stderr.match(/(?:ERROR|FATAL|PANIC):\s+([0-9A-Z]{5})\b/)?.[1] ?? 'UNKNOWN';
        reject(new Error(`psql_failed:${code}:${state}`));
      } else resolve(stdout.trim());
    });
    child.stdin.end(script);
  });
  const transaction = (sql, role) => {
    check(roles.has(role), 'invalid_database_role');
    return invoke(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL standard_conforming_strings = on;\n${sql}\n;\nCOMMIT;\n`);
  };
  return Object.freeze({
    async one(select, role = 'service_role') {
      const output = await transaction(`SELECT row_to_json(t) FROM (${select}) AS t LIMIT 1;`, role);
      const row = output.split(/\r?\n/).find(line => line.startsWith('{'));
      return row ? JSON.parse(row) : null;
    },
    exec(sql, role = 'postgres') { return transaction(sql, role); },
  });
}

export class PostgresChallengeStore {
  #leases = new Map();
  constructor(transport) { this.db = transport; }

  async lifecycle(email) {
    const row = await this.db.one(`SELECT * FROM private_auth.read_identity_lifecycle(${quote(identity(email))})`);
    if (!row) return undefined;
    const stage = row.lifecycle_stage === 'enrolled_password_complete' ? 'password_complete' : row.lifecycle_stage;
    return { email: identity(email), userId: row.user_id, stage };
  }
  async issue({ email, purpose, code, pepper }) {
    const row = await this.db.one(`SELECT * FROM private_auth.issue_otp_challenge(
      ${quote(identity(email))}, ${quote(purpose)}::private_auth.challenge_purpose,
      ${quote(code)}, ${quote(pepper)})`);
    return { accepted: row?.allowed === true, challengeId: row?.challenge_id, sendId: row?.send_id };
  }
  async recordDispatch(sendId, status) {
    if (!sendId) return;
    const row = await this.db.one(`SELECT private_auth.mark_email_dispatch(
      ${quote(sendId)}::uuid, ${quote(status)}) AS updated`);
    check(row?.updated === true, 'dispatch_state_conflict');
  }
  async verify({ email, purpose, code, pepper }) {
    const row = await this.db.one(`SELECT * FROM private_auth.verify_otp_challenge(
      NULL::uuid, ${quote(identity(email))}, ${quote(purpose)}::private_auth.challenge_purpose,
      ${quote(code)}, ${quote(pepper)})`);
    check(row?.status === 'verified', 'invalid_otp');
    return { grantId: row.provisioning_grant_id, purpose, userId: row.user_id };
  }
  async #grant(email, purpose, grantId) {
    const row = await this.db.one(`SELECT * FROM private_auth.resolve_provisioning_grant(
      ${quote(identity(email))}, ${quote(purpose)}::private_auth.challenge_purpose,
      ${quote(grantId)}::uuid)`);
    check(row?.challenge_id, 'invalid_grant');
    return row;
  }
  async reserveProvisional({ email, grantId }) {
    const key = identity(email);
    const grant = await this.#grant(key, Purpose.signup, grantId);
    const lease = randomUUID();
    const row = await this.db.one(`SELECT * FROM private_auth.reserve_provisional_creation(
      ${quote(grant.challenge_id)}::uuid, ${quote(grantId)}::uuid, ${quote(key)},
      ${quote(lease)}::uuid, ${quote(idempotency(key, grantId, 'create'))})`);
    check(row?.allowed === true, 'provisional_reservation_rejected');
    this.#leases.set(row.operation_id, { lease, token: 1 });
    return { id: row.operation_id, email: key, type: 'create_provisional_user', status: 'executing' };
  }
  async completeProvisional(id, userId) {
    const lease = this.#leases.get(id);
    check(lease, 'missing_operation_lease');
    const row = await this.db.one(`SELECT * FROM private_auth.complete_provisional_creation(
      ${quote(id)}::uuid, ${quote(lease.lease)}::uuid, ${quote(userId)}::uuid)`);
    check(row?.completed === true, 'provisional_completion_rejected');
    return { userId };
  }
  async claim({ email, purpose, grantId, operationType }) {
    const key = identity(email);
    const grant = await this.#grant(key, purpose, grantId);
    const lease = randomUUID();
    const row = await this.db.one(`SELECT * FROM private_auth.claim_admin_operation(
      ${quote(grant.challenge_id)}::uuid, ${quote(grantId)}::uuid, ${quote(key)},
      ${quote(grant.user_id)}::uuid, ${quote(operationType)}::private_auth.operation_type,
      ${quote(lease)}::uuid, ${quote(idempotency(key, grantId, operationType))})`);
    check(row?.claimed === true, 'password_operation_rejected');
    this.#leases.set(row.operation_id, { lease, token: row.fencing_token, targetUserId: row.target_user_id });
    return { id: row.operation_id, email: key, type: operationType,
      status: 'executing', targetUserId: row.target_user_id };
  }
  async begin(id) {
    check(this.#leases.has(id), 'missing_operation_lease');
  }
  async complete(id, userId) {
    const lease = this.#leases.get(id);
    check(lease, 'missing_operation_lease');
    check(lease.targetUserId === userId, 'operation_binding');
    const row = await this.db.one(`SELECT * FROM private_auth.finalize_password_operation(
      ${quote(id)}::uuid, ${quote(lease.lease)}::uuid, ${quote(lease.token)}::bigint,
      'completed')`);
    check(row?.completed === true, 'password_completion_rejected');
    return { completed: true, userId };
  }
  async quarantine(id) {
    const lease = this.#leases.get(id);
    if (!lease) return;
    const row = await this.db.one(`SELECT private_auth.quarantine_admin_operation(
      ${quote(id)}::uuid, ${quote(lease.lease)}::uuid,
      ${quote(lease.token)}::bigint) AS quarantined`);
    check(row?.quarantined === true, 'quarantine_failed');
  }
}

// Syncs the fake Admin's synthetic identity facts to the disposable fixture.
// No real password or provider credential enters PostgreSQL.
export class PostgresFakeAuthAdmin extends FakeAuthAdmin {
  constructor(transport) { super(); this.db = transport; }
  async createProvisional(input) {
    const id = await super.createProvisional(input);
    await this.db.exec(`INSERT INTO auth.users
      (id, email, encrypted_password, raw_app_meta_data)
      VALUES (${quote(id)}::uuid, ${quote(input.email)},
        ${quote('synthetic-provisional-hash:' + input.operationId)},
        jsonb_build_object('b2_provisional', true, 'b2_operation_id', ${quote(input.operationId)}))`);
    return id;
  }
  async enrollPassword(input) {
    const id = await super.enrollPassword(input);
    const updatedId = await this.db.exec(`UPDATE auth.users
      SET encrypted_password = ${quote('synthetic-local-hash:' + input.operationId)},
          email_confirmed_at = clock_timestamp(),
          raw_app_meta_data = jsonb_build_object('b2_provisional', false,
            'b2_operation_id', ${quote(input.operationId)})
      WHERE id = ${quote(id)}::uuid RETURNING id`, 'postgres');
    check(updatedId === id, 'synthetic_admin_identity_missing');
    return id;
  }
  async resetPassword(input) {
    const id = await super.resetPassword(input);
    const updatedId = await this.db.exec(`UPDATE auth.users
      SET encrypted_password = ${quote('synthetic-local-hash:' + input.operationId)},
          raw_app_meta_data = jsonb_build_object('b2_provisional', false,
            'b2_operation_id', ${quote(input.operationId)})
      WHERE id = ${quote(id)}::uuid RETURNING id`, 'postgres');
    check(updatedId === id, 'synthetic_admin_identity_missing');
    return id;
  }
}

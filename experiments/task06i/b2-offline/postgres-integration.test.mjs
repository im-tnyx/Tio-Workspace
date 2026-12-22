// Run only against an owner-approved disposable local PostgreSQL instance.
// Example transport: docker exec -i <approved-container> psql -X -q -t -A
// -v ON_ERROR_STOP=1 -U postgres -d postgres. This file never provisions Docker.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { OfflineAuthGateway, Purpose } from './offline-auth.mjs';
import { FakeMailTransport } from './fake-providers.mjs';
import { createLocalHandlers } from './handlers.mjs';
import { createPsqlTransport, PostgresChallengeStore, PostgresFakeAuthAdmin } from './postgres-store.mjs';

const command = process.env.B2_PSQL_COMMAND;
const args = process.env.B2_PSQL_ARGS_JSON && JSON.parse(process.env.B2_PSQL_ARGS_JSON);
const database = process.env.B2_EXPECTED_DATABASE;
const systemIdentifier = process.env.B2_EXPECTED_SYSTEM_IDENTIFIER;
const configured = command && Array.isArray(args) && database && systemIdentifier;
const freshEmail = label => `${label}-${randomUUID()}@example.invalid`;
const pepper = randomBytes(32).toString('hex');
const shuffled = values => {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
};
const distribution = samples => {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = fraction => Number(sorted[Math.ceil(fraction * sorted.length) - 1].toFixed(2));
  return { n: sorted.length, min: at(1 / sorted.length), p50: at(0.5), p95: at(0.95), max: at(1) };
};

test('offline PostgreSQL integration against approved disposable database',
  { skip: configured ? false : 'POSTGRES_NOT_EXECUTED: approved disposable database not configured' },
  async t => {
    const db = createPsqlTransport({ command, args });
    const identity = await db.one(`SELECT current_database() AS database,
      current_user AS role, system_identifier::text AS system_identifier
      FROM pg_control_system()`, 'postgres');
    assert.equal(identity.database, database);
    assert.equal(identity.role, 'postgres');
    assert.equal(identity.system_identifier, systemIdentifier);

    const setup = () => {
      const store = new PostgresChallengeStore(db);
      const admin = new PostgresFakeAuthAdmin(db);
      const mail = new FakeMailTransport();
      const handlers = createLocalHandlers(new OfflineAuthGateway({
        store, admin, mail, pepper, code: () => '123456',
      }));
      return { store, admin, mail, handlers };
    };

    await t.test('signup and recovery use PostgreSQL RPCs with same identity', async () => {
      const { handlers, mail, admin, store } = setup();
      const email = freshEmail('flow');
      assert.equal((await handlers.requestSignupOtp({ email })).status, 200);
      const grant = await handlers.verifySignupOtp({ email, code: mail.latest().code });
      assert.equal(grant.status, 200);
      assert.equal((await handlers.verifySignupOtp({ email, code: mail.latest().code })).status, 400);
      const signup = await handlers.enrollPassword({ email, grantId: grant.body.grantId,
        password: 'synthetic-signup-password-123' });
      assert.equal(signup.status, 200);
      assert.equal((await handlers.enrollPassword({ email, grantId: grant.body.grantId,
        password: 'synthetic-signup-password-456' })).status, 400);
      assert.equal((await store.lifecycle(email)).stage, 'password_complete');
      assert.equal(admin.verifyFakePassword(email, 'synthetic-signup-password-123'), true);
      const userId = signup.body.userId;
      const sessionId = admin.addFakeSession(userId);

      // Advance only the synthetic send log; database clock remains authoritative.
      await db.exec(`UPDATE private_auth.email_send_log SET created_at = clock_timestamp() - INTERVAL '61 seconds'
        WHERE normalized_email = '${email}'`);
      assert.equal((await handlers.requestRecoveryOtp({ email })).status, 200);
      const recoveryGrant = await handlers.verifyRecoveryOtp({ email, code: mail.latest().code });
      assert.equal(recoveryGrant.status, 200);
      assert.equal((await handlers.resetPassword({ email, grantId: recoveryGrant.body.grantId,
        password: 'synthetic-recovery-password-456' })).body.userId, userId);
      assert.equal(admin.verifyFakePassword(email, 'synthetic-signup-password-123'), false);
      assert.equal(admin.verifyFakePassword(email, 'synthetic-recovery-password-456'), true);
      assert.equal(admin.hasFakeSession(userId, sessionId), false);
    });

    await t.test('ten independent connections redeem OTP once', async () => {
      const { handlers, mail } = setup();
      const email = freshEmail('race');
      await handlers.requestSignupOtp({ email });
      const results = await Promise.all(Array.from({ length: 10 }, () =>
        db.one(`SELECT * FROM private_auth.verify_otp_challenge(
          NULL::uuid, '${email}', 'signup_initial_password'::private_auth.challenge_purpose,
          '${mail.latest().code}', '${pepper}')`)));
      const reasons = results.reduce((counts, row) => {
        counts[row.status] = (counts[row.status] ?? 0) + 1;
        return counts;
      }, {});
      assert.deepEqual(reasons, { verified: 1, challenge_not_found: 9 });
      const state = await db.one(`SELECT count(*) AS challenges,
        count(*) FILTER (WHERE status = 'pending_provisioning' AND
          provisioning_grant_id IS NOT NULL AND verified_at IS NOT NULL) AS issued_grants,
        count(DISTINCT provisioning_grant_id) AS distinct_grants
        FROM private_auth.auth_challenges WHERE normalized_email = '${email}'`, 'postgres');
      assert.equal(Number(state.challenges), 1);
      assert.equal(Number(state.issued_grants), 1);
      assert.equal(Number(state.distinct_grants), 1);
      assert.deepEqual(await handlers.verifySignupOtp({ email, code: mail.latest().code }),
        { status: 400, body: { error: 'request_rejected' } });
      t.diagnostic(JSON.stringify({ independentConnections: 10, internalReasons: reasons,
        finalChallenges: Number(state.challenges), finalDistinctGrants: Number(state.distinct_grants) }));
    });

    await t.test('provider provisional hash is fenced before password enrollment', async () => {
      const { handlers, mail, store, admin } = setup();
      const email = freshEmail('provisional-fence');
      await handlers.requestSignupOtp({ email });
      const verified = await handlers.verifySignupOtp({ email, code: mail.latest().code });
      const creation = await store.reserveProvisional({ email, grantId: verified.body.grantId });
      const userId = await admin.createProvisional({ email, operationId: creation.id });
      await store.completeProvisional(creation.id, userId);
      const bound = await db.one(`SELECT l.lifecycle_stage::text AS stage,
        l.provisional_password_digest = encode(sha256(convert_to(u.encrypted_password, 'UTF8')), 'hex') AS hash_bound,
        u.email_confirmed_at IS NULL AS unconfirmed
        FROM private_auth.identity_lifecycle l JOIN auth.users u ON u.id = l.user_id
        WHERE l.user_id = '${userId}'::uuid`, 'postgres');
      assert.deepEqual(bound, { stage: 'provisional_created', hash_bound: true, unconfirmed: true });
      await db.exec(`UPDATE auth.users SET encrypted_password = 'synthetic-untrusted-change'
        WHERE id = '${userId}'::uuid`, 'postgres');
      assert.deepEqual(await handlers.enrollPassword({ email, grantId: verified.body.grantId,
        password: 'synthetic-approved-password-123' }),
      { status: 400, body: { error: 'request_rejected' } });
      const final = await db.one(`SELECT l.lifecycle_stage::text AS stage,
        (SELECT count(*)::int FROM private_auth.admin_operation_ledger
         WHERE normalized_email = '${email}' AND operation_type = 'enroll_initial_password'
           AND status = 'completed') AS completed_enrollments
        FROM private_auth.identity_lifecycle l WHERE l.user_id = '${userId}'::uuid`, 'postgres');
      assert.deepEqual(final, { stage: 'quarantined_indeterminate', completed_enrollments: 0 });
    });

    await t.test('fifth wrong attempt persists identity cooldown across resend', async () => {
      const { handlers, mail } = setup();
      const email = freshEmail('cooldown');
      await handlers.requestSignupOtp({ email });
      const wrongCode = mail.latest().code === '000000' ? '999999' : '000000';
      for (let i = 0; i < 4; i++)
        assert.equal((await handlers.verifySignupOtp({ email, code: wrongCode })).status, 400);
      await db.exec(`UPDATE private_auth.email_send_log SET created_at = clock_timestamp() - INTERVAL '61 seconds'
        WHERE normalized_email = '${email}'`);
      await handlers.requestSignupOtp({ email });
      assert.equal(mail.messages.length, 2);
      const secondWrongCode = mail.latest().code === '000000' ? '999999' : '000000';
      assert.equal((await handlers.verifySignupOtp({ email, code: secondWrongCode })).status, 400);
      assert.equal((await handlers.verifySignupOtp({ email, code: mail.latest().code })).status, 400);
      const row = await db.one(`SELECT consecutive_failed_attempts, cooldown_until > clock_timestamp() AS active
        FROM private_auth.challenge_cooldown_ledger
        WHERE normalized_email = '${email}' AND purpose = 'signup_initial_password'`, 'postgres');
      assert.equal(row.consecutive_failed_attempts, 5);
      assert.equal(row.active, true);
    });

    await t.test('expiry, resend and purpose boundaries are database enforced', async () => {
      const { handlers, mail } = setup();
      const email = freshEmail('boundary');
      await handlers.requestSignupOtp({ email });
      await handlers.requestSignupOtp({ email });
      assert.equal(mail.messages.length, 1);
      assert.equal((await handlers.verifyRecoveryOtp({ email, code: mail.latest().code })).status, 400);
      await db.exec(`UPDATE private_auth.auth_challenges SET expires_at = clock_timestamp()
        WHERE normalized_email = '${email}'`);
      assert.equal((await handlers.verifySignupOtp({ email, code: mail.latest().code })).status, 400);
    });

    await t.test('wrong identity and grant expiry reject password mutation', async () => {
      const { handlers, mail, admin } = setup();
      const email = freshEmail('wrong-id');
      await handlers.requestSignupOtp({ email });
      const grant = await handlers.verifySignupOtp({ email, code: mail.latest().code });
      assert.equal((await handlers.enrollPassword({ email: freshEmail('other'),
        grantId: grant.body.grantId, password: 'synthetic-password-123' })).status, 400);
      await db.exec(`UPDATE private_auth.auth_challenges SET grant_expires_at = clock_timestamp()
        WHERE normalized_email = '${email}'`);
      assert.equal((await handlers.enrollPassword({ email, grantId: grant.body.grantId,
        password: 'synthetic-password-123' })).status, 400);
      assert.equal(admin.getByEmail(email), undefined);
    });

    await t.test('rollback leaves no reserved send or issued challenge', async () => {
      const email = freshEmail('rollback');
      await assert.rejects(db.exec(`SELECT * FROM private_auth.issue_otp_challenge(
        '${email}', 'signup_initial_password', '123456', '${pepper}'); SELECT 1 / 0;`),
      /psql_failed:3:22012/);
      const row = await db.one(`SELECT
        (SELECT count(*) FROM private_auth.auth_challenges WHERE normalized_email = '${email}') AS challenges,
        (SELECT count(*) FROM private_auth.email_send_log WHERE normalized_email = '${email}') AS sends,
        (SELECT count(*) FROM private_auth.challenge_cooldown_ledger WHERE normalized_email = '${email}') AS cooldowns,
        (SELECT count(*) FROM private_auth.admin_operation_ledger WHERE normalized_email = '${email}') AS operations,
        (SELECT count(*) FROM private_auth.identity_lifecycle WHERE normalized_email = '${email}') AS lifecycles,
        (SELECT count(*) FROM auth.users WHERE email = '${email}') AS users`, 'postgres');
      for (const count of Object.values(row)) assert.equal(Number(count), 0);
      t.diagnostic(JSON.stringify({ rollbackSqlstate: '22012', independentReadback: row }));
    });

    await t.test('uncertain Admin creation is durably quarantined', async () => {
      const { handlers, mail, admin } = setup();
      const email = freshEmail('quarantine');
      await handlers.requestSignupOtp({ email });
      const grant = await handlers.verifySignupOtp({ email, code: mail.latest().code });
      admin.failAfterMutation = true;
      assert.equal((await handlers.enrollPassword({ email, grantId: grant.body.grantId,
        password: 'synthetic-password-123' })).status, 400);
      const row = await db.one(`SELECT status FROM private_auth.admin_operation_ledger
        WHERE normalized_email = '${email}' ORDER BY created_at DESC LIMIT 1`, 'postgres');
      assert.equal(row.status, 'quarantined_indeterminate');
    });

    await t.test('active creation lease fences a second grant', async () => {
      const { handlers, mail, store } = setup();
      const email = freshEmail('fence');
      await handlers.requestSignupOtp({ email });
      const firstGrant = await handlers.verifySignupOtp({ email, code: mail.latest().code });
      const active = await store.reserveProvisional({ email, grantId: firstGrant.body.grantId });
      await assert.rejects(store.reserveProvisional({ email, grantId: firstGrant.body.grantId }));
      const wrongLease = await db.one(`SELECT * FROM private_auth.complete_provisional_creation(
        '${active.id}'::uuid, '${randomUUID()}'::uuid, '${randomUUID()}'::uuid)`);
      assert.equal(wrongLease.completed, false);
      const wrongFence = await db.one(`SELECT private_auth.quarantine_admin_operation(
        '${active.id}'::uuid, '${randomUUID()}'::uuid, 999::bigint) AS quarantined`);
      assert.equal(wrongFence.quarantined, false);
      await db.exec(`UPDATE private_auth.email_send_log SET created_at = clock_timestamp() - INTERVAL '61 seconds'
        WHERE normalized_email = '${email}'`);
      await handlers.requestSignupOtp({ email });
      const secondGrant = await handlers.verifySignupOtp({ email, code: mail.latest().code });
      await assert.rejects(store.reserveProvisional({ email, grantId: secondGrant.body.grantId }));
      await store.quarantine(active.id);
      const row = await db.one(`SELECT status FROM private_auth.admin_operation_ledger
        WHERE operation_id = '${active.id}'::uuid`, 'postgres');
      assert.equal(row.status, 'quarantined_indeterminate');
    });

    await t.test('expired worker lease is quarantined without the worker process', async () => {
      const { handlers, mail, store } = setup();
      const email = freshEmail('interrupted');
      await handlers.requestSignupOtp({ email });
      const grant = await handlers.verifySignupOtp({ email, code: mail.latest().code });
      const operation = await store.reserveProvisional({ email, grantId: grant.body.grantId });
      await db.exec(`UPDATE private_auth.admin_operation_ledger
        SET lease_expires_at = clock_timestamp() - INTERVAL '1 second'
        WHERE operation_id = '${operation.id}'::uuid`);
      const quarantined = await db.one(`SELECT private_auth.quarantine_expired_admin_operation(
        '${operation.id}'::uuid) AS quarantined`);
      assert.equal(quarantined.quarantined, true);
      const replay = await db.one(`SELECT private_auth.quarantine_expired_admin_operation(
        '${operation.id}'::uuid) AS quarantined`);
      assert.equal(replay.quarantined, false);
      const row = await db.one(`SELECT status FROM private_auth.admin_operation_ledger
        WHERE operation_id = '${operation.id}'::uuid`, 'postgres');
      assert.equal(row.status, 'quarantined_indeterminate');
      assert.equal((await handlers.enrollPassword({ email, grantId: grant.body.grantId,
        password: 'synthetic-password-123' })).status, 400);
    });

    await t.test('RLS and grants deny non-privileged roles', async () => {
      const status = await db.one(`SELECT
        count(*) AS table_count,
        bool_and(c.relrowsecurity) AS rls_enabled,
        bool_and(NOT has_table_privilege('anon', c.oid, 'SELECT')) AS anon_denied,
        bool_and(NOT has_table_privilege('authenticated', c.oid, 'SELECT')) AS authenticated_denied
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'private_auth' AND c.relkind = 'r'`, 'postgres');
      assert.equal(Number(status.table_count), 5);
      assert.equal(status.rls_enabled, true);
      assert.equal(status.anon_denied, true);
      assert.equal(status.authenticated_denied, true);
      const comparatorGrant = await db.one(`SELECT
        has_function_privilege('anon',
          'private_auth.fixed_length_digest_equal(bytea,bytea)', 'EXECUTE') AS anon_execute,
        has_function_privilege('authenticated',
          'private_auth.fixed_length_digest_equal(bytea,bytea)', 'EXECUTE') AS authenticated_execute`, 'postgres');
      assert.equal(comparatorGrant.anon_execute, false);
      assert.equal(comparatorGrant.authenticated_execute, false);
      await assert.rejects(db.one('SELECT count(*) FROM private_auth.auth_challenges', 'anon'));
      await assert.rejects(db.one('SELECT count(*) FROM private_auth.auth_challenges', 'authenticated'));
      await assert.rejects(db.one(`SELECT * FROM private_auth.issue_otp_challenge(
        '${freshEmail('forbidden')}', 'signup_initial_password', '123456', '${pepper}')`, 'anon'));
      await assert.rejects(db.one(`WITH changed AS (UPDATE auth.users SET encrypted_password = 'forged'
        RETURNING id) SELECT id FROM changed`, 'authenticated'));
    });

    await t.test('randomized OTP request timing across eligibility paths', async () => {
      // Predeclared local criterion: within each purpose, median gap <=125 ms
      // and p95 gap <=250 ms after warm-up. This detects gross local oracles;
      // it does not prove equal timing on hosted Edge Functions or real mail.
      const warmupPerPath = 3;
      const measuredPerPath = 20;
      const admin = new PostgresFakeAuthAdmin(db);
      const mail = new FakeMailTransport();
      const handlers = createLocalHandlers(new OfflineAuthGateway({
        store: new PostgresChallengeStore(db), admin, mail, pepper,
        code: () => '123456',
      }));
      const jobs = [];
      for (let i = 0; i < warmupPerPath + measuredPerPath; i++) {
        const existing = freshEmail('timing-existing');
        const userId = await admin.createProvisional({ email: existing, operationId: randomUUID() });
        await admin.enrollPassword({ userId, email: existing, password: 'synthetic-timing-password-123',
          operationId: randomUUID() });
        await db.exec(`INSERT INTO private_auth.identity_lifecycle
          (user_id, normalized_email, lifecycle_stage, enrolled_at)
          VALUES ('${userId}'::uuid, '${existing}', 'enrolled_password_complete', clock_timestamp())`);
        const warmup = i < warmupPerPath;
        jobs.push({ label: 'signup_eligible', email: freshEmail('timing-new'), warmup,
          request: handlers.requestSignupOtp });
        jobs.push({ label: 'signup_ineligible', email: existing, warmup,
          request: handlers.requestSignupOtp });
        jobs.push({ label: 'recovery_eligible', email: existing, warmup,
          request: handlers.requestRecoveryOtp });
        jobs.push({ label: 'recovery_ineligible', email: freshEmail('timing-unknown'), warmup,
          request: handlers.requestRecoveryOtp });
      }
      const samples = Object.fromEntries(['signup_eligible', 'signup_ineligible',
        'recovery_eligible', 'recovery_ineligible'].map(label => [label, []]));
      for (const job of [...shuffled(jobs.filter(item => item.warmup)),
        ...shuffled(jobs.filter(item => !item.warmup))]) {
        const started = performance.now();
        const response = await job.request({ email: job.email });
        const elapsed = performance.now() - started;
        assert.deepEqual(response, { status: 200,
          body: { success: true, message: 'If eligible, an email has been sent' } });
        if (!job.warmup) samples[job.label].push(elapsed);
      }
      const stats = Object.fromEntries(Object.entries(samples)
        .map(([label, values]) => [label, distribution(values)]));
      for (const purpose of ['signup', 'recovery']) {
        const eligible = stats[`${purpose}_eligible`];
        const ineligible = stats[`${purpose}_ineligible`];
        assert.ok(Math.abs(eligible.p50 - ineligible.p50) <= 125,
          `${purpose}_median_timing_gap`);
        assert.ok(Math.abs(eligible.p95 - ineligible.p95) <= 250,
          `${purpose}_p95_timing_gap`);
      }
      t.diagnostic(JSON.stringify({ warmupPerPath, measuredPerPath,
        criteriaMs: { medianGap: 125, p95Gap: 250 }, distributionsMs: stats }));
    });

    await t.test('randomized SQL digest comparison timing', async () => {
      // Predeclared gross-difference criterion for fixed 32-byte inputs.
      // Process launch and PostgreSQL scheduling dominate these observations.
      const samplesPerClass = 20;
      const warmupPerClass = 3;
      const left = '11'.repeat(32);
      const cases = {
        equal: left,
        first: '12' + '11'.repeat(31),
        middle: '11'.repeat(16) + '12' + '11'.repeat(15),
        last: '11'.repeat(31) + '12',
      };
      const jobs = Object.entries(cases).flatMap(([label, right]) =>
        Array.from({ length: warmupPerClass + samplesPerClass }, (_, i) =>
          ({ label, right, warmup: i < warmupPerClass })));
      const samples = Object.fromEntries(Object.keys(cases).map(label => [label, []]));
      for (const job of [...shuffled(jobs.filter(item => item.warmup)),
        ...shuffled(jobs.filter(item => !item.warmup))]) {
        const started = performance.now();
        const row = await db.one(`SELECT count(*) FILTER (WHERE
          private_auth.fixed_length_digest_equal(decode('${left}','hex'),
            decode('${job.right}','hex'))) AS matches FROM generate_series(1, 2000)`, 'postgres');
        const elapsed = performance.now() - started;
        assert.equal(Number(row.matches), job.label === 'equal' ? 2000 : 0);
        if (!job.warmup) samples[job.label].push(elapsed);
      }
      const stats = Object.fromEntries(Object.entries(samples)
        .map(([label, values]) => [label, distribution(values)]));
      const medians = Object.values(stats).map(value => value.p50);
      const p95s = Object.values(stats).map(value => value.p95);
      assert.ok(Math.max(...medians) / Math.min(...medians) <= 1.5,
        'digest_median_ratio');
      assert.ok(Math.max(...p95s) / Math.min(...p95s) <= 2,
        'digest_p95_ratio');
      t.diagnostic(JSON.stringify({ warmupPerClass, samplesPerClass,
        callsPerSample: 2000, criteria: { medianRatio: 1.5, p95Ratio: 2 },
        distributionsMs: stats }));
    });
  });

// Run only against the dedicated, verified Task 06I-B2 local Supabase stack.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPsqlTransport } from './postgres-store.mjs';
import { OfflineAuthGateway } from './offline-auth.mjs';
import { createLocalHandlers } from './handlers.mjs';
import { LocalSupabaseAuthAdmin, localSupabaseUrl } from './local-supabase/supabase/functions/_shared/supabase-admin.mjs';
import { LocalSupabaseRpcStore } from './local-supabase/supabase/functions/_shared/supabase-rpc-store.mjs';

const settings = {
  url: process.env.B2_LOCAL_API_URL,
  anonKey: process.env.B2_LOCAL_ANON_KEY,
  serviceKey: process.env.B2_LOCAL_SERVICE_KEY,
  testCode: process.env.B2_LOCAL_TEST_OTP,
  pepper: process.env.B2_OTP_PEPPER,
  psqlCommand: process.env.B2_PSQL_COMMAND,
  psqlArgs: process.env.B2_PSQL_ARGS_JSON && JSON.parse(process.env.B2_PSQL_ARGS_JSON),
  systemIdentifier: process.env.B2_EXPECTED_SYSTEM_IDENTIFIER,
};
const configured = settings.url && settings.anonKey && settings.serviceKey &&
  /^[0-9]{6}$/.test(settings.testCode ?? '') && settings.pepper &&
  settings.psqlCommand && Array.isArray(settings.psqlArgs) && settings.systemIdentifier;
const email = label => `${label}-${randomUUID()}@example.invalid`;
const quote = value => `'${String(value).replaceAll("'", "''")}'`;
const mailOrigin = 'http://127.0.0.1:55824';

async function latestMailId(address) {
  const url = new URL('/api/v1/messages', mailOrigin);
  url.searchParams.set('query', `to:"${address}"`);
  url.searchParams.set('limit', '1');
  const response = await fetch(url, { cache: 'no-store' });
  assert.equal(response.status, 200, 'local Mailpit API unavailable');
  const messages = (await response.json()).messages;
  assert.ok(Array.isArray(messages), 'local Mailpit response malformed');
  return messages[0]?.ID ?? null;
}

async function nativeMailExchange(origin, address, previousId, expectedType) {
  let messageId;
  for (let attempt = 0; attempt < 20; attempt++) {
    messageId = await latestMailId(address);
    if (messageId && messageId !== previousId) break;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.ok(messageId && messageId !== previousId, 'fresh native Auth email was not captured');
  const message = await fetch(`${mailOrigin}/view/${encodeURIComponent(messageId)}.txt`,
    { cache: 'no-store' });
  assert.equal(message.status, 200, 'new native Auth email has no text body');
  const body = await message.text();
  const match = body.match(/https?:\/\/[^\s<>"']+/);
  assert.ok(match, 'native Auth email contains no verification URL');
  const link = new URL(match[0].replaceAll('&amp;', '&').replace(/[.,)]$/, ''));
  assert.equal(link.origin, origin);
  assert.equal(link.pathname, '/auth/v1/verify');
  assert.equal(link.searchParams.get('type'), expectedType, 'native Auth link purpose mismatch');
  const response = await fetch(link, { redirect: 'manual' });
  const location = response.headers.get('location') ?? '';
  const responseBody = await response.text();
  const tokenIssued = /(?:access_token|refresh_token)=/.test(location) ||
    /"(?:access_token|refresh_token)"\s*:/.test(responseBody) ||
    /(?:access_token|refresh_token)=/.test(response.headers.get('set-cookie') ?? '');
  const denied = response.status >= 400 ||
    (response.status >= 300 && response.status < 400 && /(?:[?#&])error(?:_code|_description)?=/.test(location));
  return { status: response.status, tokenIssued, denied };
}

test('local Supabase Auth, Edge and private RPC integration',
  { skip: configured ? false : 'LOCAL_SUPABASE_NOT_EXECUTED' }, async t => {
    const origin = localSupabaseUrl(settings.url);
    const db = createPsqlTransport({ command: settings.psqlCommand, args: settings.psqlArgs });
    const actual = await db.one('SELECT system_identifier::text AS id FROM pg_control_system()', 'postgres');
    assert.equal(actual.id, settings.systemIdentifier);
    const api = async (path, body, bearer = settings.anonKey) => {
      const response = await fetch(`${origin}${path}`, {
        method: 'POST',
        headers: { apikey: settings.anonKey, Authorization: `Bearer ${bearer}`,
          'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const text = await response.text();
      let parsed = null;
      if (text) {
        try { parsed = JSON.parse(text); }
        catch { parsed = null; }
      }
      return { status: response.status, body: parsed };
    };
    const edge = (path, body) => api(`/functions/v1/b2-auth${path}`, body);
    const signIn = (address, password) => api('/auth/v1/token?grant_type=password',
      { email: address, password });

    await t.test('Edge signup, password sign-in, recovery and identity continuity', async () => {
      const address = email('provider-flow');
      const initialPassword = `B2-local-initial-${randomUUID()}`;
      const replacementPassword = `B2-local-recovery-${randomUUID()}`;
      assert.equal((await edge('/signup/request', { email: address })).status, 200);
      const wrongPurpose = await edge('/recovery/verify', { email: address, code: settings.testCode });
      assert.equal(wrongPurpose.status, 400);
      const verified = await edge('/signup/verify', { email: address, code: settings.testCode });
      assert.equal(verified.status, 200);
      const enrolled = await edge('/signup/enroll', {
        email: address, grantId: verified.body.grantId, password: initialPassword,
      });
      assert.equal(enrolled.status, 200);
      assert.equal(enrolled.body.completed, true);
      const userId = enrolled.body.userId;
      const firstSignIn = await signIn(address, initialPassword);
      assert.equal(firstSignIn.status, 200);
      assert.equal(firstSignIn.body.user.id, userId);
      assert.ok(firstSignIn.body.access_token && firstSignIn.body.refresh_token);
      const identity = await db.one(`SELECT l.lifecycle_stage::text AS stage,
        l.provisional_password_digest IS NULL AS provisional_digest_cleared,
        u.email_confirmed_at IS NOT NULL AS confirmed,
        u.raw_app_meta_data ->> 'b2_provisional' = 'false' AS no_longer_provisional
        FROM private_auth.identity_lifecycle l JOIN auth.users u ON u.id = l.user_id
        WHERE l.normalized_email = ${quote(address)}`, 'postgres');
      assert.deepEqual(identity, { stage: 'enrolled_password_complete',
        provisional_digest_cleared: true, confirmed: true, no_longer_provisional: true });

      // The database enforces a 60-second send interval across signup and
      // recovery for the same identity. Wait for the real clock boundary here.
      await new Promise(resolve => setTimeout(resolve, 61_000));
      assert.equal((await edge('/recovery/request', { email: address })).status, 200);
      const recovery = await edge('/recovery/verify', { email: address, code: settings.testCode });
      assert.equal(recovery.status, 200);
      assert.equal((await edge('/signup/enroll', { email: address,
        grantId: recovery.body.grantId, password: replacementPassword })).status, 400);
      const reset = await edge('/recovery/reset', {
        email: address, grantId: recovery.body.grantId, password: replacementPassword,
      });
      assert.equal(reset.status, 200);
      assert.deepEqual(reset.body, { completed: true, userId });
      const remaining = await db.one(`SELECT count(*)::int AS sessions FROM auth.sessions
        WHERE user_id = ${quote(userId)}::uuid`, 'postgres');
      assert.equal(remaining.sessions, 0, 'reset must clear prior sessions before explicit sign-in');
      assert.equal((await edge('/recovery/reset', {
        email: address, grantId: recovery.body.grantId, password: replacementPassword,
      })).status, 400);
      const oldPassword = await signIn(address, initialPassword);
      assert.equal(oldPassword.status, 400);
      assert.equal(oldPassword.body?.error_code, 'invalid_credentials');
      const secondSignIn = await signIn(address, replacementPassword);
      assert.equal(secondSignIn.status, 200);
      assert.equal(secondSignIn.body.user.id, userId);

      const oldToken = firstSignIn.body.access_token;
      const { exp, iat, sub } = JSON.parse(Buffer.from(oldToken.split('.')[1], 'base64url').toString());
      assert.equal(sub, userId);
      assert.ok(exp > iat && exp - iat <= 300, 'provider must issue short-lived access tokens');
      const authUser = token => fetch(`${origin}/auth/v1/user`, { headers: {
        apikey: settings.anonKey, Authorization: `Bearer ${token}`,
      } });
      assert.equal((await authUser(secondSignIn.body.access_token)).status, 200);
      const oldAccess = await authUser(oldToken);
      assert.equal(oldAccess.status, 403);
      assert.equal((await oldAccess.json()).error_code, 'session_not_found');
      assert.ok(exp > Date.now() / 1000, 'old access token must still be unexpired at observation');
      const oldRefresh = await api('/auth/v1/token?grant_type=refresh_token',
        { refresh_token: firstSignIn.body.refresh_token });
      assert.equal(oldRefresh.status, 400);
      assert.ok(['refresh_token_not_found', 'session_not_found'].includes(oldRefresh.body?.error_code),
        'refresh denial must identify the revoked token or session');
    });

    await t.test('native direct signup and password mutation cannot bypass OTP policy', async () => {
      const address = email('provider-bypass');
      const password = `B2-local-bypass-${randomUUID()}`;
      const signup = await api('/auth/v1/signup', { email: address, password });
      assert.ok(signup.status < 200 || signup.status >= 300);
      const rejectedSignup = await db.one(`SELECT count(*)::int AS users FROM auth.users
        WHERE email = ${quote(address)}`, 'postgres');
      assert.equal(rejectedSignup.users, 0, 'rejected native signup still created an identity');
      const account = email('provider-owner');
      assert.equal((await edge('/signup/request', { email: account })).status, 200);
      const grant = await edge('/signup/verify', { email: account, code: settings.testCode });
      assert.equal(grant.status, 200);
      assert.equal((await edge('/signup/enroll', { email: account,
        grantId: grant.body.grantId, password })).status, 200);
      const session = await signIn(account, password);
      assert.equal(session.status, 200);
      const attemptedPassword = `B2-local-direct-${randomUUID()}`;
      const direct = await fetch(`${origin}/auth/v1/user`, {
        method: 'PUT',
        headers: { apikey: settings.anonKey,
          Authorization: `Bearer ${session.body.access_token}`,
          'Content-Type': 'application/json' },
        body: JSON.stringify({ password: attemptedPassword }),
      });
      t.diagnostic(JSON.stringify({ nativeSignupStatus: signup.status,
        directPasswordUpdateStatus: direct.status }));
      assert.ok(direct.status < 200 || direct.status >= 300,
        'native client password mutation bypassed OTP');
      const attemptedSignIn = await signIn(account, attemptedPassword);
      assert.ok(attemptedSignIn.status < 200 || attemptedSignIn.status >= 300,
        'rejected native mutation still changed password');
      assert.equal((await signIn(account, password)).status, 200,
        'rejected native mutation invalidated the original password');

      const priorOtpMail = await latestMailId(account);
      const nativeOtp = await api('/auth/v1/otp', { email: account, create_user: false });
      let otpExchange = { status: nativeOtp.status, tokenIssued: false, denied: true };
      if (nativeOtp.status >= 200 && nativeOtp.status < 300)
        otpExchange = await nativeMailExchange(origin, account, priorOtpMail, 'magiclink');
      assert.equal(otpExchange.tokenIssued, false, 'native email OTP issued a session');
      assert.equal(otpExchange.denied, true, 'native email OTP exchange was not denied');
      const priorRecoveryMail = await latestMailId(account);
      const nativeRecovery = await api('/auth/v1/recover', { email: account });
      let recoveryExchange = { status: nativeRecovery.status, tokenIssued: false, denied: true };
      if (nativeRecovery.status >= 200 && nativeRecovery.status < 300)
        recoveryExchange = await nativeMailExchange(origin, account, priorRecoveryMail, 'recovery');
      assert.equal(recoveryExchange.tokenIssued, false, 'native recovery link issued a session');
      assert.equal(recoveryExchange.denied, true, 'native recovery exchange was not denied');
      const rpcArgs = { p_challenge_id: null, p_normalized_email: account,
        p_purpose: 'signup_initial_password', p_raw_code: settings.testCode,
        p_server_pepper: settings.pepper };
      const clientRpc = async bearer => fetch(`${origin}/rest/v1/rpc/verify_otp_challenge`, {
        method: 'POST', headers: { apikey: settings.anonKey, Authorization: `Bearer ${bearer}`,
          'Content-Type': 'application/json', 'Content-Profile': 'private_auth' },
        body: JSON.stringify(rpcArgs),
      });
      const anonRpc = await clientRpc(settings.anonKey);
      const userRpc = await clientRpc(session.body.access_token);
      assert.ok(anonRpc.status < 200 || anonRpc.status >= 300, 'anon invoked private RPC');
      assert.ok(userRpc.status < 200 || userRpc.status >= 300, 'user invoked private RPC');
      const grantReadback = await db.one(`SELECT
        has_function_privilege('anon', 'private_auth.verify_otp_challenge(uuid,text,private_auth.challenge_purpose,text,text)', 'EXECUTE') AS anon_exec,
        has_function_privilege('authenticated', 'private_auth.verify_otp_challenge(uuid,text,private_auth.challenge_purpose,text,text)', 'EXECUTE') AS user_exec,
        bool_and(c.relrowsecurity) AS rls_enabled,
        bool_and(NOT has_table_privilege('anon', c.oid, 'SELECT')) AS anon_select_denied,
        bool_and(NOT has_table_privilege('authenticated', c.oid, 'SELECT')) AS user_select_denied
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'private_auth' AND c.relkind = 'r'`, 'postgres');
      assert.deepEqual(grantReadback, { anon_exec: false, user_exec: false,
        rls_enabled: true, anon_select_denied: true, user_select_denied: true });
      t.diagnostic(JSON.stringify({ nativeOtpRequestStatus: nativeOtp.status,
        nativeOtpExchangeStatus: otpExchange.status, nativeOtpTokenIssued: otpExchange.tokenIssued,
        nativeRecoveryRequestStatus: nativeRecovery.status,
        nativeRecoveryExchangeStatus: recoveryExchange.status,
        nativeRecoveryTokenIssued: recoveryExchange.tokenIssued,
        anonRpcStatus: anonRpc.status, userRpcStatus: userRpc.status,
        restrictedGrantReadback: true }));
    });

    await t.test('ambiguous real Admin creation stays quarantined for read-only reconciliation', async () => {
      const address = email('provider-ambiguous');
      let adminCreateCalls = 0;
      const interceptedFetch = async (url, options) => {
        const response = await fetch(url, options);
        if (url.endsWith('/admin/users') && options.method === 'POST') {
          adminCreateCalls++;
          if (response.ok) throw new Error('synthetic_response_lost_after_commit');
        }
        return response;
      };
      const dependencies = { url: origin, serviceKey: settings.serviceKey };
      const admin = new LocalSupabaseAuthAdmin({ ...dependencies, fetchImpl: interceptedFetch });
      const store = new LocalSupabaseRpcStore(dependencies);
      const handlers = createLocalHandlers(new OfflineAuthGateway({ store, admin,
        mail: { async send() {} }, pepper: settings.pepper,
        code: () => settings.testCode, requestMinDurationMs: 0 }));
      assert.equal((await handlers.requestSignupOtp({ email: address })).status, 200);
      const grant = await handlers.verifySignupOtp({ email: address, code: settings.testCode });
      assert.equal(grant.status, 200);
      const attemptedPassword = `B2-local-ambiguous-${randomUUID()}`;
      assert.equal((await handlers.enrollPassword({ email: address, grantId: grant.body.grantId,
        password: attemptedPassword })).status, 400);
      assert.equal(adminCreateCalls, 1);
      const row = await db.one(`SELECT operation_id, status::text AS status
        FROM private_auth.admin_operation_ledger WHERE normalized_email = ${quote(address)}
        AND operation_type = 'create_provisional_user' ORDER BY created_at DESC LIMIT 1`, 'postgres');
      assert.equal(row.status, 'quarantined_indeterminate');
      const observed = await admin.inspectOperation({ email: address, operationId: row.operation_id });
      assert.ok(observed?.id);
      const provisional = await db.one(`SELECT encrypted_password IS NOT NULL AS random_password,
        email_confirmed_at IS NULL AS unconfirmed,
        raw_app_meta_data ->> 'b2_provisional' = 'true' AS marked_provisional,
        raw_app_meta_data ->> 'b2_operation_id' = ${quote(row.operation_id)} AS operation_bound
        FROM auth.users WHERE id = ${quote(observed.id)}::uuid`,
      'postgres');
      assert.deepEqual(provisional, { random_password: true, unconfirmed: true,
        marked_provisional: true, operation_bound: true });
      assert.notEqual((await signIn(address, attemptedPassword)).status, 200);
      assert.equal((await handlers.enrollPassword({ email: address, grantId: grant.body.grantId,
        password: `B2-local-again-${randomUUID()}` })).status, 400);
      assert.equal(adminCreateCalls, 1);
      t.diagnostic(JSON.stringify({ adminCreateCalls,
        ledgerStatus: row.status, providerIdentityObserved: true, autoReconciled: false }));
    });
  });

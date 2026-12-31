// Local Edge Function transport for the existing private PostgreSQL RPC contract.
import { createHash, randomUUID } from 'node:crypto';
import { localSupabaseUrl } from './supabase-admin.mjs';
import { Purpose } from './offline-auth.mjs';

const identity = email => email.trim().toLowerCase();
const check = (valid, code) => { if (!valid) throw new Error(code); };
const digest = (...parts) => createHash('sha256').update(parts.join(':')).digest('hex');

export class LocalSupabaseRpcStore {
  #leases = new Map();
  constructor({ url, serviceKey, fetchImpl = fetch, allowDockerInternal = false }) {
    this.origin = localSupabaseUrl(url, { allowDockerInternal });
    check(typeof serviceKey === 'string' && serviceKey.length >= 32 &&
      typeof fetchImpl === 'function', 'invalid_rpc_dependencies');
    this.serviceKey = serviceKey;
    this.fetchImpl = fetchImpl;
  }
  async #rpc(name, args) {
    let response;
    try {
      response = await this.fetchImpl(`${this.origin}/rest/v1/rpc/${name}`, {
        method: 'POST',
        headers: {
          apikey: this.serviceKey,
          Authorization: `Bearer ${this.serviceKey}`,
          'Content-Type': 'application/json',
          'Content-Profile': 'private_auth',
          'Accept-Profile': 'private_auth',
        },
        body: JSON.stringify(args),
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
    } catch { throw new Error('rpc_outcome_indeterminate'); }
    // A gateway timeout or server error can arrive after PostgreSQL committed.
    // Do not describe that outcome as a definite rejection to the caller.
    if (response.status === 408 || response.status === 429 || response.status >= 500)
      throw new Error('rpc_outcome_indeterminate');
    if (!response.ok) throw new Error('rpc_request_rejected');
    try {
      const body = await response.json();
      return Array.isArray(body) ? body[0] ?? null : body;
    } catch { throw new Error('rpc_outcome_indeterminate'); }
  }
  async admitApplicationSession({ userId, sessionId }) {
    return this.#rpc('admit_local_native_session', { p_user_id: userId, p_session_id: sessionId });
  }
  async hasApplicationSession({ userId, sessionId }) {
    return this.#rpc('has_local_native_session', { p_user_id: userId, p_session_id: sessionId });
  }
  async removeApplicationSession({ userId, sessionId }) {
    return this.#rpc('remove_local_native_session', { p_user_id: userId, p_session_id: sessionId });
  }
  async #profile({ userId, sessionId }, action, operationId = null, patch = null) {
    return this.#rpc('local_native_profile', { p_user_id: userId, p_session_id: sessionId,
      p_action: action, p_operation_id: operationId, p_patch: patch });
  }
  async readNativeProfile(identity) { return this.#profile(identity, 'read'); }
  async saveNativeProfile(identity, { operationId, patch }) { return this.#profile(identity, 'save', operationId, patch); }
  async completeNativeProfile(identity, { operationId }) { return this.#profile(identity, 'complete', operationId); }
  async readNativeProfileOperation(identity, { operationId }) { return this.#profile(identity, 'operation', operationId); }
  async nativeProfileEligible(identity) { return this.#profile(identity, 'check'); }
  async reserveNativeOtp(email, purpose) {
    return this.#rpc('reserve_local_native_otp', { p_email: email, p_purpose: purpose });
  }
  async startNativeVerification(email, purpose) {
    return this.#rpc('start_local_native_verification', { p_email: email, p_purpose: purpose });
  }
  async moveNativeWorkflow(id, from, to) {
    return this.#rpc('move_local_native_workflow', { p_id: id, p_from: from, p_to: to });
  }
  async saveNativeWorkflow({ id, userId, sessionId, expiresAt }, digest, sealed) {
    return this.#rpc('save_local_native_workflow', { p_id: id, p_user_id: userId, p_session_id: sessionId,
      p_handle_digest: digest, p_sealed: sealed, p_exp: expiresAt });
  }
  async claimNativeWorkflow(email, purpose, digest) {
    return this.#rpc('claim_local_native_workflow', { p_email: email, p_purpose: purpose,
      p_handle_digest: digest });
  }
  async lifecycle(email) {
    const row = await this.#rpc('read_identity_lifecycle', { p_normalized_email: identity(email) });
    if (!row) return undefined;
    const stage = row.lifecycle_stage === 'enrolled_password_complete' ? 'password_complete' : row.lifecycle_stage;
    return { email: identity(email), userId: row.user_id, stage };
  }
  async issue({ email, purpose, code, pepper }) {
    const row = await this.#rpc('issue_otp_challenge', {
      p_normalized_email: identity(email), p_purpose: purpose,
      p_raw_code: code, p_server_pepper: pepper,
    });
    return { accepted: row?.allowed === true, challengeId: row?.challenge_id, sendId: row?.send_id };
  }
  async recordDispatch(sendId, status) {
    if (!sendId) return;
    const updated = await this.#rpc('mark_email_dispatch', { p_send_id: sendId, p_status: status });
    check(updated === true, 'dispatch_state_conflict');
  }
  async verify({ email, purpose, code, pepper }) {
    const row = await this.#rpc('verify_otp_challenge', {
      p_challenge_id: null, p_normalized_email: identity(email), p_purpose: purpose,
      p_raw_code: code, p_server_pepper: pepper,
    });
    check(row?.status === 'verified', 'invalid_otp');
    return { grantId: row.provisioning_grant_id, purpose, userId: row.user_id };
  }
  async #grant(email, purpose, grantId) {
    const row = await this.#rpc('resolve_provisioning_grant', {
      p_normalized_email: identity(email), p_purpose: purpose, p_grant_id: grantId,
    });
    check(row?.challenge_id, 'invalid_grant');
    return row;
  }
  async reserveProvisional({ email, grantId }) {
    const key = identity(email);
    const grant = await this.#grant(key, Purpose.signup, grantId);
    const lease = randomUUID();
    const row = await this.#rpc('reserve_provisional_creation', {
      p_challenge_id: grant.challenge_id, p_provisioning_grant_id: grantId,
      p_normalized_email: key, p_worker_lease_id: lease,
      p_idempotency_payload_hash: digest(key, grantId, 'create'),
    });
    check(row?.allowed === true, 'provisional_reservation_rejected');
    this.#leases.set(row.operation_id, { lease, token: 1 });
    return { id: row.operation_id, email: key, type: 'create_provisional_user', status: 'executing' };
  }
  async completeProvisional(id, userId) {
    const lease = this.#leases.get(id);
    check(lease, 'missing_operation_lease');
    const row = await this.#rpc('complete_provisional_creation', {
      p_operation_id: id, p_worker_lease_id: lease.lease, p_target_user_id: userId,
    });
    check(row?.completed === true, 'provisional_completion_rejected');
    return { userId };
  }
  async claim({ email, purpose, grantId, operationType }) {
    const key = identity(email);
    const grant = await this.#grant(key, purpose, grantId);
    const lease = randomUUID();
    const row = await this.#rpc('claim_admin_operation', {
      p_challenge_id: grant.challenge_id, p_provisioning_grant_id: grantId,
      p_normalized_email: key, p_target_user_id: grant.user_id,
      p_operation_type: operationType, p_worker_lease_id: lease,
      p_idempotency_payload_hash: digest(key, grantId, operationType),
    });
    check(row?.claimed === true, 'password_operation_rejected');
    this.#leases.set(row.operation_id, {
      lease, token: row.fencing_token, targetUserId: row.target_user_id,
    });
    return { id: row.operation_id, email: key, type: operationType,
      status: 'executing', targetUserId: row.target_user_id };
  }
  async begin(id) { check(this.#leases.has(id), 'missing_operation_lease'); }
  async complete(id, userId) {
    const lease = this.#leases.get(id);
    check(lease && lease.targetUserId === userId, 'operation_binding');
    const row = await this.#rpc('finalize_password_operation', {
      p_operation_id: id, p_worker_lease_id: lease.lease,
      p_fencing_token: lease.token, p_outcome: 'completed',
    });
    check(row?.completed === true, 'password_completion_rejected');
    return { completed: true, userId };
  }
  async quarantine(id) {
    const lease = this.#leases.get(id);
    if (!lease) return;
    const result = await this.#rpc('quarantine_admin_operation', {
      p_operation_id: id, p_worker_lease_id: lease.lease,
      p_fencing_token: lease.token,
    });
    check(result === true, 'quarantine_failed');
  }
}

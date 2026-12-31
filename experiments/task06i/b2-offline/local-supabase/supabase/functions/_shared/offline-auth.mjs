// Offline-only server prototype. No network, Supabase SDK, or real credentials.
import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { validNewPassword } from './password-policy.mjs';

export const Purpose = Object.freeze({
  signup: 'signup_initial_password',
  recovery: 'recovery_password_reset',
});
const MINUTE = 60_000;
const generic = () => ({ success: true, message: 'If eligible, an email has been sent' });
const validEmail = value => typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const normalizeEmail = value => value.trim().toLowerCase();
const digest = (pepper, challengeId, code) =>
  createHmac('sha256', pepper).update(challengeId + ':' + code).digest();
const equal = (left, right) => left.length === right.length && timingSafeEqual(left, right);
const reject = code => Object.assign(new Error(code), { code });

// The queue is the local fake of the database transaction boundary. The SQL
// prototype uses row locks; only a PostgreSQL run can validate those locks.
export class LocalChallengeStore {
  #tail = Promise.resolve();
  #challenges = new Map();
  #sendTimes = new Map();
  #cooldown = new Map();
  #failures = new Map();
  #lifecycle = new Map();
  #operations = new Map();

  transaction(work) {
    const next = this.#tail.then(work);
    this.#tail = next.catch(() => {});
    return next;
  }
  lifecycle(email) { return this.#lifecycle.get(normalizeEmail(email)); }
  operation(id) { return this.#operations.get(id); }
  operationCount() { return this.#operations.size; }
  hasUnresolvedOperation(email) { return this.#hasUnresolvedOperation(normalizeEmail(email)); }
  #hasUnresolvedOperation(email) {
    return [...this.#operations.values()].some(op => op.email === email &&
      ['claimed', 'executing', 'quarantined_indeterminate'].includes(op.status));
  }

  issue({ email, purpose, code, pepper, clock }) {
    return this.transaction(() => {
      const now = clock();
      const challengeId = randomUUID();
      const key = normalizeEmail(email);
      const failureKey = key + ':' + purpose;
      const recent = (this.#sendTimes.get(key) ?? []).filter(t => now - t < 60 * MINUTE);
      const last = recent.at(-1);
      if ((last !== undefined && now - last < MINUTE) || recent.length >= 5 ||
          (this.#cooldown.get(failureKey) ?? 0) > now) {
        return { accepted: false };
      }
      if ((this.#cooldown.get(failureKey) ?? 0) <= now) {
        this.#cooldown.delete(failureKey);
        if (this.#failures.get(failureKey) >= 5) this.#failures.delete(failureKey);
      }
      for (const row of this.#challenges.values()) {
        if (row.email === key && row.purpose === purpose && row.status === 'issued') row.status = 'superseded';
      }
      this.#sendTimes.set(key, [...recent, now]);
      this.#challenges.set(challengeId, {
        id: challengeId, email: key, purpose, codeDigest: digest(pepper, challengeId, code), issuedAt: now,
        expiresAt: now + 10 * MINUTE, failures: 0, status: 'issued',
      });
      return { accepted: true, challengeId };
    });
  }
  verify({ email, purpose, code, pepper, clock }) {
    return this.transaction(() => {
      const now = clock();
      const key = normalizeEmail(email);
      const failureKey = key + ':' + purpose;
      const row = [...this.#challenges.values()].reverse().find(c =>
        c.email === key && c.purpose === purpose && c.status === 'issued');
      if (!row ||
          now >= row.expiresAt || (this.#cooldown.get(failureKey) ?? 0) > now) throw reject('invalid_otp');
      if (!equal(row.codeDigest, digest(pepper, row.id, code))) {
        const failures = (this.#failures.get(failureKey) ?? 0) + 1;
        this.#failures.set(failureKey, failures);
        if (failures >= 5) {
          row.status = 'failed_terminal';
          this.#cooldown.set(failureKey, now + 15 * MINUTE);
        }
        throw reject('invalid_otp');
      }
      this.#failures.delete(failureKey);
      row.status = 'pending_provisioning';
      row.grantId = randomUUID();
      row.grantExpiresAt = now + 5 * MINUTE;
      return { grantId: row.grantId, purpose: row.purpose };
    });
  }
  reserveProvisional({ email, grantId, clock }) {
    return this.transaction(() => {
      const now = clock();
      const key = normalizeEmail(email);
      const row = [...this.#challenges.values()].find(c => c.grantId === grantId);
      if (!row || row.email !== key || row.purpose !== Purpose.signup ||
          row.status !== 'pending_provisioning' || now >= row.grantExpiresAt ||
          this.#lifecycle.has(key) || this.#hasUnresolvedOperation(key)) throw reject('invalid_grant');
      const operation = { id: randomUUID(), email: key, purpose: Purpose.signup,
        type: 'create_provisional_user', status: 'claimed', targetUserId: null };
      this.#operations.set(operation.id, operation);
      return { ...operation };
    });
  }
  completeProvisional(id, userId) {
    return this.transaction(() => {
      const op = this.#operations.get(id);
      if (!op || op.type !== 'create_provisional_user' || op.status !== 'executing' ||
          !userId || this.#lifecycle.has(op.email)) throw reject('operation_binding');
      op.status = 'completed';
      op.targetUserId = userId;
      this.#lifecycle.set(op.email, { email: op.email, userId, stage: 'provisional_created' });
      return { userId };
    });
  }
  claim({ email, purpose, grantId, operationType, clock }) {
    return this.transaction(() => {
      const now = clock();
      const key = normalizeEmail(email);
      const row = [...this.#challenges.values()].find(c => c.grantId === grantId);
      const intended = purpose === Purpose.signup ? 'enroll_initial_password' : 'recovery_password_reset';
      if (!row || row.email !== key || row.purpose !== purpose || row.status !== 'pending_provisioning' ||
          now >= row.grantExpiresAt || operationType !== intended) throw reject('invalid_grant');
      const existing = this.#lifecycle.get(key);
      if (purpose === Purpose.signup && existing?.stage !== 'provisional_created') throw reject('invalid_grant');
      if (purpose === Purpose.recovery && existing?.stage !== 'password_complete') throw reject('invalid_grant');
      if (this.#hasUnresolvedOperation(key)) throw reject('operation_unresolved');
      row.status = 'consumed';
      const operation = { id: randomUUID(), email: key, purpose, type: operationType,
        status: 'claimed', targetUserId: existing?.userId ?? null };
      this.#operations.set(operation.id, operation);
      return { ...operation };
    });
  }
  begin(id) {
    return this.transaction(() => {
      const op = this.#operations.get(id);
      if (!op || op.status !== 'claimed') throw reject('operation_not_claimed');
      op.status = 'executing';
      return { ...op };
    });
  }
  complete(id, userId) {
    return this.transaction(() => {
      const op = this.#operations.get(id);
      if (!op || op.status !== 'executing' || !userId ||
          (op.targetUserId && op.targetUserId !== userId)) throw reject('operation_binding');
      const lifecycle = this.#lifecycle.get(op.email);
      if (!lifecycle || lifecycle.userId !== userId ||
          (op.type === 'enroll_initial_password' && lifecycle.stage !== 'provisional_created') ||
          (op.type === 'recovery_password_reset' && lifecycle.stage !== 'password_complete'))
        throw reject('operation_binding');
      op.status = 'completed';
      op.targetUserId = userId;
      this.#lifecycle.set(op.email, { email: op.email, userId, stage: 'password_complete' });
      return { completed: true, userId };
    });
  }
  quarantine(id) {
    return this.transaction(() => {
      const op = this.#operations.get(id);
      if (op && op.status !== 'completed') {
        op.status = 'quarantined_indeterminate';
        const lifecycle = this.#lifecycle.get(op.email);
        if (lifecycle && op.type !== 'create_provisional_user')
          lifecycle.stage = 'quarantined_indeterminate';
      }
    });
  }
}

export class OfflineAuthGateway {
  constructor({ store, admin, mail, pepper, clock = () => Date.now(), code = () => String(randomInt(0, 1_000_000)).padStart(6, '0'), requestMinDurationMs = 750 }) {
    if (!store || !admin || !mail || typeof pepper !== 'string' ||
        !/^[A-Za-z0-9_-]{32,}$/.test(pepper) ||
        !Number.isSafeInteger(requestMinDurationMs) || requestMinDurationMs < 0 || requestMinDurationMs > 10_000)
      throw reject('invalid_server_dependencies');
    this.store = store; this.admin = admin; this.mail = mail; this.pepper = pepper; this.clock = clock; this.code = code;
    this.requestMinDurationMs = requestMinDurationMs;
  }
  async requestOtp({ email, purpose }) {
    const started = performance.now();
    try {
      if (!validEmail(email) || !Object.values(Purpose).includes(purpose)) throw reject('invalid_request');
      const key = normalizeEmail(email);
      const lifecycle = await this.store.lifecycle(key);
      const providerUser = await this.admin.getByEmail(key);
      if ((purpose === Purpose.signup && (lifecycle?.stage === 'password_complete' ||
           lifecycle?.stage === 'quarantined_indeterminate' ||
           (lifecycle?.stage === 'provisional_created' && providerUser?.id !== lifecycle.userId) ||
           (providerUser && !lifecycle))) ||
          (purpose === Purpose.recovery && (lifecycle?.stage !== 'password_complete' ||
           providerUser?.id !== lifecycle.userId))) return generic();
      const otp = this.code();
      if (!/^[0-9]{6}$/.test(otp)) throw reject('invalid_otp_generator');
      const result = await this.store.issue({ email, purpose, code: otp, pepper: this.pepper, clock: this.clock });
      if (result.accepted) {
        let delivered = false;
        try {
          await this.mail.send({ to: key, purpose, challengeId: result.challengeId, code: otp });
          delivered = true;
        } catch { /* Ambiguous delivery stays reserved and counts toward the send budget. */ }
        if (delivered) await this.store.recordDispatch?.(result.sendId, 'sent');
      }
      return generic();
    } finally {
      const remaining = this.requestMinDurationMs - (performance.now() - started);
      if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
    }
  }
  async verifyOtp({ email, purpose, code }) {
    if (!validEmail(email) || !Object.values(Purpose).includes(purpose) ||
        !/^[0-9]{6}$/.test(code ?? '')) throw reject('invalid_otp');
    return this.store.verify({ email, purpose, code, pepper: this.pepper, clock: this.clock });
  }
  async #passwordOperation({ email, purpose, grantId, password }) {
    if (!validEmail(email) || typeof grantId !== 'string' || typeof password !== 'string' ||
        !validNewPassword(password)) throw reject('invalid_request');
    if (purpose === Purpose.signup && !(await this.store.lifecycle(email))) {
      const creation = await this.store.reserveProvisional({ email, grantId, clock: this.clock });
      await this.store.begin(creation.id);
      try {
        const userId = await this.admin.createProvisional({ email: normalizeEmail(email), operationId: creation.id });
        const created = await this.admin.getById(userId);
        if (created?.email !== normalizeEmail(email) || created?.provisional !== true)
          throw reject('provider_identity_mismatch');
        await this.store.completeProvisional(creation.id, userId);
      } catch {
        await this.store.quarantine(creation.id);
        throw reject('operation_indeterminate');
      }
    }
    const type = purpose === Purpose.signup ? 'enroll_initial_password' : 'recovery_password_reset';
    const op = await this.store.claim({ email, purpose, grantId, operationType: type, clock: this.clock });
    try {
      await this.store.begin(op.id);
      const input = { userId: op.targetUserId, email: op.email, password, operationId: op.id };
      const userId = purpose === Purpose.signup
        ? await this.admin.enrollPassword(input)
        : await this.admin.resetPassword(input);
      return await this.store.complete(op.id, userId);
    } catch {
      await this.store.quarantine(op.id);
      throw reject('operation_indeterminate');
    }
  }
  enroll(input) { return this.#passwordOperation({ ...input, purpose: Purpose.signup }); }
  recover(input) { return this.#passwordOperation({ ...input, purpose: Purpose.recovery }); }
}

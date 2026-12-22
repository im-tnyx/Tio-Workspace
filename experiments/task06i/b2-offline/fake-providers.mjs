// Local test doubles; no network and no real Auth Admin credentials.
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';

export class FakeMailTransport {
  messages = [];
  async send({ to, purpose, challengeId, code }) {
    this.messages.push({ to, purpose, challengeId, code });
  }
  latest() { return this.messages.at(-1); }
}

export class FakeAuthAdmin {
  #users = new Map();
  #operations = new Map();
  #sessions = new Map();
  failAfterMutation = false;
  getByEmail(email) {
    const user = this.#users.get(email);
    return user && { id: user.id, email: user.email };
  }
  getById(id) {
    const user = [...this.#users.values()].find(item => item.id === id);
    return user && { id: user.id, email: user.email, provisional: user.provisional };
  }
  addFakeSession(userId, sessionId = randomUUID()) {
    const sessions = this.#sessions.get(userId) ?? new Set();
    sessions.add(sessionId);
    this.#sessions.set(userId, sessions);
    return sessionId;
  }
  hasFakeSession(userId, sessionId) { return this.#sessions.get(userId)?.has(sessionId) ?? false; }
  verifyFakePassword(email, password) {
    const user = this.#users.get(email);
    if (!user?.digest) return false;
    return timingSafeEqual(user.digest, scryptSync(password, user.salt, user.digest.length));
  }
  #passwordRecord(password) {
    const salt = randomBytes(16);
    return { salt, digest: scryptSync(password, salt, 32) };
  }
  async createProvisional({ email, operationId }) {
    if (this.#operations.has(operationId)) return this.#operations.get(operationId);
    if (this.#users.has(email)) throw new Error('provider_existing_identity');
    const id = randomUUID();
    this.#users.set(email, { id, email, provisional: true });
    this.#operations.set(operationId, id);
    if (this.failAfterMutation) { this.failAfterMutation = false; throw new Error('provider_timeout_after_mutation'); }
    return id;
  }
  async enrollPassword({ userId, email, password, operationId }) {
    if (this.#operations.has(operationId)) return this.#operations.get(operationId);
    const user = [...this.#users.values()].find(item => item.id === userId);
    if (!user || user.email !== email) throw new Error('provider_wrong_identity');
    if (!user.provisional) throw new Error('provider_wrong_lifecycle');
    Object.assign(user, this.#passwordRecord(password), { provisional: false });
    this.#operations.set(operationId, userId);
    if (this.failAfterMutation) { this.failAfterMutation = false; throw new Error('provider_timeout_after_mutation'); }
    return userId;
  }
  async resetPassword({ userId, email, password, operationId }) {
    if (this.#operations.has(operationId)) return this.#operations.get(operationId);
    const user = [...this.#users.values()].find(item => item.id === userId);
    if (!user || user.email !== email) throw new Error('provider_wrong_identity');
    Object.assign(user, this.#passwordRecord(password));
    this.#sessions.delete(userId);
    this.#operations.set(operationId, userId);
    if (this.failAfterMutation) { this.failAfterMutation = false; throw new Error('provider_timeout_after_mutation'); }
    return userId;
  }
}

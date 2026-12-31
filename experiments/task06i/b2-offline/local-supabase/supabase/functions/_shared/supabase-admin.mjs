// Local-only GoTrue Admin adapter. Never pass its key to a client or response.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const emailKey = value => String(value).trim().toLowerCase();
const fail = code => new Error(code);

export function localSupabaseUrl(value, { allowDockerInternal = false } = {}) {
  let url;
  try { url = new URL(value); } catch { throw fail('non_local_provider_url'); }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  const dockerInternal = allowDockerInternal && url.hostname === 'kong' && url.port === '8000';
  if (url.protocol !== 'http:' || !(loopback || dockerInternal) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash || !url.port)
    throw fail('non_local_provider_url');
  return url.origin;
}

export class LocalSupabaseAuthAdmin {
  constructor({ url, serviceKey, fetchImpl = fetch, allowDockerInternal = false }) {
    this.origin = localSupabaseUrl(url, { allowDockerInternal });
    if (typeof serviceKey !== 'string' || serviceKey.length < 32 || typeof fetchImpl !== 'function')
      throw fail('invalid_admin_dependencies');
    this.serviceKey = serviceKey;
    this.fetchImpl = fetchImpl;
  }
  async #request(method, path, body) {
    let response;
    try {
      response = await this.fetchImpl(`${this.origin}/auth/v1${path}`, {
        method,
        headers: {
          apikey: this.serviceKey,
          Authorization: `Bearer ${this.serviceKey}`,
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch { throw fail('admin_outcome_indeterminate'); }
    if (!response.ok) throw fail('admin_request_rejected');
    try { return await response.json(); }
    catch { throw fail('admin_outcome_indeterminate'); }
  }
  #user(value) {
    const user = value?.user ?? value;
    if (!uuid.test(user?.id ?? '') || typeof user.email !== 'string')
      throw fail('admin_response_invalid');
    return { id: user.id, email: emailKey(user.email), appMetadata: user.app_metadata ?? {},
      provisional: user.app_metadata?.b2_provisional === true,
      operationId: user.app_metadata?.b2_operation_id ?? null };
  }
  async getById(id) {
    if (!uuid.test(id ?? '')) throw fail('invalid_user_id');
    return this.#user(await this.#request('GET', `/admin/users/${id}`));
  }
  async getByEmail(email) {
    const key = emailKey(email);
    // Admin listUsers has no exact-email filter. Bound the local scan and fail closed.
    for (let page = 1; page <= 20; page++) {
      const data = await this.#request('GET', `/admin/users?page=${page}&per_page=1000`);
      if (!Array.isArray(data?.users)) throw fail('admin_response_invalid');
      const match = data.users.find(user => emailKey(user.email) === key);
      if (match) return this.#user(match);
      if (data.users.length < 1000) return undefined;
    }
    throw fail('admin_lookup_limit');
  }
  async createProvisional({ email, operationId }) {
    if (!uuid.test(operationId ?? '')) throw fail('invalid_operation_id');
    const key = emailKey(email);
    const user = this.#user(await this.#request('POST', '/admin/users', {
      email: key, email_confirm: false,
      app_metadata: { b2_provisional: true, b2_operation_id: operationId },
    }));
    if (user.email !== key || !user.provisional || user.operationId !== operationId)
      throw fail('admin_identity_mismatch');
    return user.id;
  }
  async #setPassword({ userId, email, password, operationId, provisional }) {
    if (!uuid.test(userId ?? '') || !uuid.test(operationId ?? '') ||
        typeof email !== 'string' || !email.trim()) throw fail('invalid_operation_binding');
    const expectedEmail = emailKey(email);
    const before = await this.getById(userId);
    if (before.id !== userId || before.email !== expectedEmail) throw fail('admin_identity_mismatch');
    if (before.appMetadata.b2_provisional !== provisional) throw fail('admin_lifecycle_mismatch');
    const updated = this.#user(await this.#request('PUT', `/admin/users/${userId}`, {
      password,
      ...(provisional ? { email_confirm: true } : {}),
      app_metadata: { ...before.appMetadata, b2_provisional: false, b2_operation_id: operationId },
    }));
    if (updated.id !== userId || updated.email !== expectedEmail || updated.appMetadata.b2_provisional !== false ||
        updated.operationId !== operationId) throw fail('admin_identity_mismatch');
    return updated.id;
  }
  enrollPassword(input) { return this.#setPassword({ ...input, provisional: true }); }
  resetPassword(input) { return this.#setPassword({ ...input, provisional: false }); }
  // Read-only reconciliation hint. An uncertain password update stays quarantined.
  async inspectOperation({ email, operationId }) {
    if (!uuid.test(operationId ?? '')) throw fail('invalid_operation_id');
    const user = await this.getByEmail(email);
    return user?.operationId === operationId ? user : undefined;
  }
}

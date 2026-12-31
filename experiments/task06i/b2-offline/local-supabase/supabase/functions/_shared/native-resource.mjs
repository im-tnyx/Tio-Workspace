import { localSupabaseUrl } from './supabase-admin.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const rejected = () => new Error('application_authorization_denied');
const exactKeys = (input, keys) => input && typeof input === 'object' && !Array.isArray(input) &&
  Object.keys(input).length === keys.length && keys.every(key => Object.hasOwn(input, key));

// This credential has only the four resource RPC grants in the local fixture.
export function createLocalResourceStore({ url, anonKey, resourceKey, fetchImpl = fetch, allowDockerInternal = false }) {
  const origin = localSupabaseUrl(url, { allowDockerInternal });
  if (typeof anonKey !== 'string' || !anonKey || typeof resourceKey !== 'string' || resourceKey.length < 32)
    throw new Error('resource_key_required');
  // The local deployment supplies this credential, never a client. This is a
  // fail-closed configuration check; PostgREST still verifies its signature.
  try {
    const parts = resourceKey.split('.');
    if (parts.length !== 3 || !parts.every(part => /^[A-Za-z0-9_-]+$/.test(part))) throw rejected();
    const claims = JSON.parse(atob(parts[1].replaceAll('-', '+').replaceAll('_', '/')));
    if (claims.role !== 'b2_resource_broker') throw rejected();
  } catch { throw new Error('resource_key_required'); }
  async function rpc(name, args) {
    let response;
    try {
      response = await fetchImpl(`${origin}/rest/v1/rpc/${name}`, { method: 'POST', redirect: 'error',
        headers: { apikey: anonKey, Authorization: `Bearer ${resourceKey}`, 'Content-Type': 'application/json',
          'Content-Profile': 'private_auth', 'Accept-Profile': 'private_auth' },
        body: JSON.stringify(args), signal: AbortSignal.timeout(10_000) });
    } catch { throw new Error('rpc_outcome_indeterminate'); }
    if (response.status === 408 || response.status === 429 || response.status >= 500)
      throw new Error('rpc_outcome_indeterminate');
    if (!response.ok) throw rejected();
    try { return await response.json(); } catch { throw new Error('rpc_outcome_indeterminate'); }
  }
  const identity = ({ userId, sessionId }) => ({ p_user_id: userId, p_session_id: sessionId });
  return Object.freeze({
    read: actor => rpc('read_local_resource', identity(actor)),
    write: (actor, { operationId, value }) => rpc('write_local_resource', {
      ...identity(actor), p_operation_id: operationId, p_value: value,
    }),
    operation: (actor, { operationId }) => rpc('read_local_resource_operation', {
      ...identity(actor), p_operation_id: operationId,
    }),
    edge: actor => rpc('authorize_local_edge', identity(actor)),
  });
}

export function createNativeResource({ broker, store }) {
  const actor = async token => {
    const { userId, sessionId } = await broker.admittedSession(token);
    return { userId, sessionId };
  };
  const operation = input => {
    if (!exactKeys(input, ['operationId']) || typeof input.operationId !== 'string' || !uuid.test(input.operationId))
      throw rejected();
    return { operationId: input.operationId };
  };
  return Object.freeze({
    async read(token) { return store.read(await actor(token)); },
    async write(token, input) {
      const who = await actor(token);
      if (!exactKeys(input, ['operationId', 'value']) || typeof input.operationId !== 'string' ||
          !uuid.test(input.operationId) || typeof input.value !== 'string' || input.value.length < 1 ||
          input.value.length > 120 || /[\p{Cc}\p{Cs}]/u.test(input.value)) throw rejected();
      return store.write(who, { operationId: input.operationId, value: input.value });
    },
    async operation(token, input) { const who = await actor(token); return store.operation(who, operation(input)); },
    async edge(token) { if (await store.edge(await actor(token)) !== true) throw rejected(); return { allowed: true }; },
  });
}

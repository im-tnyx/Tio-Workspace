// Disposable B2 fixture only. All account and session identifiers come from
// the broker, never the request body. An operation ID identifies a retry.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fields = new Set(['username', 'mobile', 'name', 'dob', 'sex']);
const rejected = () => new Error('profile_request_rejected');

function normalizedPatch(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw rejected();
  const entries = Object.entries(input);
  if (!entries.length || entries.some(([key]) => !fields.has(key))) throw rejected();
  const result = {};
  for (const [key, raw] of entries) {
    if (key === 'mobile' && (raw === null || raw === '')) { result.mobile = null; continue; }
    if (typeof raw !== 'string' || raw !== raw.trim() || raw.length > 256 || !raw ||
        /[\p{Cc}\p{Cs}]/u.test(raw)) throw rejected();
    if (key === 'username') {
      const n = [...new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(raw)].length;
      if (n < 3 || n > 16) throw rejected();
    }
    if (key === 'mobile' && !/^\+[1-9][0-9]{6,14}$/.test(raw)) throw rejected();
    if (key === 'dob') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw rejected();
      const date = new Date(`${raw}T00:00:00.000Z`);
      if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== raw ||
          raw > new Date().toISOString().slice(0, 10)) throw rejected();
    }
    // Local fixture values only; production terminology and choices remain a privacy gate.
    if (key === 'sex' && !['female', 'male'].includes(raw)) throw rejected();
    result[key] = raw;
  }
  return result;
}

export function createNativeProfile({ broker, store }) {
  async function actor(token) {
    const { userId, sessionId, email } = await broker.admittedSession(token);
    return { userId, sessionId, email };
  }
  function operation(input, withPatch) {
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).some(key => ![...(withPatch ? ['patch'] : []), 'operationId'].includes(key)) ||
        typeof input.operationId !== 'string' || !uuid.test(input.operationId)) throw rejected();
    return { operationId: input.operationId, ...(withPatch && { patch: normalizedPatch(input.patch) }) };
  }
  return {
    async read(token) {
      const identity = await actor(token);
      return { ...(await store.readNativeProfile(identity)), verifiedEmail: identity.email };
    },
    async save(token, input) {
      const identity = await actor(token);
      return store.saveNativeProfile(identity, operation(input, true));
    },
    async complete(token, input) {
      const identity = await actor(token);
      return store.completeNativeProfile(identity, operation(input, false));
    },
    async operation(token, input) {
      const identity = await actor(token);
      return store.readNativeProfileOperation(identity, operation(input, false));
    },
    async protectedResource(token) {
      const identity = await actor(token);
      if (await store.nativeProfileEligible(identity) !== true) throw rejected();
      return { allowed: true };
    },
  };
}

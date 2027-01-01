// Local-only. The caller chooses a bounded synthetic sample, never a file or path.
const uuid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const validSample = ({ size, sample }) => Number.isInteger(size) && size >= 1 && size <= 4096 &&
  (sample === 'A' || sample === 'B');
const deny = () => { throw new Error('application_authorization_denied'); };
const uncertain = () => { throw new Error('rpc_outcome_indeterminate'); };
const bucket = 'http://storage:5000/object/';
const rpc = 'http://kong:8000/rest/v1/rpc/local_storage_step';

function role(key) {
  try {
    const parts = key.split('.');
    if (parts.length === 3 && parts.every(s => /^[a-z0-9_-]+$/i.test(s)))
      return JSON.parse(atob(parts[1].replaceAll('-', '+').replaceAll('_', '/'))).role;
  } catch { /* invalid configuration */ }
}

function syntheticStream({ size, sample }) {
  let remaining = size;
  return new ReadableStream({
    pull(controller) {
      const n = Math.min(512, remaining);
      controller.enqueue(new Uint8Array(n).fill(sample.charCodeAt(0)));
      remaining -= n;
      if (!remaining) controller.close();
    },
  });
}

function download(response, mapping, signal) {
  const { size, sample } = mapping;
  if (response.status !== 200 || !response.body || response.headers.get('content-length') !== String(size) ||
      response.headers.get('content-type')?.split(';')[0] !== 'application/octet-stream') {
    response.body?.cancel().catch(() => {});
    uncertain();
  }
  let remaining = size;
  // Only the expected synthetic bytes may cross this boundary. Do not forward
  // upstream URLs, metadata, content disposition or any authentication headers.
  const checked = new TransformStream({
    transform(chunk, controller) {
      if (chunk.byteLength > remaining || !chunk.every(byte => byte === sample.charCodeAt(0))) uncertain();
      remaining -= chunk.byteLength;
      controller.enqueue(chunk);
    },
    flush() { if (remaining) uncertain(); },
  });
  return new Response(response.body.pipeThrough(checked, { signal }), { headers: {
    'Content-Type': 'application/octet-stream', 'Content-Length': String(size),
    'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store',
  } });
}

export function createNativeStorage({ broker, anonKey, brokerKey, ioKey, fetchImpl = fetch }) {
  // Configuration guard only. PostgREST and Storage verify the two signed JWTs.
  if (!anonKey || role(brokerKey) !== 'b2_storage_broker' || role(ioKey) !== 'b2_storage_io' ||
      anonKey === brokerKey || anonKey === ioKey) throw new Error('storage_keys_required');

  return async function storage(action, token, input, disconnect) {
    const keys = { upload: ['operationId', 'size', 'sample'], cleanup: ['operationId'],
      operation: ['operationId'], download: [] };
    if (!Object.hasOwn(keys, action) || !input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).length !== keys[action].length || !keys[action].every(k => Object.hasOwn(input, k)) ||
        (action !== 'download' && !uuid(input.operationId)) || (action === 'upload' && !validSample(input))) deny();
    const { userId, sessionId } = await broker.admittedSession(token);
    if (!uuid(userId) || !uuid(sessionId)) deny();
    const timeout = AbortSignal.timeout(10000);
    const signal = disconnect ? AbortSignal.any([disconnect, timeout]) : timeout;
    const send = (url, options) => fetchImpl(url, { ...options, signal, redirect: 'error' }).catch(uncertain);
    async function step(intent) {
      const response = await send(rpc, { method: 'POST', headers: {
        apikey: anonKey, Authorization: 'Bearer ' + brokerKey, 'Content-Type': 'application/json',
        'Content-Profile': 'private_auth', 'Accept-Profile': 'private_auth',
      }, body: JSON.stringify({ p_user_id: userId, p_session_id: sessionId, p_action: intent,
        p_operation_id: input.operationId ?? null, p_size: intent === 'upload' ? input.size : null,
        p_sample: intent === 'upload' ? input.sample : null }) });
      if (response.status === 408 || response.status === 429 || response.status >= 500) uncertain();
      if (!response.ok) deny();
      return response.json().catch(uncertain);
    }
    const headers = { Authorization: 'Bearer ' + ioKey };
    let row = await step(action);
    if (action === 'download') {
      if (!uuid(row?.object) || !validSample(row)) uncertain();
      return download(await send(bucket + 'authenticated/b2-synthetic/' + row.object,
        { method: 'GET', headers }), row, signal);
    }
    if (row === null && action === 'operation') return null;
    const validate = () => {
      if (row?.operationId !== input.operationId || !['upload', 'cleanup'].includes(row.action) ||
          (action !== 'operation' && row.action !== action) || typeof row.done !== 'boolean' ||
          typeof row.dispatch !== 'boolean') uncertain();
    };
    validate();
    if (row.dispatch) {
      if (!uuid(row.object) || action === 'operation' || row.done) uncertain();
      const response = await send(bucket + 'b2-synthetic/' + row.object, action === 'cleanup' ?
        { method: 'DELETE', headers } : { method: 'POST', body: syntheticStream(input), duplex: 'half',
          headers: { ...headers, 'Content-Type': 'application/octet-stream', 'x-upsert': 'false' } });
      await response.body?.cancel().catch(() => {});
      if (!response.ok) uncertain();
      // The separate transaction repeats all DB admission checks. A lost
      // response is reconciled via operation readback, never by reissuing IO.
      row = await step('operation').catch(uncertain);
      validate();
      if (row.dispatch) uncertain();
    }
    return { operationId: row.operationId, action: row.action, state: row.done ? 'complete' : 'pending' };
  };
}

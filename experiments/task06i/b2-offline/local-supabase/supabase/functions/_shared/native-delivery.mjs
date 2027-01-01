// Local Auth v2.199.0 Send Email Hook. The sole sink is synthetic Mailpit.
const bytes = new TextEncoder();
const uuid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
const maxBytes = 16384;
const fixed = { 'Cache-Control': 'no-store' };
const response = status => new Response(null, { status, headers: fixed });
const rejected = () => new Error('delivery_unavailable');
const decode = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));
const subjects = Object.freeze({
  signup: 'Confirm your email address',
  recovery: 'Reset your password',
  magiclink: 'Your local sign-in code',
});

function importKey(encoded, usage) {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(encoded) || btoa(atob(encoded)) !== encoded) throw rejected();
  return crypto.subtle.importKey('raw', decode(encoded), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

async function rawBody(request) {
  const reader = request.body?.getReader();
  if (!reader) throw rejected();
  const data = new Uint8Array(maxBytes);
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return data.subarray(0, size);
    if (value.length + size > maxBytes) {
      await reader.cancel().catch(() => {});
      throw rejected();
    }
    data.set(value, size);
    size += value.length;
  }
}

async function authenticate(request, verificationKey, now) {
  const headers = request.headers;
  const id = headers.get('webhook-id');
  const timestamp = headers.get('webhook-timestamp');
  const signature = headers.get('webhook-signature');
  // This fixture has exactly one active Standard Webhooks v1 signing secret.
  if (!uuid(id) || !/^\d{10}$/.test(timestamp ?? '') || !/^v1,[A-Za-z0-9+/]{43}=$/.test(signature ?? '') ||
      !Number.isFinite(now) || Math.abs(now - Number(timestamp) * 1000) > 60_000) throw rejected();
  const raw = await rawBody(request);
  const prefix = bytes.encode(id + '.' + timestamp + '.');
  const signed = new Uint8Array(prefix.length + raw.length);
  signed.set(prefix);
  signed.set(raw, prefix.length);
  if (btoa(atob(signature.slice(3))) !== signature.slice(3) ||
      !await crypto.subtle.verify('HMAC', await verificationKey, decode(signature.slice(3)), signed))
    throw rejected();
  return new TextDecoder('utf-8', { fatal: true }).decode(raw);
}

function envelope(raw, now) {
  const { metadata, user, email_data: mail } = JSON.parse(raw);
  const timestamp = Date.parse(metadata?.time);
  if (!uuid(metadata?.uuid) || metadata.name !== 'send-email' || typeof metadata.time !== 'string' ||
      !Number.isFinite(timestamp) || !/^[\x20-\x7e]+$/.test(user?.email) ||
      Math.abs(now - timestamp) > 60_000 || !uuid(user?.id) || typeof user.email !== 'string' ||
      typeof mail?.email_action_type !== 'string' || !Object.hasOwn(subjects, mail.email_action_type) ||
      typeof mail.token !== 'string' || !/^[0-9]{6}$/.test(mail.token)) throw rejected();
  const email = user.email.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._+-]{0,63}@example\.invalid$/.test(email)) throw rejected();
  return { email, event: metadata.uuid, subject: subjects[mail.email_action_type], code: mail.token };
}

export function createLocalDeliveryHook({ secret, ledgerKey, brokerKey, anonKey, fetchImpl = fetch, clock = Date.now }) {
  try {
    if (typeof anonKey !== 'string' || !anonKey || !secret?.startsWith('v1,whsec_') ||
        typeof ledgerKey !== 'string' || ledgerKey === secret.slice(9) || brokerKey === anonKey ||
        !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(brokerKey)) throw rejected();
    const claims = JSON.parse(atob(brokerKey.split('.')[1].replaceAll('-', '+').replaceAll('_', '/')));
    if (claims.role !== 'b2_delivery_broker') throw rejected();
  } catch { throw rejected(); }
  const verificationKey = importKey(secret.slice(9), 'verify');
  const taggingKey = importKey(ledgerKey, 'sign');
  const tag = async input => {
    const digest = await crypto.subtle.sign('HMAC', await taggingKey, bytes.encode(input));
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  };
  const keyTag = tag('delivery-key-v1');

  return async request => {
    if (request.method !== 'POST' || new URL(request.url).search ||
        request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json' ||
        Number(request.headers.get('content-length') ?? 0) > maxBytes) return response(400);
    const signal = AbortSignal.timeout(4000);
    let raw;
    try { raw = await authenticate(request, verificationKey, clock()); }
    catch { return response(401); }
    let message;
    try { message = envelope(raw, clock()); }
    catch { return response(400); }
    try {
      // GoTrue changes the signed header ID on each retry. The signed body and
      // metadata.uuid stay fixed within the invocation. Never persist the body.
      const operation = { p_event: message.event, p_recipient: await tag('recipient:' + message.email),
        p_binding: await tag('event:' + raw), p_key_tag: await keyTag };
      const rpc = async action => {
        const res = await fetchImpl('http://kong:8000/rest/v1/rpc/local_native_delivery', {
          method: 'POST', redirect: 'error', signal,
          headers: { apikey: anonKey, Authorization: 'Bearer ' + brokerKey, 'Content-Type': 'application/json',
            'Content-Profile': 'private_auth', 'Accept-Profile': 'private_auth' },
          body: JSON.stringify({ ...operation, p_action: action }),
        });
        if (!res.ok) throw rejected();
        return res.json();
      };
      const state = await rpc('reserve');
      if (state === 'sent') return response(204);
      // Auth parses a structured error on HTTP 200. A throttled hook must not
      // acknowledge a successful send, or request another delivery attempt.
      if (state === 'denied') return Response.json(
        { error: { http_code: 429, message: 'request_rejected' } }, { headers: fixed });
      if (state !== 'dispatch') return response(503);
      const mail = await fetchImpl('http://mailpit:8025/api/v1/send', {
        method: 'POST', redirect: 'error', signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ From: { Email: 'local@example.invalid' }, To: [{ Email: message.email }],
          Subject: message.subject, Text: 'Tio local verification code: ' + message.code }),
      });
      if (mail.status !== 200) throw rejected();
      const receipt = await mail.json();
      if (typeof receipt?.ID !== 'string' || !receipt.ID) throw rejected();
      let result;
      try { result = await rpc('finish'); }
      catch { result = await rpc('read'); }
      return response(result === 'sent' ? 204 : 503);
    } catch {
      // Uncertain dispatches stay pending. No plaintext, body or error logging.
      return response(503);
    }
  };
}

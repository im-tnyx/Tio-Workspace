import { createLocalHandlers } from './handlers.mjs';

const routes = Object.freeze({
  '/signup/request': 'requestSignupOtp',
  '/signup/verify': 'verifySignupOtp',
  '/signup/enroll': 'enrollPassword',
  '/recovery/request': 'requestRecoveryOtp',
  '/recovery/verify': 'verifyRecoveryOtp',
  '/recovery/reset': 'resetPassword',
});
const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers });
const readSmallJson = async request => {
  const reader = request.body?.getReader();
  if (!reader) throw new Error('invalid_request');
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 2048) throw new Error('request_too_large');
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
  const body = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
};

export function createEdgeHttpHandler(gateway) {
  const handlers = createLocalHandlers(gateway);
  return async request => {
    const route = new URL(request.url).pathname.replace(/^.*\/b2-auth/, '');
    const operation = routes[route];
    if (request.method !== 'POST' || !operation ||
        request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json' ||
        Number(request.headers.get('content-length') ?? 0) > 2048)
      return json(400, { error: 'request_rejected' });
    try {
      const result = await handlers[operation](await readSmallJson(request));
      return json(result.status, result.body);
    } catch { return json(400, { error: 'request_rejected' }); }
  };
}

const nativeWorkflows = Object.freeze({
  '/signup/request': ['request', 'signup'],
  '/signup/verify': ['verify', 'signup'],
  '/signup/enroll': ['complete', 'signup'],
  '/recovery/request': ['request', 'recovery'],
  '/recovery/verify': ['verify', 'recovery'],
  '/recovery/reset': ['complete', 'recovery'],
});

export function createNativeBrokerHttpHandler(broker, workflows, profile, resource, storage, delivery) {
  return async request => {
    const route = new URL(request.url).pathname.replace(/^.*\/b2-auth/, '');
    if (delivery && route === '/native/send-email') return delivery(request);
    if (workflows && request.method === 'GET' && route === '/native/otp-template') {
      return new Response('<p>Tio local verification code: {{ .Token }}</p>', {
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }
    if (request.method !== 'POST') return json(404, { error: 'request_rejected' });
    try {
      if (route.startsWith('/native/storage/')) {
        const action = route.slice('/native/storage/'.length);
        if (!storage || !['upload', 'download', 'cleanup', 'operation'].includes(action))
          return json(404, { error: 'request_rejected' });
        if (new URL(request.url).search || request.headers.has('range') ||
            request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
          return json(400, { error: 'request_rejected' });
        const token = /^Bearer (\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
        const result = await storage(action, token, await readSmallJson(request), request.signal);
        if (action === 'download') return result;
        return json(result?.state === 'pending' ? 202 : 200, result);
      }
      const resourceRoutes = { '/native/data/read': 'read', '/native/data/write': 'write',
        '/native/data/operation': 'operation', '/native/protected-fixture': 'edge', '/native/edge/authorize': 'edge' };
      if (Object.hasOwn(resourceRoutes, route)) {
        const token = /^Bearer (\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
        // Without the restriction-aware resource policy there is no protected
        // fixture authorization; setup endpoints remain available separately.
        if (!resource) return json(404, { error: 'request_rejected' });
        const method = resourceRoutes[route];
        if (method === 'read' || method === 'edge') return json(200, await resource[method](token));
        if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
          return json(400, { error: 'request_rejected' });
        return json(200, await resource[method](token, await readSmallJson(request)));
      }
      const profileRoutes = { '/native/profile': 'read', '/native/profile/save': 'save',
        '/native/profile/complete': 'complete', '/native/profile/operation': 'operation' };
      if (profile && Object.hasOwn(profileRoutes, route)) {
        const token = /^Bearer (\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
        const method = profileRoutes[route];
        if (method === 'read' || method === 'protectedResource') return json(200, await profile[method](token));
        if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
          return json(400, { error: 'request_rejected' });
        return json(200, await profile[method](token, await readSmallJson(request)));
      }
      if (route === '/native/session' || route === '/native/logout') {
        const token = /^Bearer (\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
        if (route === '/native/logout') {
          await broker.signOut(token);
          return new Response(null, { status: 204, headers });
        }
        return json(200, await broker.authorize(token));
      }
      const workflow = Object.hasOwn(nativeWorkflows, route) ? nativeWorkflows[route] : null;
      if (route === '/native/sign-in' || route === '/native/refresh' || (workflows && workflow)) {
        if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
          return json(400, { error: 'request_rejected' });
        const input = await readSmallJson(request);
        if (route === '/native/sign-in') return json(200, await broker.signIn(input));
        if (route === '/native/refresh') return json(200, await broker.refresh(input));
        const [operation, purpose] = workflow;
        return json(200, await workflows[operation](input, purpose));
      }
      return json(404, { error: 'request_rejected' });
    } catch (error) {
      const unavailable = (route === '/native/logout' && error?.message !== 'application_authorization_denied') ||
        error?.message === 'rpc_outcome_indeterminate';
      return json(unavailable ? 503 : 401, { error: 'request_rejected' });
    }
  };
}

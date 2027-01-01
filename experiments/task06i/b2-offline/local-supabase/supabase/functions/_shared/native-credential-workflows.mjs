import { validNewPassword } from './password-policy.mjs';

const encoder = new TextEncoder();
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const validId = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
const generic = () => ({ success: true, message: 'If eligible, an email has been sent' });
const denied = () => new Error('request_rejected');
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const digest = async handle => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(handle))));
const aad = ({ id, email, purpose, userId, sessionId }) => encoder.encode(JSON.stringify(
  [id, email, purpose, userId, sessionId],
));

function normalizeEmail(email, purpose) {
  if (purpose !== 'signup' && purpose !== 'recovery') throw denied();
  if (typeof email !== 'string' || email.length > 254 || !emailPattern.test(email.trim())) throw denied();
  return email.trim().toLowerCase();
}

export function createNativeCredentialWorkflows({ providerOrigin, anonKey, broker, store, sealKey, fetchImpl = fetch }) {
  if (providerOrigin !== 'http://auth:9999' || typeof anonKey !== 'string' || !anonKey ||
      !/^[a-f0-9]{64}$/.test(sealKey ?? '')) throw new Error('local_native_workflow_configuration_required');
  const key = crypto.subtle.importKey('raw', Uint8Array.from(sealKey.match(/../g), byte => parseInt(byte, 16)),
    'AES-GCM', false, ['encrypt', 'decrypt']);

  async function send(path, { method = 'POST', token, body } = {}) {
    return fetchImpl(`${providerOrigin}${path}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { apikey: anonKey, 'Content-Type': 'application/json',
        ...(token && { Authorization: `Bearer ${token}` }) },
      ...(body && { body: JSON.stringify(body) }),
    });
  }

  async function revoke(token) {
    const response = await send('/logout?scope=local', { token });
    if (response.status !== 204) throw denied();
  }

  async function seal(token, binding) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = new Uint8Array(await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aad(binding) }, await key, encoder.encode(token),
    ));
    return { iv: btoa(String.fromCharCode(...iv)), data: btoa(String.fromCharCode(...encrypted)) };
  }

  async function unseal(envelope, binding) {
    const bytes = value => Uint8Array.from(atob(value), character => character.charCodeAt(0));
    return new TextDecoder().decode(await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes(envelope.iv), additionalData: aad(binding) },
      await key, bytes(envelope.data),
    ));
  }

  return {
    async request({ email: input }, purpose) {
      const email = normalizeEmail(input, purpose);
      const started = performance.now();
      try {
        const id = await store.reserveNativeOtp(email, purpose);
        if (id === null) return generic();
        if (!validId(id)) throw denied();
        let outcome = 'quarantined';
        try {
          const response = await send(purpose === 'signup' ? '/otp' : '/recover', {
            body: { email, ...(purpose === 'signup' && { create_user: true }) },
          });
          if (response.ok) outcome = 'waiting';
          else if (response.status >= 400 && response.status < 500 && response.status !== 408) outcome = 'closed';
        } catch {
          // An unknown delivery outcome must not be followed by an automatic resend.
        }
        await store.moveNativeWorkflow(id, 'sending', outcome);
        return generic();
      } finally {
        const remaining = 750 - (performance.now() - started);
        if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
      }
    },
    async verify({ email: input, code }, purpose) {
      const email = normalizeEmail(input, purpose);
      if (typeof code !== 'string' || !/^[0-9]{6}$/.test(code)) throw denied();
      const id = await store.startNativeVerification(email, purpose);
      if (!validId(id)) throw denied();
      let token;
      let rejectedOtp = false;
      try {
        const response = await send('/verify', { body: { email, token: code, type: purpose } });
        if (!response.ok) {
          const error = await response.json();
          rejectedOtp = [400, 403].includes(response.status) && error.error_code === 'otp_expired';
          throw denied();
        }
        // Discard the provider refresh token. The temporary access token expires
        // on its original schedule and cannot be renewed by this workflow.
        token = (await response.json()).access_token;
        const identity = await broker.currentOtpSession(token);
        if (identity.email !== email) throw denied();
        const binding = { id, email, purpose, ...identity };
        const handle = crypto.randomUUID();
        if (await store.saveNativeWorkflow(binding, await digest(handle), await seal(token, binding)) !== true)
          throw denied();
        return { grantId: handle };
      } catch {
        if (typeof token === 'string') await revoke(token).catch(() => {});
        const moved = await store.moveNativeWorkflow(id, 'verifying', rejectedOtp ? 'wrong_code' : 'quarantined');
        if (moved !== true && !rejectedOtp)
          await store.moveNativeWorkflow(id, 'verified', 'quarantined');
        throw denied();
      }
    },
    async complete({ email: input, grantId, password }, purpose) {
      const email = normalizeEmail(input, purpose);
      if (!validId(grantId) || !validNewPassword(password)) throw denied();
      const claim = await store.claimNativeWorkflow(email, purpose, await digest(grantId));
      if (!claim) throw denied();
      const { id, user_id: userId, session_id: sessionId, sealed } = claim;
      let token;
      let revoked = false;
      try {
        token = await unseal(sealed, { id, email, purpose, userId, sessionId });
        const current = await broker.currentOtpSession(token);
        if (current.userId !== userId || current.sessionId !== sessionId || current.email !== email) throw denied();
        const updated = await send('/user', { method: 'PUT', token, body: { password } });
        if (!updated.ok || (await updated.json()).id !== userId) throw denied();
        await revoke(token);
        revoked = true;
        if (await store.moveNativeWorkflow(id, 'committing', 'closed') !== true) throw denied();
        return { completed: true, userId };
      } catch {
        if (token && !revoked) await revoke(token).catch(() => {});
        await store.moveNativeWorkflow(id, 'committing', 'quarantined');
        throw denied();
      }
    },
  };
}

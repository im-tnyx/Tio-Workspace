// Edge Function shaped local contracts. The route fixes purpose server-side.
import { Purpose } from './offline-auth.mjs';

const fields = (input, names) => {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(name => !names.includes(name))) throw new Error('invalid_request');
  return input;
};
const response = async work => {
  try { return { status: 200, body: await work() }; }
  catch { return { status: 400, body: { error: 'request_rejected' } }; }
};

export function createLocalHandlers(gateway) {
  return Object.freeze({
    requestSignupOtp: input => response(() => gateway.requestOtp({
      ...fields(input, ['email']), purpose: Purpose.signup,
    })),
    verifySignupOtp: input => response(() => gateway.verifyOtp({
      ...fields(input, ['email', 'code']), purpose: Purpose.signup,
    })),
    enrollPassword: input => response(() => gateway.enroll(
      fields(input, ['email', 'grantId', 'password']))),
    requestRecoveryOtp: input => response(() => gateway.requestOtp({
      ...fields(input, ['email']), purpose: Purpose.recovery,
    })),
    verifyRecoveryOtp: input => response(() => gateway.verifyOtp({
      ...fields(input, ['email', 'code']), purpose: Purpose.recovery,
    })),
    resetPassword: input => response(() => gateway.recover(
      fields(input, ['email', 'grantId', 'password']))),
  });
}

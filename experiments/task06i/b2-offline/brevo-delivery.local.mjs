// Offline contract model. Only the test intercepts the accepted hook's Mailpit body.
// No origin, credentials, transport, persistence or runtime configuration.
const sender = 'local@example.invalid';
const subjects = new Set(['Confirm your email address', 'Reset your password', 'Your local sign-in code']);

function exactFields(value, fields) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
}

export function previewBrevoRequest(raw) {
  if (typeof raw !== 'string' || raw.length > 512) return null;
  let mail;
  try { mail = JSON.parse(raw); }
  catch { return null; }
  if (!exactFields(mail, ['From', 'To', 'Subject', 'Text']) ||
      !exactFields(mail.From, ['Email']) || mail.From.Email !== sender ||
      !Array.isArray(mail.To) || mail.To.length !== 1 || !exactFields(mail.To[0], ['Email']) ||
      !subjects.has(mail.Subject) || typeof mail.Text !== 'string' ||
      !/^Tio local verification code: [0-9]{6}$/.test(mail.Text)) return null;
  const email = mail.To[0].Email;
  if (typeof email !== 'string' || !/^[a-z0-9][a-z0-9._+-]{0,63}@example\.invalid$/.test(email)) return null;

  // The hook uses JSON.stringify. Reject ambiguous duplicate keys or other encodings.
  if (JSON.stringify(mail) !== raw) return null;
  return Object.freeze({
    method: 'POST', path: '/v3/smtp/email',
    body: Object.freeze({
      sender: Object.freeze({ email: sender }),
      to: Object.freeze([Object.freeze({ email })]),
      subject: mail.Subject,
      textContent: mail.Text,
    }),
  });
}

// Only model the bracketed, single-message example. Receipt is not inbox delivery.
export function classifyBrevoReceipt(status, body) {
  if (status !== 201 || !exactFields(body, ['messageId'])) return 'pending';
  const id = body.messageId;
  return typeof id === 'string' && id.length <= 256 &&
    /^<[a-zA-Z0-9]+(?:[._+-][a-zA-Z0-9]+)*@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+>$/.test(id)
    ? 'accepted' : 'pending';
}

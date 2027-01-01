// Standalone development entry for a fresh, disposable B2 simulator only.
// Never imported by the application. Output is restricted to fixed stage names.
import { registerRootComponent } from 'expo';
import { randomUUID } from 'expo-crypto';
import { Paths, File } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { openDatabaseAsync } from 'expo-sqlite';
import { createLocalAuthTransport } from '../../../src/platform/auth/localAuthTransport';
import { localAuthConfig } from '../../../src/platform/auth/localAuthConfig';

const stageKey = 'tnyx.local-native-b2.probe';
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
let stage = 'CONFIG';
function requireProof(condition: unknown): asserts condition {
  if (!condition) throw new Error('proof_failed');
}
async function denied(work: () => Promise<unknown>, reason = /^device_locked$/) {
  try { await work(); } catch (error) {
    requireProof(error instanceof Error && reason.test(error.message));
    return;
  }
  throw new Error('unexpected_access');
}
async function assertEncrypted() {
  const name = 'b2-device-v1.db';
  const file = new File(Paths.document, name);
  requireProof(file.size >= 512);
  const handle = file.open();
  try { requireProof(!new TextDecoder().decode(await handle.readBytes(16)).startsWith('SQLite format 3')); }
  finally { await handle.close(); }
  const db = await openDatabaseAsync(name, { useNewConnection: true }, Paths.document.uri);
  try {
    requireProof((await db.getFirstAsync<{ cipher_version: string }>('PRAGMA cipher_version'))?.cipher_version);
    await denied(() => db.getFirstAsync('SELECT count(*) FROM sqlite_master'), /not a database|SQLITE_NOTADB/i);
  } finally { await db.closeAsync(); }
}

async function proof() {
  const config = localAuthConfig(__DEV__, process.env.EXPO_PUBLIC_AUTH_MODE,
    process.env.EXPO_PUBLIC_B2_API_URL, process.env.EXPO_PUBLIC_B2_ANON_KEY);
  requireProof(config?.nativeBroker && process.env.EXPO_PUBLIC_B2_DEVICE_PROBE === '1');
  const client = createLocalAuthTransport(config.url, config.key, true);
  const previous = await SecureStore.getItemAsync(stageKey, options);
  if (previous === 'finished') {
    stage = 'RETAINED';
    await denied(() => client.verifyOfflineDevice());
    await assertEncrypted();
    console.info('B2_PROOF_RETAINED_LOCK_PASS');
    return;
  }
  if (previous === 'created') {
    stage = 'REOPEN';
    // Remove the gateway reverse before this start, leaving Metro available.
    let reachable = true;
    try { await fetch(config.url, { signal: AbortSignal.timeout(3000) }); }
    catch { reachable = false; }
    requireProof(!reachable);
    requireProof(await client.verifyOfflineDevice() === 'local-only');
    await assertEncrypted();
    await SecureStore.setItemAsync(stageKey, 'offline', options);
    console.info('B2_PROOF_OFFLINE_PASS');
    return;
  }
  if (previous === 'offline') {
    stage = 'REVALIDATE';
    requireProof(await client.verifyDevice() === 'verified');
    stage = 'LOGOUT';
    await client.signOut();
    await denied(() => client.verifyOfflineDevice());
    await assertEncrypted();
    await SecureStore.setItemAsync(stageKey, 'finished', options);
    console.info('B2_PROOF_REVALIDATE_LOCK_PASS');
    return;
  }
  requireProof(previous === null && !new File(Paths.document, 'b2-device-v1.db').exists);
  await denied(() => client.verifyOfflineDevice());
  const email = 'device-' + randomUUID() + '@example.invalid';
  const password = 'Synthetic-' + randomUUID();
  stage = 'ENROLL';
  await client.edge('/signup/request', { email });
  let code: string | undefined;
  for (let n = 0; n < 40 && !code; n++) {
    const mail = 'http://127.0.0.1:55824/api/v1/';
    const inbox = await (await fetch(mail + 'messages')).json();
    const message = inbox.messages?.find((m: { To: { Address: string }[] }) =>
      m.To.some(to => to.Address === email));
    if (message) {
      const body = await (await fetch(mail + 'message/' + encodeURIComponent(message.ID))).json();
      code = /Tio local verification code: (\d{6})\b/.exec(body.Text || body.HTML)?.[1];
    }
    if (!code) await new Promise(resolve => setTimeout(resolve, 250));
  }
  requireProof(code);
  const { grantId } = await client.edge('/signup/verify', { email, code });
  requireProof(typeof grantId === 'string');
  await client.edge('/signup/enroll', { email, grantId, password });
  stage = 'INCOMPLETE';
  await client.signIn(email, password);
  await denied(() => client.verifyDevice());
  requireProof(!new File(Paths.document, 'b2-device-v1.db').exists);
  stage = 'PROFILE';
  const base = config.url + '/functions/v1/b2-auth/native/';
  async function post(path: string, payload: object, bearer: string) {
    const response = await fetch(base + path, { method: 'POST', headers: {
      apikey: config!.key, Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json',
    }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15000) });
    requireProof(response.ok);
    return response;
  }
  // Complete the synthetic profile in a distinct admitted session. Never
  // extract credentials from the persisted SDK session or expose them to UI.
  const session = await (await post('sign-in', { email, password }, config.key)).json();
  try {
    await post('profile/save', { operationId: randomUUID(), patch: { username: 'dev' + randomUUID().slice(0, 8),
      name: 'Synthetic', dob: '1990-02-28', sex: 'female' } }, session.access_token);
    await post('profile/complete', { operationId: randomUUID() }, session.access_token);
  } finally { await post('logout', {}, session.access_token); }
  stage = 'CREATE';
  requireProof(await client.verifyDevice() === 'verified');
  stage = 'CIPHER';
  await assertEncrypted();
  await SecureStore.setItemAsync(stageKey, 'created', options);
  console.info('B2_PROOF_CREATE_PASS');
}

registerRootComponent(() => null);
void proof().catch(() => console.info('B2_PROOF_FAIL_' + stage));

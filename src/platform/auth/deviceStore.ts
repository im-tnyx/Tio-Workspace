import { isAuthRetryableFetchError, type AuthError } from '@supabase/supabase-js';

// Development proof only. The returned decision is for the harness, never cloud authority.
export type Binding = {
  version: 1;
  owner: string;
  installation: string;
  key: string;
  phase: 'pending' | 'verified' | 'locked';
};

export interface DevicePorts {
  read(): Promise<string | null>;
  save(value: string): Promise<void>;
  randomHex(): Promise<string>;
  exists(): Promise<boolean>;
  // Open with a new connection, verify the encrypted marker and always close.
  check(binding: Binding, create: boolean): Promise<void>;
}

const uuid = (s: unknown): s is string => typeof s === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);
const secret = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const locked = () => new Error('device_locked');
class Unavailable extends Error {}
export const transientStatus = (status: number) => status === 408 || status === 429 ||
  (status >= 500 && status < 600);

export function checkSessionError(error: AuthError | null) {
  if (!error) return;
  if (isAuthRetryableFetchError(error) || transientStatus(error.status ?? 0)) throw new Unavailable();
  throw locked();
}

// Expiry triggers online refresh. It is deliberately not an offline TTL.
export function cachedSessionOwner(bound: string | null, saved: string | null) {
  if (!uuid(bound) || !saved) return null;
  try {
    const s = JSON.parse(saved);
    const token = (v: unknown) => typeof v === 'string' && /^\S+$/.test(v);
    return s?.user?.id === bound && token(s.access_token) && token(s.refresh_token) &&
      s.token_type === 'bearer' && Number.isSafeInteger(s.expires_at) && s.expires_at > 0
      ? bound : null;
  } catch { return null; }
}

export async function publishSession(current: () => boolean, accepts: () => Promise<boolean>,
  bind: () => Promise<void>, start: () => Promise<void>) {
  if (!current() || !await accepts() || !current()) throw locked();
  await bind();
  if (!current()) throw locked();
  await start();
  if (!current()) throw locked();
}

function decode(raw: string | null): Binding | null {
  if (raw === null) return null;
  const value = JSON.parse(raw);
  if (value?.version !== 1 || !uuid(value.owner) || !secret(value.key) || !secret(value.installation) ||
      value.key === value.installation || !['pending', 'verified', 'locked'].includes(value.phase)) throw locked();
  return value;
}

// One queue per installation, including across provider remounts. Closing the
// gate invalidates already queued work before an asynchronous sign-out begins.
export function createDeviceStore(ports: DevicePorts) {
  let epoch = 0;
  let queue = Promise.resolve();
  let offlineBlocked = false;
  function exclusive<T>(work: (current: () => void) => Promise<T>): Promise<T> {
    const expected = epoch;
    const current = () => { if (expected !== epoch) throw locked(); };
    const task = queue.then(async () => { current(); return work(current); });
    queue = task.then(() => {}, () => {});
    return task.catch(() => { throw locked(); });
  }
  async function persist(binding: Binding) {
    const encoded = JSON.stringify(binding);
    await ports.save(encoded);
    if (await ports.read() !== encoded) throw locked();
  }
  async function blockOffline() {
    const binding = decode(await ports.read());
    if (binding?.phase === 'verified') await persist({ ...binding, phase: 'locked' });
  }
  return {
    accepts(owner: string) {
      return exclusive(async current => {
        if (!uuid(owner)) return false;
        const binding = decode(await ports.read());
        const accepted = binding ? binding.owner === owner : !await ports.exists();
        current();
        return accepted;
      }).catch(() => false);
    },
    pause() { epoch++; },
    lock() {
      epoch++;
      offlineBlocked = true;
      // A subsequent pause must not cancel the durable logout.
      const task = queue.then(blockOffline);
      queue = task.catch(() => {});
      return task.catch(() => { throw locked(); });
    },
    online(authorize: () => Promise<string>) {
      return exclusive(async current => {
        // Only an explicit transport outage can retain a previous permit.
        // Queue the compensating lock before releasing the next caller.
        try {
          return await verify();
        } catch (error) {
          if (!(error instanceof Unavailable)) {
            offlineBlocked = true;
            await blockOffline();
          }
          throw locked();
        }
        async function verify() {
          const owner = await authorize();
          current();
          if (!uuid(owner)) throw locked();
          let binding = decode(await ports.read());
          const exists = await ports.exists();
          current();
          if (!binding) {
            if (exists) throw locked();
            const pending: Binding = { version: 1, owner, installation: await ports.randomHex(),
              key: await ports.randomHex(), phase: 'pending' };
            current();
            binding = decode(JSON.stringify(pending))!;
            await persist(binding);
          }
          if (binding.owner !== owner || (!exists && binding.phase !== 'pending')) throw locked();
          current();
          if (!exists) {
            await ports.check(binding, true);
            current();
            if (!await ports.exists()) throw locked();
          }
          // A pending record with a file may only resume by opening that file.
          current();
          await ports.check(binding, false);
          current();
          if (await authorize() !== owner || await ports.read() !== JSON.stringify(binding)) throw locked();
          current();
          if (binding.phase !== 'verified') await persist({ ...binding, phase: 'verified' });
          current();
          offlineBlocked = false;
          return 'verified' as const;
        }
      });
    },
    offline(boundSessionOwner: () => Promise<string | null>) {
      return exclusive(async current => {
        const binding = decode(await ports.read());
        if (offlineBlocked || binding?.phase !== 'verified' ||
            await boundSessionOwner() !== binding.owner || !await ports.exists()) throw locked();
        current();
        await ports.check(binding, false);
        current();
        if (await ports.read() !== JSON.stringify(binding)) throw locked();
        current();
        return 'local-only' as const;
      });
    },
  };
}

export async function eligibleDeviceOwner(origin: string, anon: string, bearer: string,
  perform: typeof fetch = fetch): Promise<string> {
  if (origin !== 'http://127.0.0.1:55821' || !bearer) throw locked();
  const call = async (path: string) => {
    const response = await perform(origin + '/functions/v1/b2-auth/native/' + path, {
      method: 'POST', redirect: 'error', headers: { apikey: anon, Authorization: 'Bearer ' + bearer },
      signal: AbortSignal.timeout(15000),
    }).catch(() => { throw new Unavailable(); });
    if (transientStatus(response.status)) throw new Unavailable();
    if (response.status !== 200 || response.redirected) throw locked();
    return response.json();
  };
  const session = await call('session');
  if (!uuid(session?.userId) || (await call('edge/authorize'))?.allowed !== true) throw locked();
  return session.userId;
}

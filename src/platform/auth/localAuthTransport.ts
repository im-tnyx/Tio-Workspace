import { createClient, processLock } from '@supabase/supabase-js';
import * as SecureStore from 'expo-secure-store';
import { boundSessionStorage, localBindingKey as bindingKey } from './boundSessionStorage';
import { foregroundRefresh } from './foregroundRefresh';
import { localNativeBrokerFetch } from './localNativeBrokerFetch';
import { cachedSessionOwner, checkSessionError, eligibleDeviceOwner, publishSession, transientStatus } from './deviceStore';
import { nativeDeviceStore } from './nativeDeviceStore';

// Dedicated synthetic development namespace; never the production binding.
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
export function createLocalAuthTransport(url: string, key: string, nativeBroker = false) {
  // Never initialize native SQLite in the preview or a release bundle.
  const device = __DEV__ && nativeBroker && process.env.EXPO_PUBLIC_AUTH_MODE === 'local-native-b2'
    ? nativeDeviceStore : null;
  const storageKey = nativeBroker ? 'tnyx.local-native-b2.session' : 'tnyx.local-b2.session';
  const client = createClient(url, key, { ...(nativeBroker && { global: { fetch: localNativeBrokerFetch(url) } }), auth: {
    storageKey, persistSession: true,
    detectSessionInUrl: false, autoRefreshToken: false, lock: processLock,
    storage: boundSessionStorage({
      getItem: name => SecureStore.getItemAsync(name, options),
      setItem: (name, value) => SecureStore.setItemAsync(name, value, options),
      removeItem: name => SecureStore.deleteItemAsync(name, options),
    }),
  } });
  const refresh = foregroundRefresh(() => client.auth.startAutoRefresh(),
    () => client.auth.stopAutoRefresh());
  let signingIn = false;
  async function verifyDevice() {
    if (!device) throw new Error('device_locked');
    return device.online(async () => {
      const bound = await SecureStore.getItemAsync(bindingKey, options);
      const { data, error } = await client.auth.getSession();
      checkSessionError(error);
      if (!bound || !data.session || data.session.user.id !== bound) throw new Error('device_locked');
      const owner = await eligibleDeviceOwner(url, key, data.session.access_token);
      if (owner !== bound) throw new Error('device_locked');
      return owner;
    });
  }
  async function signInBound(email: string, password: string) {
    const generation = refresh.current();
    const bound = await SecureStore.getItemAsync(bindingKey, options);
    if (generation !== refresh.current()) throw new Error('request_rejected');
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error || !data.user || !data.session) throw new Error('request_rejected');
    const owner = data.user.id;
    try {
      await publishSession(() => generation === refresh.current(),
        async () => (bound === null || bound === owner) && (!device || await device.accepts(owner)),
        async () => {
          await device?.lock();
          if (generation !== refresh.current()) throw new Error('request_rejected');
          await SecureStore.setItemAsync(bindingKey, owner, options);
        },
        () => refresh.start(generation));
    } catch {
      await refresh.invalidate();
      try {
        // Revoke using the newly issued token before the binding adapter discards it.
        const logout = nativeBroker ? '/functions/v1/b2-auth/native/logout' : '/auth/v1/logout?scope=local';
        const response = await fetch(`${url}${logout}`, {
          method: 'POST', headers: { apikey: key, Authorization: `Bearer ${data.session.access_token}` },
          signal: AbortSignal.timeout(15000),
        });
        if (response.status !== 204) throw new Error('request_rejected');
        if (__DEV__) console.info('LOCAL_B2_REJECTED_SESSION_LOGOUT_CONFIRMED');
      } finally {
        await Promise.all([client.auth.signOut({ scope: 'local' }), device?.lock()]);
      }
      throw new Error('request_rejected');
    }
  }
  return {
    // Test-harness only. DevelopmentAuth exposes neither capability to the UI.
    verifyDevice,
    async verifyOfflineDevice() {
      if (!device) throw new Error('device_locked');
      return device.offline(async () => {
        const bound = await SecureStore.getItemAsync(bindingKey, options);
        const saved = await SecureStore.getItemAsync(storageKey, options);
        return cachedSessionOwner(bound, saved);
      });
    },
    async edge(path: string, body: Record<string, string>): Promise<Record<string, unknown>> {
      const response = await fetch(`${url}/functions/v1/b2-auth${path}`, {
        method: 'POST', headers: { apikey: key, Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json' }, body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error('request_rejected');
      return response.json();
    },
    async signIn(email: string, password: string) {
      if (signingIn) throw new Error('request_rejected');
      signingIn = true;
      try { await signInBound(email, password); }
      finally { signingIn = false; }
    },
    async signOut() {
      // Fence pending foreground checks before removing the local session.
      const invalidated = refresh.invalidate();
      const [{ error }] = await Promise.all([client.auth.signOut({ scope: 'local' }), device?.lock(), invalidated]);
      if (error) throw new Error('request_rejected');
      if (__DEV__) console.info('LOCAL_B2_LOCAL_SIGNOUT_COMPLETED');
    },
    async resume() {
      const generation = refresh.enter();
      // Online provider readback is required before resuming refresh. A temporary
      // network failure retains storage but supplies no new authorization.
      const bound = await SecureStore.getItemAsync(bindingKey, options);
      if (!bound) return;
      const { data, error } = await client.auth.getUser();
      if (error || !data.user) {
        if (generation === refresh.current() && (!error || error.status === 401 || error.status === 403))
          await device?.lock();
        if (__DEV__ && generation === refresh.current()) console.info('LOCAL_B2_SESSION_UNVERIFIED');
        return;
      }
      if (data.user.id !== bound) {
        await device?.lock();
        await client.auth.signOut({ scope: 'local' });
        return;
      }
      if (nativeBroker) {
        const { data: session, error: sessionError } = await client.auth.getSession();
        if (sessionError || !session.session) return;
        const current = await fetch(`${url}/functions/v1/b2-auth/native/session`, {
          method: 'POST', headers: { apikey: key, Authorization: `Bearer ${session.session.access_token}` },
          signal: AbortSignal.timeout(15000),
        });
        if (transientStatus(current.status)) return;
        if (current.status !== 200 || (await current.json().catch(() => null))?.userId !== bound) {
          if (generation === refresh.current()) await device?.lock();
          return;
        }
      }
      await refresh.start(generation);
      // Development-only outcome, never storage contents, tokens or identity.
      if (__DEV__ && generation === refresh.current()) console.info('LOCAL_B2_BOUND_SESSION_VERIFIED');
    },
    pause() { device?.pause(); return refresh.pause(); },
  };
}

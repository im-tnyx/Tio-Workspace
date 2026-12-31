import { createClient, processLock } from '@supabase/supabase-js';
import * as SecureStore from 'expo-secure-store';
import { boundSessionStorage, localBindingKey as bindingKey } from './boundSessionStorage';
import { foregroundRefresh } from './foregroundRefresh';
import { localNativeBrokerFetch } from './localNativeBrokerFetch';

// Dedicated synthetic development namespace; never the production binding.
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
export function createLocalAuthTransport(url: string, key: string, nativeBroker = false) {
  const client = createClient(url, key, { ...(nativeBroker && { global: { fetch: localNativeBrokerFetch(url) } }), auth: {
    storageKey: nativeBroker ? 'tnyx.local-native-b2.session' : 'tnyx.local-b2.session', persistSession: true,
    detectSessionInUrl: false, autoRefreshToken: false, lock: processLock,
    storage: boundSessionStorage({
      getItem: name => SecureStore.getItemAsync(name, options),
      setItem: (name, value) => SecureStore.setItemAsync(name, value, options),
      removeItem: name => SecureStore.deleteItemAsync(name, options),
    }),
  } });
  const refresh = foregroundRefresh(() => client.auth.startAutoRefresh(),
    () => client.auth.stopAutoRefresh());
  return {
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
      const bound = await SecureStore.getItemAsync(bindingKey, options);
      const { data, error } = await client.auth.signInWithPassword({ email, password });
      if (error || !data.user || !data.session) throw new Error('request_rejected');
      if (bound && bound !== data.user.id) {
        await refresh.invalidate();
        try {
          // The binding adapter discards this session on read. Revoke it using
          // the just-issued token before the SDK loses access to that token.
          const logout = nativeBroker ? '/functions/v1/b2-auth/native/logout' : '/auth/v1/logout?scope=local';
          const response = await fetch(`${url}${logout}`, {
            method: 'POST', headers: { apikey: key,
              Authorization: `Bearer ${data.session.access_token}` },
            signal: AbortSignal.timeout(15000),
          });
          if (response.status !== 204) throw new Error('request_rejected');
          if (__DEV__) console.info('LOCAL_B2_REJECTED_SESSION_LOGOUT_CONFIRMED');
        } finally {
          await client.auth.signOut({ scope: 'local' });
        }
        throw new Error('request_rejected');
      }
      try {
        await SecureStore.setItemAsync(bindingKey, data.user.id, options);
        await refresh.start(refresh.current());
      } catch {
        await client.auth.signOut({ scope: 'local' });
        throw new Error('request_rejected');
      }
    },
    async signOut() {
      // Fence pending foreground checks before removing the local session.
      await refresh.invalidate();
      const { error } = await client.auth.signOut({ scope: 'local' });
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
        if (__DEV__ && generation === refresh.current()) console.info('LOCAL_B2_SESSION_UNVERIFIED');
        return;
      }
      if (data.user.id !== bound) {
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
        if (!current.ok || (await current.json()).userId !== bound) return;
      }
      await refresh.start(generation);
      // Development-only outcome, never storage contents, tokens or identity.
      if (__DEV__ && generation === refresh.current()) console.info('LOCAL_B2_BOUND_SESSION_VERIFIED');
    },
    pause: () => refresh.pause(),
  };
}

import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { AppState } from 'react-native';
import { DevelopmentAuthContext } from '@/features/onboarding/application/DevelopmentAuthContext';
import { DevelopmentAuth } from '@/features/onboarding/application/developmentAuth';
import { localAuthConfig } from '@/platform/auth/localAuthConfig';
import { createLocalAuthTransport } from '@/platform/auth/localAuthTransport';

export function DevelopmentAuthProvider({ children }: { children: ReactNode }) {
  const [runtime] = useState(() => {
    const config = localAuthConfig(__DEV__, process.env.EXPO_PUBLIC_AUTH_MODE,
      process.env.EXPO_PUBLIC_B2_API_URL, process.env.EXPO_PUBLIC_B2_ANON_KEY);
    if (!config) return null;
    const transport = createLocalAuthTransport(config.url, config.key, config.nativeBroker);
    return { auth: new DevelopmentAuth(transport), transport };
  });
  useEffect(() => {
    if (!runtime) return;
    const update = (state: string | null | undefined) => {
      if (state === 'active') void runtime.transport.resume().catch(() => {});
      else { runtime.auth.clear(); void runtime.transport.pause(); }
    };
    update(AppState.currentState);
    const listener = AppState.addEventListener('change', update);
    return () => { listener.remove(); runtime.auth.clear(); void runtime.transport.pause(); };
  }, [runtime]);
  return <DevelopmentAuthContext.Provider value={runtime?.auth ?? null}>
    {children}
  </DevelopmentAuthContext.Provider>;
}

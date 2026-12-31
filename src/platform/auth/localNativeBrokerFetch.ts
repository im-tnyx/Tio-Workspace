export function localNativeBrokerFetch(origin: string, perform: typeof fetch = fetch): typeof fetch {
  return (input, init) => {
    // The Supabase Auth SDK passes string URLs and RequestInit to its fetcher.
    if (typeof input !== 'string' || init?.method !== 'POST') return perform(input, init);
    const tokenUrl = `${origin}/auth/v1/token?grant_type=`;
    if (input === `${tokenUrl}password`)
      return perform(`${origin}/functions/v1/b2-auth/native/sign-in`, init);
    if (input === `${tokenUrl}refresh_token`)
      return perform(`${origin}/functions/v1/b2-auth/native/refresh`, init);
    if (input === `${origin}/auth/v1/logout?scope=local`)
      return perform(`${origin}/functions/v1/b2-auth/native/logout`, init);
    return perform(input, init);
  };
}

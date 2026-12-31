export function localAuthConfig(development: boolean, mode?: string, url?: string, key?: string) {
  if (!development || (mode !== 'local-b2' && mode !== 'local-native-b2')) return null;
  if (url !== 'http://127.0.0.1:55821') throw new Error('LOCAL_B2_URL_REQUIRED');
  try {
    const claims = JSON.parse(atob((key ?? '').split('.')[1].replaceAll('-', '+').replaceAll('_', '/')));
    if (claims.role !== 'anon') throw new Error();
  } catch { throw new Error('LOCAL_B2_PUBLIC_ANON_KEY_REQUIRED'); }
  return { url, key: key!, nativeBroker: mode === 'local-native-b2' };
}

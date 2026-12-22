interface SecureStorage {
  getItem(name: string): Promise<string | null>;
  setItem(name: string, value: string): Promise<void>;
  removeItem(name: string): Promise<void>;
}
export const localBindingKey = 'tnyx.local-b2.bound-user';
export function boundSessionStorage(storage: SecureStorage) {
  return {
    ...storage,
    async getItem(name: string) {
      const value = await storage.getItem(name);
      if (!value) return null;
      const bound = await storage.getItem(localBindingKey);
      try {
        if (!bound || JSON.parse(value).user?.id !== bound) throw new Error();
      } catch {
        await storage.removeItem(name);
        return null;
      }
      return value;
    },
  };
}

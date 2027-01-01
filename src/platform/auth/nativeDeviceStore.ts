import { getRandomBytesAsync } from 'expo-crypto';
import { Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { createDeviceStore, type DevicePorts } from './deviceStore';

const vault = 'tnyx.local-native-b2.device.v1';
const database = 'b2-device-v1.db';
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const sentinel = 'TNYX_LOCAL_SYNTHETIC_V1';

function exists() {
  // Listing must succeed. An inaccessible directory is not an empty installation.
  const files = Paths.document.list();
  const present = files.some(file => file.name === database);
  if (!present && files.some(file => file.name.startsWith(database + '-'))) throw new Error('orphan_store');
  return present;
}

const ports: DevicePorts = {
  read: () => SecureStore.getItemAsync(vault, options),
  save: value => SecureStore.setItemAsync(vault, value, options),
  async randomHex() {
    const bytes = await getRandomBytesAsync(32);
    try { return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join(''); }
    finally { bytes.fill(0); }
  },
  async exists() { return exists(); },
  async check(binding, create) {
    if (exists() === create || !/^[a-f0-9]{64}$/.test(binding.key)) throw new Error('device_locked');
    // A new handle avoids the connection cache and development inspector.
    const { openDatabaseAsync } = await import('expo-sqlite');
    const db = await openDatabaseAsync(database, { useNewConnection: true }, Paths.document.uri);
    try {
      const cipher = await db.getFirstAsync<{ cipher_version: string }>('PRAGMA cipher_version');
      if (!cipher?.cipher_version?.trim()) throw new Error('cipher_unavailable');
      // SQLCipher key pragmas do not accept bind parameters. Only validated
      // fixed-width native random hex is interpolated. Never log SQL or errors.
      await db.execAsync(`PRAGMA key = "x'${binding.key}'"`);
      if (create) {
        await db.withTransactionAsync(async () => {
          await db.execAsync(`CREATE TABLE device_safety (
            id INTEGER PRIMARY KEY CHECK(id = 1), version INTEGER NOT NULL,
            owner TEXT NOT NULL, installation TEXT NOT NULL, sentinel TEXT NOT NULL)`);
          await db.runAsync('INSERT INTO device_safety VALUES(1, ?, ?, ?, ?)',
            binding.version, binding.owner, binding.installation, sentinel);
        });
      }
      const row = await db.getFirstAsync<{ version: number; owner: string; installation: string; sentinel: string }>(
        'SELECT version, owner, installation, sentinel FROM device_safety WHERE id = 1');
      if (!row || row.version !== binding.version || row.owner !== binding.owner ||
          row.installation !== binding.installation || row.sentinel !== sentinel) throw new Error('device_locked');
    } finally {
      await db.closeAsync();
    }
  },
};

export const nativeDeviceStore = createDeviceStore(ports);

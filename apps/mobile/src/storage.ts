import * as SQLite from 'expo-sqlite';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';

const secureOptions:SecureStore.SecureStoreOptions={keychainAccessible:SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY};
let database: Promise<SQLite.SQLiteDatabase> | undefined;
async function db() {
  if (!database) database = (async () => {
    const opened = await SQLite.openDatabaseAsync('reeknee-preview.db');
    const cipher = await opened.getFirstAsync('PRAGMA cipher_version');
    if (!cipher) throw new Error('This build needs SQLCipher. Use a native development build, or the web preview.');
    let key = await SecureStore.getItemAsync('reeknee.database.key',secureOptions);
    if (!key) { key = Crypto.randomUUID().replaceAll('-', '') + Crypto.randomUUID().replaceAll('-', ''); }
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('The local database key is invalid.');
    // Re-save existing keys with device-only accessibility without changing the key.
    await SecureStore.setItemAsync('reeknee.database.key',key,secureOptions);
    await opened.execAsync(`PRAGMA key = "x'${key}'";`);
    await opened.execAsync('CREATE TABLE IF NOT EXISTS app_cache (key TEXT PRIMARY KEY, value TEXT NOT NULL);');
    return opened;
  })();
  return database;
}
export async function readValue<T>(key: string): Promise<T | null> {
  if (key === 'session') { const value = await SecureStore.getItemAsync('reeknee.session',secureOptions); return value ? JSON.parse(value) : null; }
  const row = await (await db()).getFirstAsync<{ value: string }>('SELECT value FROM app_cache WHERE key = ?', key);
  return row ? JSON.parse(row.value) : null;
}
export async function writeValue(key: string, value: unknown): Promise<void> {
  if (key === 'session') { if (value === null) await SecureStore.deleteItemAsync('reeknee.session',secureOptions); else await SecureStore.setItemAsync('reeknee.session', JSON.stringify(value),secureOptions); return; }
  if (value === null) await (await db()).runAsync('DELETE FROM app_cache WHERE key = ?', key);
  else await (await db()).runAsync('INSERT INTO app_cache (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value));
}

import { DatabaseSync } from 'node:sqlite';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { MemoryProviderCache } from './cache.ts';

/** Where the checks on a route, and the photos found of a place, are kept. In memory unless a file is opened below. */
export type SavedChecks = Pick<MemoryProviderCache<unknown>, 'get' | 'set'>;

/**
 * Keeps those answers in a file, so a restart doesn't ask for them all again. The file is its own, not the trip
 * database: it can be deleted at any time and stays out of backups. A file that can't be used costs a new check, never an error.
 */
export function openSavedChecks(path: string, now: () => number = Date.now, maxEntries = 2000): (SavedChecks & { close(): void }) | undefined {
  try {
    const db = new DatabaseSync(path);
    db.exec('PRAGMA busy_timeout = 5000; CREATE TABLE IF NOT EXISTS saved_checks (key TEXT PRIMARY KEY NOT NULL, expires_at INTEGER NOT NULL, value BLOB NOT NULL);');
    return {
      get(key) {
        try {
          const row = db.prepare('SELECT value FROM saved_checks WHERE key = ? AND expires_at > ?').get(key, now()) as { value: Uint8Array } | undefined;
          return row && JSON.parse(gunzipSync(row.value).toString('utf8'));
        } catch { return undefined; }
      },
      set(key, value, ttlMs) {
        try {
          db.prepare('INSERT OR REPLACE INTO saved_checks (key, expires_at, value) VALUES (?, ?, ?)').run(key, now() + ttlMs, gzipSync(JSON.stringify(value)));
          db.prepare('DELETE FROM saved_checks WHERE expires_at <= ? OR key NOT IN (SELECT key FROM saved_checks ORDER BY expires_at DESC LIMIT ?)').run(now(), maxEntries);
        } catch (error) { console.warn(`Provider answer not saved: ${error instanceof Error ? error.message : 'failed'}`); }
      },
      close() { db.close(); },
    };
  } catch (error) {
    console.warn(`Provider answers are kept in memory only: ${error instanceof Error ? error.message : 'failed'}`);
    return undefined;
  }
}

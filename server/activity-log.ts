import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export type ActivityEventType =
  | 'sign_in'
  | 'account_created'
  | 'account_claimed'
  | 'password_reset'
  | 'settings_changed'
  | 'ban_added'
  | 'ban_removed'
  | 'backup_created'
  | 'scheduled_backup_created'
  | 'api_key_created'
  | 'api_key_removed'
  | 'api_key_used'
  | 'garage_updated'
  | 'trip_sharing_changed'
  | 'trip_deleted'
  | 'trip_changed_by_admin';
export interface ActivityEventInput {
  type: ActivityEventType;
  actorId?: string;
  actorName?: string;
  ip?: string;
  summary: string;
  metadata?: Record<string, unknown>;
  createdAt?: string;
}
export interface ActivityEvent extends ActivityEventInput {
  id: string;
  createdAt: string;
}
export interface ActivityLogStore {
  record(event: ActivityEventInput): ActivityEvent;
  list(limit?: number): ActivityEvent[];
  close(): void;
}
const EVENT_TYPES = new Set<ActivityEventType>([
  'sign_in', 'account_created', 'account_claimed', 'password_reset', 'settings_changed',
  'ban_added', 'ban_removed', 'backup_created', 'scheduled_backup_created', 'api_key_created', 'api_key_removed', 'api_key_used', 'garage_updated',
  'trip_sharing_changed', 'trip_deleted', 'trip_changed_by_admin',
]);
type EventRow = {
  id: string; type: ActivityEventType; actor_id: string | null; actor_name: string | null;
  ip: string | null; summary: string; metadata_json: string | null; created_at: string;
};
function fromRow(row: EventRow): ActivityEvent {
  let metadata: Record<string, unknown> | undefined;
  if (row.metadata_json) {
    try {
      const parsed: unknown = JSON.parse(row.metadata_json);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) metadata = parsed as Record<string, unknown>;
    } catch { /* Ignore malformed historical metadata rather than breaking the activity page. */ }
  }
  return {
    id: row.id, type: row.type, ...(row.actor_id ? { actorId: row.actor_id } : {}),
    ...(row.actor_name ? { actorName: row.actor_name } : {}), ...(row.ip ? { ip: row.ip } : {}),
    summary: row.summary, ...(metadata ? { metadata } : {}), createdAt: row.created_at,
  };
}

/** Small, bounded audit trail. Callers must pass setting names, never setting values or secrets. */
export function openActivityLogStore(databasePath: string): ActivityLogStore {
  const db = new DatabaseSync(databasePath);
  try {
    db.exec(`PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS trip_activity_log (
        id TEXT PRIMARY KEY NOT NULL,
        type TEXT NOT NULL,
        actor_id TEXT,
        actor_name TEXT,
        ip TEXT,
        summary TEXT NOT NULL CHECK (length(summary) <= 240),
        metadata_json TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS trip_activity_log_created_idx
        ON trip_activity_log(created_at DESC, id DESC);`);
  } catch (error) { db.close(); throw error; }
  const insert = db.prepare(`INSERT INTO trip_activity_log
    (id, type, actor_id, actor_name, ip, summary, metadata_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const select = db.prepare('SELECT * FROM trip_activity_log ORDER BY created_at DESC, id DESC LIMIT ?');
  const prune = db.prepare(`DELETE FROM trip_activity_log WHERE id IN (
    SELECT id FROM trip_activity_log ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET 5000
  )`);
  return {
    record(event) {
      if (!EVENT_TYPES.has(event.type)) throw new TypeError('Activity event type is invalid.');
      const text = event.summary.trim();
      if (!text) throw new RangeError('Activity summary must be between 1 and 240 characters.');
      const summary = text.length > 240 ? text.slice(0, 239) + '…' : text; // a long summary is cut, never a reason to lose the event
      const metadata = event.metadata === undefined ? null : JSON.stringify(event.metadata);
      if (metadata && metadata.length > 8192) throw new RangeError('Activity metadata is too large.');
      const createdAt = event.createdAt ?? new Date().toISOString();
      if (!Number.isFinite(Date.parse(createdAt))) throw new RangeError('Activity timestamp is invalid.');
      const value: ActivityEvent = {
        id: randomUUID(), type: event.type, ...(event.actorId ? { actorId: event.actorId.slice(0, 100) } : {}),
        ...(event.actorName ? { actorName: event.actorName.slice(0, 80) } : {}),
        ...(event.ip ? { ip: event.ip.slice(0, 64) } : {}), summary,
        ...(event.metadata ? { metadata: event.metadata } : {}), createdAt,
      };
      insert.run(value.id, value.type, value.actorId ?? null, value.actorName ?? null,
        value.ip ?? null, value.summary, metadata, value.createdAt);
      prune.run();
      return value;
    },
    list(limit = 100) {
      const bounded = Number.isFinite(limit) ? Math.max(1, Math.min(100, Math.floor(limit))) : 100;
      return (select.all(bounded) as EventRow[]).map(fromRow);
    },
    close() { db.close(); },
  };
}

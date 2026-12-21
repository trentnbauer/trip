import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../lib/i18n.ts';
import type { Auth } from './auth.ts';
import type { ActivityLogStore } from './activity-log.ts';

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}

/** Admin-only activity feed. Auth.handle has already checked the session and role. */
export function handleActivityLogApi(req: IncomingMessage, res: ServerResponse, store?: ActivityLogStore, auth?: Auth): boolean {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname !== '/api/admin/activity') return false;
  const user = auth?.userFor(req);
  if (!auth || user?.role !== 'admin') {
    send(res, 403, { error: tl('Administrator access is required.') });
    return true;
  }
  if (!store) { send(res, 503, { error: tl('Activity log is unavailable.') }); return true; }
  if (req.method !== 'GET') { res.writeHead(405, { allow: 'GET' }).end(); return true; }
  const rawLimit = url.searchParams.get('limit');
  const limit = rawLimit === null ? 100 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    send(res, 400, { error: tl('Activity log limit must be between 1 and 100.') });
    return true;
  }
  send(res, 200, { events: store.list(limit) });
  return true;
}

import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl, tlog } from '../lib/i18n.ts';
import type { Auth } from './auth.ts';
import { aiLogFile, readAiLog } from './providers/ai-log.ts';
import type { SettingsService } from './settings.ts';

const MAX_ENTRIES = 100;

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}

/** What the AI answered lately and what became of it. Admins only, since it holds everyone's requests and places. */
export async function handleAiLogApi(req: IncomingMessage, res: ServerResponse, settings?: SettingsService, auth?: Auth): Promise<boolean> {
  if (new URL(req.url ?? '/', 'http://localhost').pathname !== '/api/admin/ai-log') return false;
  if (!settings || auth?.userFor(req)?.role !== 'admin') { send(res, 403, { error: tl('Administrator access is required.') }); return true; }
  if (req.method !== 'GET') { res.writeHead(405, { allow: 'GET' }).end(); return true; }
  try {
    const entries = await readAiLog(aiLogFile(settings.environment()), MAX_ENTRIES);
    send(res, 200, { entries: entries.map(entry => entry.type === 'result'
      ? { ...entry, suggestions: entry.suggestions.map(({ name, outcome }) => ({ name, outcome: tlog(outcome) })) } : entry) });
  } catch (error) {
    console.warn(`AI log not read: ${error instanceof Error ? error.message : 'failed'}`);
    send(res, 503, { error: tl('The AI log couldn’t be read.') });
  }
  return true;
}

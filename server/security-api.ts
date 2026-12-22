import { BlockList, isIP } from 'node:net';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl, tx } from '../lib/i18n.ts';

export interface SecurityAdminService {
  status(): Promise<Record<string, unknown>>;
  test(): Promise<Record<string, unknown>>;
  decisions(): Promise<unknown[]>;
  add(ip: string, duration: string, reason: string): Promise<void>;
  remove(id: string): Promise<void>;
  fail2banBans(): Promise<unknown[]>;
  fail2banActivity(): Promise<unknown[]>;
  activity(): Promise<unknown[]>;
  health(): Promise<Record<string, unknown>>;
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}
async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') throw new RangeError(tl('Content-Type must be application/json'));
  let size = 0; const chunks: Buffer[] = [];
  for await (const chunk of req) { size += chunk.length; if (size > 16 * 1024) throw new RangeError(tl('Request body is too large')); chunks.push(Buffer.from(chunk)); }
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new RangeError(tl('Invalid JSON request body')); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new RangeError(tl('Validation failed'));
  return parsed as Record<string, unknown>;
}

/** One address can be written several ways (::ffff:192.0.2.1, 2001:DB8:0::1). */
function sameAddress(a: string, b: string): boolean {
  const list = new BlockList(), kind = (ip: string) => isIP(ip) === 6 ? 'ipv6' : 'ipv4';
  list.addAddress(a, kind(a));
  return list.check(b, kind(b));
}

/** Admin-only status and local CrowdSec blocklist APIs. Auth.handle guards /api/admin before this handler runs. */
export async function handleSecurityAdminApi(req: IncomingMessage, res: ServerResponse, service?: SecurityAdminService, onActivity?: (req: IncomingMessage, event: { type: 'ban_added' | 'ban_removed'; targetIp?: string; duration?: string; decisionId?: string }) => void, ownIp?: string): Promise<boolean> {
  let path = new URL(req.url ?? '/', 'http://localhost').pathname;
  while (path.endsWith('/')) path = path.slice(0, -1);
  if (!path.startsWith('/api/admin/security')) return false;
  if (!service) { send(res, 503, { error: tl('Security status is unavailable') }); return true; }
  try {
    if (path === '/api/admin/security/health' && req.method === 'GET') {
      send(res, 200, await service.health()); return true;
    }
    if (path === '/api/admin/security/activity' && req.method === 'GET') {
      send(res, 200, await service.activity()); return true;
    }
    if (path === '/api/admin/security/status' && req.method === 'GET') {
      send(res, 200, await service.status()); return true;
    }
    if (path === '/api/admin/security/test' && req.method === 'POST') {
      send(res, 200, await service.test()); return true;
    }
    if (path === '/api/admin/security/decisions' && req.method === 'GET') {
      send(res, 200, await service.decisions()); return true;
    }
    if (path === '/api/admin/security/decisions' && req.method === 'POST') {
      const input = await body(req);
      const ip = typeof input.ip === 'string' ? input.ip.trim() : '';
      const duration = typeof input.duration === 'string' ? input.duration : '24h';
      const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 100) : '';
      if (!isIP(ip) || !['4h', '24h', '168h', '720h', '8760h'].includes(duration)) throw new RangeError(tl('Enter a valid IP address and ban duration.'));
      if (ownIp && sameAddress(ip, ownIp)) throw new RangeError(tl('This is your own address. Blocking it would lock you out.'));
      await service.add(ip, duration, reason || 'Blocked in Trip');
      onActivity?.(req, { type: 'ban_added', targetIp: ip, duration });
      send(res, 201, { ok: true }); return true;
    }
    const removePrefix = '/api/admin/security/decisions/';
    if (path.startsWith(removePrefix) && req.method === 'DELETE') {
      const id = path.slice(removePrefix.length);
      if (!id || id.includes('/')) throw new RangeError(tl('Invalid decision ID.'));
      await service.remove(decodeURIComponent(id));
      onActivity?.(req, { type: 'ban_removed', decisionId: id });
      send(res, 200, { ok: true }); return true;
    }
    if (path === '/api/admin/security/fail2ban/bans' && req.method === 'GET') {
      send(res, 200, await service.fail2banBans()); return true;
    }
    if (path === '/api/admin/security/fail2ban/activity' && req.method === 'GET') {
      send(res, 200, await service.fail2banActivity()); return true;
    }
    if (path.startsWith('/api/admin/security/')) { res.writeHead(405, { allow: 'GET, POST, DELETE' }).end(); return true; }
    send(res, 404, { error: tl('Not found') }); return true;
  } catch (error) {
    if (error instanceof RangeError) send(res, 400, { error: tx(error.message) });
    else send(res, 503, { error: error instanceof Error ? error.message : tl('Security service error') });
    return true;
  }
}

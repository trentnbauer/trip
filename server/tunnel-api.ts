import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../lib/i18n.ts';

export interface TunnelAdminService {
  status(): Record<string, unknown>;
  update(values: Record<string, unknown>): Promise<Record<string, unknown>>;
  test(): Promise<{ ok: boolean; error?: string }>;
}
const send = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
};
async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') throw new RangeError(tl('Content-Type must be application/json'));
  let size = 0; const chunks: Buffer[] = [];
  for await (const chunk of req) { size += chunk.length; if (size > 16 * 1024) throw new RangeError(tl('Request body is too large')); chunks.push(Buffer.from(chunk)); }
  let value: unknown;
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new RangeError(tl('Invalid JSON request body')); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new RangeError(tl('Validation failed'));
  return value as Record<string, unknown>;
}

/** Admin-only Cloudflare Tunnel management API. Auth.handle guards /api/admin routes. */
export async function handleTunnelAdminApi(req: IncomingMessage, res: ServerResponse, service?: TunnelAdminService, onUpdate?: (req: IncomingMessage, keys: string[]) => void): Promise<boolean> {
  const path = new URL(req.url || '/', 'http://localhost').pathname.replace(/\/+$/, '');
  if (path !== '/api/admin/tunnel' && path !== '/api/admin/tunnel/test') return false;
  if (!service) { send(res, 503, { error: tl('Cloudflare Tunnel management is unavailable') }); return true; }
  try {
    if (path === '/api/admin/tunnel' && req.method === 'GET') { send(res, 200, service.status()); return true; }
    if (path === '/api/admin/tunnel' && req.method === 'PUT') {
      const values = await readBody(req);
      const result = await service.update(values);
      onUpdate?.(req, Object.keys(values));
      send(res, 200, result); return true;
    }
    if (path === '/api/admin/tunnel/test' && req.method === 'POST') {
      const result = await service.test();
      send(res, result.ok ? 200 : 503, result); return true;
    }
    res.writeHead(405, { allow: path.endsWith('/test') ? 'POST' : 'GET, PUT' }).end();
    return true;
  } catch (error) {
    send(res, error instanceof RangeError ? 400 : 503, { error: error instanceof Error ? error.message : tl('Cloudflare Tunnel error') });
    return true;
  }
}

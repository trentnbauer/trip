import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import type { AppUser, TripShare, TripSharing, TripStore } from './store.ts';
import { newShareToken, SHARE_LINK_PREFIX } from './share-link.ts';

/** What a signed-in person may do with a trip. Undefined: they can't see it. */
export type TripAccess = 'owner' | 'edit' | 'view';

/** Owners and admins can do anything; trips made before sharing (no owner) stay open to everyone, as they were. */
export function accessTo(sharing: TripSharing, user: AppUser): TripAccess | undefined {
  if (sharing.ownerId === user.id) return 'owner';
  if (sharing.ownerId === null || user.role === 'admin') return 'edit';
  return sharing.shares.find(share => share.userId === user.id)?.access;
}
const canManage = (sharing: TripSharing, user: AppUser) => sharing.ownerId === null || sharing.ownerId === user.id || user.role === 'admin';

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') return undefined;
  let text = '';
  for await (const chunk of req) { text += chunk; if (text.length > 20000) return undefined; }
  try { return JSON.parse(text); } catch { return undefined; }
}

function parseShares(body: unknown, users: Map<string, AppUser>, ownerId: string): TripShare[] | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => k !== 'shares')) return undefined;
  const list = (body as { shares?: unknown }).shares;
  if (!Array.isArray(list) || list.length > 200) return undefined;
  const seen = new Set<string>();
  const out: TripShare[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return undefined;
    const { userId, access } = item as Record<string, unknown>;
    if (typeof userId !== 'string' || !users.has(userId) || userId === ownerId || seen.has(userId) || (access !== 'view' && access !== 'edit')) return undefined;
    seen.add(userId);
    out.push({ userId, access });
  }
  return out;
}

/**
 * Guards every /api/trips/:id route for a signed-in person, and answers /api/trips/:id/sharing.
 * Returns true when it answered the request. Trips someone can't see answer 404, so their names don't leak.
 */
export async function guardTripRequest(req: IncomingMessage, res: ServerResponse, store: TripStore | undefined, user: AppUser | undefined): Promise<boolean> {
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '');
  const match = /^\/api\/trips\/([^/]+)(\/.*)?$/.exec(pathname);
  if (!match || !store || (!user && match[2] !== '/share-link' && match[2] !== '/sharing')) return false;
  let tripId: string;
  try { tripId = decodeURIComponent(match[1]); } catch { return false; }
  const sharing = store.listTripSharing().get(tripId);
  if (!sharing) return false;
  // No user: sign-in is off, so everyone can do everything, including making a link.
  const access = user ? accessTo(sharing, user) : 'edit';
  if (!access) { send(res, 404, { error: tl('Not found') }); return true; }
  if (match[2] === '/share-link') {
    if (user && !canManage(sharing, user)) { send(res, 403, { error: tl('Only the trip’s owner or an admin can change who sees it.') }); return true; }
    if (req.method === 'POST') {
      // Optional {expiresInDays: 1–365}; no body or {} makes a link that works until it is turned off.
      const body = req.headers['content-length'] === '0' || !req.headers['content-type'] ? {} : await readBody(req);
      const days = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>).expiresInDays : NaN;
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => k !== 'expiresInDays')
        || (days !== undefined && (!Number.isInteger(days) || (days as number) < 1 || (days as number) > 365))) {
        send(res, 400, { error: tl('A link can last from 1 to 365 days, or until you turn it off.') }); return true;
      }
      // A new link replaces the old one, which stops working. The token is shown this once.
      const { token, hash } = newShareToken();
      const expiresAt = days === undefined ? undefined : new Date(Date.now() + (days as number) * 864e5).toISOString();
      store.setShareLinkHash(tripId, hash, expiresAt);
      send(res, 201, { path: SHARE_LINK_PREFIX + token, ...(expiresAt ? { expiresAt } : {}) });
      return true;
    }
    if (req.method === 'DELETE') { store.setShareLinkHash(tripId, null); res.writeHead(204).end(); return true; }
    res.writeHead(405, { allow: 'POST, DELETE' }).end();
    return true;
  }
  if (!user) {
    if (req.method !== 'GET') { send(res, 409, { error: tl('Sign-in is off on this server, so everyone who can reach it sees every trip.') }); return true; }
    send(res, 200, { signInOff: true, ownerId: null, access: 'edit', canManage: false, link: sharing.link, ...(sharing.linkExpiresAt ? { linkExpiresAt: sharing.linkExpiresAt } : {}), shares: [] });
    return true;
  }
  if (match[2] === '/sharing') {
    const manage = canManage(sharing, user);
    if (req.method === 'PUT') {
      if (!manage) { send(res, 403, { error: tl('Only the trip’s owner or an admin can change who sees it.') }); return true; }
      const users = new Map(store.listUsers().map(u => [u.id, u]));
      const ownerId = sharing.ownerId ?? user.id;
      const shares = parseShares(await readBody(req), users, ownerId);
      if (!shares) { send(res, 400, { error: tl('Validation failed') }); return true; }
      // Saving the list of an ownerless trip makes it private to whoever saved it, plus that list.
      if (sharing.ownerId === null) store.setTripOwner(tripId, user.id);
      store.setTripShares(tripId, shares);
      return sendSharing(res, store, tripId, user);
    }
    if (req.method !== 'GET') { res.writeHead(405, { allow: 'GET, PUT' }).end(); return true; }
    return sendSharing(res, store, tripId, user);
  }
  // Deleting the whole trip is for its owner or an admin: someone it is shared with can change it, not remove it for everyone.
  if (!match[2] && req.method === 'DELETE' && !canManage(sharing, user)) {
    send(res, 403, { error: tl('Only the trip’s owner or an admin can delete it.') });
    return true;
  }
  if (access === 'view' && req.method !== 'GET' && req.method !== 'HEAD') {
    send(res, 403, { error: tl('You can view this trip but not change it.') });
    return true;
  }
  return false;
}

function sendSharing(res: ServerResponse, store: TripStore, tripId: string, user: AppUser): true {
  const sharing = store.listTripSharing().get(tripId)!;
  const users = store.listUsers();
  const name = (id: string) => users.find(u => u.id === id)?.name ?? tl('Removed person');
  const manage = canManage(sharing, user);
  send(res, 200, {
    ownerId: sharing.ownerId, ...(sharing.ownerId ? { ownerName: name(sharing.ownerId) } : {}),
    access: accessTo(sharing, user), canManage: manage, link: sharing.link, ...(sharing.linkExpiresAt ? { linkExpiresAt: sharing.linkExpiresAt } : {}),
    shares: sharing.shares.map(s => ({ ...s, name: name(s.userId) })),
    // Only someone who can share the trip gets the list of people to pick from.
    ...(manage ? { people: users.filter(u => u.id !== (sharing.ownerId ?? user.id)).map(u => ({ id: u.id, name: u.name })) } : {}),
  });
  return true;
}

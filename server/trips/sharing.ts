import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl, tx } from '../../lib/i18n.ts';
import type { ActivityEventInput } from '../activity-log.ts';
import type { AppUser, ShareLinkKind, ShareLinkState, TripShare, TripSharing, TripStore } from './store.ts';
import type { SecretBox } from '../settings.ts';
import { DRIVE_EXTRAS, type DriveExtra } from './shared-drive.ts';
import { newShareToken, readBody, SHARE_LINK_PREFIX } from './share-link.ts';

/** What a signed-in person may do with a trip. Undefined: they can't see it. */
export type TripAccess = 'owner' | 'edit' | 'view';

/** Owners and admins can do anything; trips made before sharing (no owner) stay open to everyone, as they were. */
export function accessTo(sharing: TripSharing, user: AppUser): TripAccess | undefined {
  if (sharing.ownerId === user.id) return 'owner';
  if (sharing.ownerId === null || user.role === 'admin') return 'edit';
  return sharing.shares.find(share => share.userId === user.id)?.access;
}
const canManage = (sharing: TripSharing, user: AppUser) => sharing.ownerId === null || sharing.ownerId === user.id || user.role === 'admin';

/** What people are called when sharing: their display name, or the name they sign in with if they have none or someone else goes by the same one. */
function shareNames(users: readonly AppUser[]): Map<string, string> {
  const taken = (u: AppUser) => users.some(o => o.id !== u.id && [o.name, o.displayName].some(n => n?.trim().toLowerCase() === u.displayName?.trim().toLowerCase()));
  return new Map(users.map(u => [u.id, u.displayName && !taken(u) ? u.displayName : u.name]));
}

/** What a link to a finished drive shows, or undefined when it isn't a list of things it can. */
const parseDrive = (value: unknown) => Array.isArray(value) && value.length <= DRIVE_EXTRAS.length && value.every(x => DRIVE_EXTRAS.includes(x)) ? [...new Set(value as DriveExtra[])] : undefined;

type LogActivity = (event: Pick<ActivityEventInput, 'type' | 'summary' | 'metadata'>) => void;
// An admin's edits to someone else's trip are logged once an hour per trip, so a planning session doesn't push everything else out of the log.
const adminEdits = new Map<string, number>();
const HOUR_MS = 3_600_000;

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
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
 * Returns true when it answered the request. Trips someone can't see answer 404, the same as trips that don't exist.
 * Sharing changes, deletions and an admin's edits to someone else's trip go to the activity log.
 */
export async function guardTripRequest(req: IncomingMessage, res: ServerResponse, store: TripStore | undefined, user: AppUser | undefined, log: LogActivity = () => {}, box?: SecretBox): Promise<boolean> {
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '');
  const match = /^\/api\/trips\/([^/]+)(\/.*)?$/.exec(pathname);
  if (!match || !store || (!user && match[2] !== '/share-link' && match[2] !== '/codriver-link' && match[2] !== '/sharing')) return false;
  let tripId: string;
  try { tripId = decodeURIComponent(match[1]); } catch { return false; }
  const sharing = store.listTripSharing().get(tripId);
  if (!sharing) { if (!user) return false; send(res, 404, { error: tl('Not found') }); return true; }
  // No user: sign-in is off, so everyone can do everything, including making a link.
  const access = user ? accessTo(sharing, user) : 'edit';
  if (!access) { send(res, 404, { error: tl('Not found') }); return true; }
  const name = store.get(tripId)?.name ?? '';
  if (match[2] === '/share-link' || match[2] === '/codriver-link') {
    const kind: ShareLinkKind = match[2] === '/share-link' ? 'share' : 'codriver';
    if (user && !canManage(sharing, user)) { send(res, 403, { error: tl('Only the trip’s owner or an admin can change who sees it.') }); return true; }
    if (req.method === 'POST') {
      // Optional {expiresInDays: 1–365, showHome: boolean, drive: ['photos', 'notes', 'costs']}. drive: the link is for the finished drive, which never shows home; no body or {} makes a link that works until it is turned off and shows only the town of the start and end.
      const body = req.headers['content-length'] === '0' || !req.headers['content-type'] ? {} : await readBody(req);
      const { expiresInDays: days, showHome, drive } = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => k !== 'expiresInDays' && k !== 'showHome' && k !== 'drive')
        || (showHome !== undefined && typeof showHome !== 'boolean')
        || (drive !== undefined && (kind !== 'share' || showHome || !parseDrive(drive)))
        || (days !== undefined && (!Number.isInteger(days) || (days as number) < 1 || (days as number) > 365))) {
        send(res, 400, { error: tl('A link can last from 1 to 365 days, or until you turn it off.') }); return true;
      }
      // A new link replaces the old one, which stops working. It is looked up by hash; the sealed copy is only for showing it again to whoever manages sharing.
      const { token, hash } = newShareToken();
      const expiresAt = days === undefined ? undefined : new Date(Date.now() + (days as number) * 864e5).toISOString();
      store.setShareLinkHash(tripId, hash, expiresAt, showHome === true, box?.seal(token), kind, parseDrive(drive));
      log({ type: 'trip_sharing_changed', summary: kind === 'share' ? tx('Made a read-only link for {trip}', { trip: name }) : tx('Made a co-driver link for {trip}', { trip: name }), metadata: { tripId } });
      send(res, 201, { path: SHARE_LINK_PREFIX + token, ...(expiresAt ? { expiresAt } : {}) });
      return true;
    }
    if (req.method === 'PATCH' && kind === 'share') {
      const body = await readBody(req) as { drive?: unknown } | undefined, drive = body && typeof body === 'object' && Object.keys(body).every(k => k === 'drive') ? parseDrive(body.drive) : undefined;
      if (!drive) { send(res, 400, { error: tl('Validation failed') }); return true; }
      if (!store.setShareLinkDrive(tripId, drive)) { send(res, 404, { error: tl('Not found') }); return true; }
      log({ type: 'trip_sharing_changed', summary: tx('Changed what the link to {trip} shows', { trip: name }), metadata: { tripId } });
      res.writeHead(204).end(); return true;
    }
    if (req.method === 'DELETE') {
      store.setShareLinkHash(tripId, null, undefined, undefined, undefined, kind);
      log({ type: 'trip_sharing_changed', summary: kind === 'share' ? tx('Turned off the read-only link for {trip}', { trip: name }) : tx('Turned off the co-driver link for {trip}', { trip: name }), metadata: { tripId } });
      res.writeHead(204).end(); return true;
    }
    res.writeHead(405, { allow: kind === 'share' ? 'POST, PATCH, DELETE' : 'POST, DELETE' }).end();
    return true;
  }
  if (!user) {
    if (req.method !== 'GET') { send(res, 409, { error: tl('Sign-in is off on this server, so everyone who can reach it sees every trip.') }); return true; }
    send(res, 200, { signInOff: true, ownerId: null, access: 'edit', canManage: false, ...linkInfo(sharing, box), coDriver: linkInfo(sharing.coDriver, box), shares: [] });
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
      log({ type: 'trip_sharing_changed', summary: tx('Changed who can see {trip}', { trip: name }), metadata: { tripId, people: shares.length } });
      return sendSharing(res, store, tripId, user, box);
    }
    if (req.method !== 'GET') { res.writeHead(405, { allow: 'GET, PUT' }).end(); return true; }
    return sendSharing(res, store, tripId, user, box);
  }
  // Deleting the whole trip is for its owner or an admin: someone it is shared with can change it, not remove it for everyone.
  if (!match[2] && req.method === 'DELETE' && !canManage(sharing, user)) {
    send(res, 403, { error: tl('Only the trip’s owner or an admin can delete it.') });
    return true;
  }
  // Old versions hold notes and stops taken out since, maybe before the trip was shared.
  if (access === 'view' && /^\/(revisions\/|removed-stops)/.test(match[2] ?? '')) {
    send(res, 403, { error: tl('Only people who can change this trip can open its old versions.') });
    return true;
  }
  if (access === 'view' && req.method !== 'GET' && req.method !== 'HEAD') {
    send(res, 403, { error: tl('You can view this trip but not change it.') });
    return true;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const deleting = !match[2] && req.method === 'DELETE';
    const othersTrip = user.role === 'admin' && sharing.ownerId !== null && sharing.ownerId !== user.id && !sharing.shares.some(s => s.userId === user.id && s.access === 'edit');
    if (deleting || othersTrip) res.once('finish', () => {
      if (res.statusCode >= 400) return;
      if (deleting) { log({ type: 'trip_deleted', summary: tx('Deleted {trip}', { trip: name }), metadata: { tripId } }); return; }
      const key = user.id + ' ' + tripId, now = Date.now();
      if (now - (adminEdits.get(key) ?? 0) < HOUR_MS) return;
      if (adminEdits.size > 1000) adminEdits.clear();
      adminEdits.set(key, now);
      log({ type: 'trip_changed_by_admin', summary: tx('Changed {trip}, which belongs to someone else', { trip: name }), metadata: { tripId, ownerId: sharing.ownerId } });
    });
  }
  return false;
}

/** One of the trip's links, with its address when a box is given to open it: only for someone who may make or turn off the link. */
function linkInfo(sharing: ShareLinkState, box?: SecretBox) {
  const token = sharing.linkSealed ? box?.open(sharing.linkSealed) : undefined;
  return { link: sharing.link, ...(sharing.linkExpiresAt ? { linkExpiresAt: sharing.linkExpiresAt } : {}), ...(sharing.linkShowsHome ? { linkShowsHome: true } : {}), ...(sharing.linkDrive ? { linkDrive: sharing.linkDrive } : {}), ...(token ? { linkPath: SHARE_LINK_PREFIX + token } : {}) };
}

function sendSharing(res: ServerResponse, store: TripStore, tripId: string, user: AppUser, box?: SecretBox): true {
  const sharing = store.listTripSharing().get(tripId)!;
  const users = store.listUsers();
  const names = shareNames(users), name = (id: string) => names.get(id) ?? tl('Removed person');
  const manage = canManage(sharing, user);
  send(res, 200, {
    ownerId: sharing.ownerId, ...(sharing.ownerId ? { ownerName: name(sharing.ownerId) } : {}),
    access: accessTo(sharing, user), canManage: manage, ...linkInfo(sharing, manage ? box : undefined), coDriver: linkInfo(sharing.coDriver, manage ? box : undefined),
    shares: sharing.shares.map(s => ({ ...s, name: name(s.userId) })),
    // Only someone who can share the trip gets the list of people to pick from.
    ...(manage ? { people: users.filter(u => u.id !== (sharing.ownerId ?? user.id)).map(u => ({ id: u.id, name: name(u.id) })) } : {}),
  });
  return true;
}

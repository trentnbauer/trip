import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { lang, tl } from '../../lib/i18n.ts';
import { logProviderFailure, type ProviderApiOptions } from '../providers/api.ts';
import { isProviderResponse, routeAsNearAsPossible } from '../providers/contracts.ts';
import { rateLimiter } from '../rate-limit.ts';
import { validTimestamp } from './journal.ts';
import type { Location, Trip } from './model.ts';
import { dayPoints, driveBetween, STRAIGHT_LINE } from './route-refresh.ts';
import { sharedDrive, sharedPhoto, type DriveStores } from './shared-drive.ts';
import type { TripStore } from './store.ts';

/** The public pages besides /healthz, and the two things a co-driver link may ask for. Cloudflare Access lets this path through too (server/tunnel.ts). */
export const SHARE_LINK_PREFIX = '/shared/';
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export const hashShareToken = (token: string) => createHash('sha256').update(token).digest('hex');
/** A new link token: 256 random bits. Looked up by its hash. */
export function newShareToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashShareToken(token) };
}

export const esc = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const radians = (degrees: number) => degrees * Math.PI / 180;
export const metresApart = (a: Location, b: Location) => Math.hypot(radians(b.latitude - a.latitude), radians(b.longitude - a.longitude) * Math.cos(radians(a.latitude))) * 6_371_000;
/** Within 300 m of where the trip starts or ends, which is often home. Left out of shared copies unless asked. */
export const nearHome = (trip: Trip, l: Location) => [trip.startLocation, ...(trip.endLocation ? [trip.endLocation] : [])].some(h => metresApart(h, l) <= 300);
// The planner's own files, under /shared/ too, so they need no sign-in and Cloudflare Access lets them through. No token is as short as their names.
const web = (file: string) => readFileSync(new URL('../../web/' + file, import.meta.url), 'utf8');
const ASSETS = new Map([['styles.css', 'text/css'], ['phone.css', 'text/css'], ['polyline.js', 'text/javascript'], ['hours.js', 'text/javascript'], ['map.js', 'text/javascript'], ['shared.js', 'text/javascript'], ['app.js', 'text/javascript'], ['favicon.svg', 'image/svg+xml']]
  .map(([file, type]) => { const content = web(file); return [SHARE_LINK_PREFIX + file, { type, content, address: `${SHARE_LINK_PREFIX}${file}?v=${createHash('sha256').update(content).digest('hex').slice(0, 12)}` }]; }));
const asset = (file: string) => ASSETS.get(SHARE_LINK_PREFIX + file)!.address;
/** web/index.html as a read-only link shows it: the same page without the admin's files. {title}, {data} and {lang} are filled in for each trip. */
const planner = web('index.html')
  .replace(/^.*admin-panels\.(?:css|js).*\n/gm, '')
  .replace(/(src|href)="\/([\w-]+\.(?:js|css|svg))"/g, (_, attribute: string, file: string) => `${attribute}="${asset(file)}"`)
  .replace('<html lang="en">', '<html lang="{lang}">')
  .replace(/<title>.*<\/title>/, '<meta name="robots" content="noindex">\n  <title>{title}</title>')
  .replace('<body class="signed-out">', '<body class="signed-out shared">\n  <script type="application/json" id="shared-trip">{data}</script>')
  .replace(/( *)(<script defer src="[^"]*\/app\.js)/, `$1<script defer src="${asset('shared.js')}"></script>\n$1$2`);
const themeScript = /<script>([\s\S]*?)<\/script\s*>/i.exec(planner)![1];
const MAPLIBRE = 'https://unpkg.com/maplibre-gl@5.24.1/dist/maplibre-gl';
const PLANNER_CSP = `script-src 'self' ${MAPLIBRE}.js 'sha256-${createHash('sha256').update(themeScript).digest('base64')}'; style-src 'self' 'unsafe-inline' ${MAPLIBRE}.css https://fonts.googleapis.com; font-src https://fonts.gstatic.com; worker-src blob:; connect-src https://tiles.openfreemap.org; img-src 'self' data: blob:`;
// A co-driver link also asks this server for routes and saves visits.
const CO_DRIVER_CSP = PLANNER_CSP.replace('connect-src ', "connect-src 'self' ");

function send(res: ServerResponse, status: number, html: string, policy = "style-src 'unsafe-inline'"): void {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer',
    'content-security-policy': `default-src 'none'; ${policy}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  }).end(html);
}
export const page = (title: string, body: string) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>
:root{color-scheme:light dark;--bg:#f5f7f4;--card:#fff;--text:#14201a;--muted:#5d6b63;--line:#dfe5e1;--accent:#2a63d4}
@media (prefers-color-scheme:dark){:root{--bg:#101512;--card:#181f1b;--text:#e7eee9;--muted:#9aa8a0;--line:#2a332e;--accent:#7aa5ff}}
body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 system-ui,sans-serif}main{max-width:720px;margin:0 auto;padding:24px 16px 48px}
h1{margin:0 0 4px;font-size:26px}h2{margin:0;font-size:15px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}.muted{color:var(--muted);font-size:13px}
section{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px 16px;margin-top:14px}ol{margin:10px 0 0;padding-left:22px}li{margin:6px 0}
a{color:var(--accent)}.head{display:flex;justify-content:space-between;gap:12px;align-items:baseline;flex-wrap:wrap}
</style></head><body><main>${body}</main></body></html>`;

/** A JSON body of up to 20,000 characters, or undefined. */
export async function readBody(req: IncomingMessage): Promise<unknown> {
  if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') return undefined;
  let text = '';
  for await (const chunk of req) { text += chunk; if (text.length > 20000) return undefined; }
  try { return JSON.parse(text); } catch { return undefined; }
}
function sendJson(res: ServerResponse, status: number, body: unknown): true {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }).end(JSON.stringify(body));
  return true;
}

type Point = Pick<Location, 'label' | 'latitude' | 'longitude'>;
export const place = (l: Location): Point => ({ label: l.label, latitude: l.latitude, longitude: l.longitude });
const minutes = (seconds = 0) => Math.ceil(seconds / 60);
/** What a promise gives, or undefined once it has taken too long: someone is waiting for the page. A slow answer is still cached for the next time. */
export async function soon<T>(asked: Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([asked, new Promise<undefined>(resolve => { timer = setTimeout(resolve, 8000, undefined); })]).finally(() => clearTimeout(timer));
}
/** The middle of the town or suburb a place is in, as the address search has it. Undefined when that isn't known. */
export async function townOf({ latitude, longitude }: Location, geocoding: ProviderApiOptions['geocoding']): Promise<Point | undefined> {
  try {
    const found = geocoding?.reverse && (await soon(geocoding.reverse({ latitude, longitude })))?.data[0];
    return found && place(found);
  } catch (error) { logProviderFailure('town of a shared trip', error); return undefined; }
}
/** Whoever a trip belongs to decides about toll roads, as in the planner. */
export const routeOptions = (store: TripStore, trip: Trip) => {
  const owner = store.listTripSharing().get(trip.id)?.ownerId;
  return { avoidTolls: !owner || store.getUserPreferences(owner).avoidTolls !== false, roadSurface: trip.preferences.roadSurface };
};
/** A stop's id on a co-driver link. It stays the same when the plan changes, so a visit is never saved on another stop, and says nothing about the real one. */
const coDriverStopId = (token: string, dayId: string, stopId: string) => createHash('sha256').update([token, dayId, stopId].join(' ')).digest('base64url').slice(0, 22);
/** A trip that is over is only shown: a co-driver link has nothing left to do. */
const canDrive = (trip: Trip) => trip.status !== 'completed' && trip.status !== 'archived';
/** The stops a link shows, in order, each with its day. */
const shownStops = (store: TripStore, trip: Trip, showHome: boolean) => store.listDays(trip.id)
  .flatMap(day => store.listDayStops(day.id).map(({ stop }) => ({ day, stop }))).filter(({ stop }) => showHome || !nearHome(trip, stop.location));

// Per link. Every visit also saves a version of the trip, so these are kept to more than a day out needs and no more.
const visitLimit = rateLimiter(100, 1000, 3_600_000), routeLimit = rateLimiter(30, 1000), photoLimit = rateLimiter(600, 1000);
// These take the server real work each time: a photo is drawn again, and a drive's page reads every recorded track.
const wholePhotoLimit = rateLimiter(120, 1000), driveLimit = rateLimiter(60, 1000);

/** PATCH /shared/:token/visited and POST /shared/:token/route: all that a co-driver link may do. */
async function handleCoDriver(req: IncomingMessage, res: ServerResponse, token: string, action: string, store: TripStore | undefined, providers: ProviderApiOptions): Promise<true> {
  const method = action === 'visited' ? 'PATCH' : 'POST';
  if (req.method !== method) { res.writeHead(405, { allow: method }).end(); return true; }
  const body = await readBody(req) as Record<string, any> | undefined;
  const hash = hashShareToken(token), tripId = store?.tripIdForShareLink(hash, 'codriver'), trip = tripId ? store!.get(tripId) : undefined;
  if (!trip) return sendJson(res, 403, { error: tl('This link was turned off, replaced or has run out. Ask whoever sent it for a new one.') });
  if (!canDrive(trip)) return sendJson(res, 403, { error: tl('This trip is finished, so its stops can’t be changed from this link.') });
  if (!body || typeof body !== 'object' || Array.isArray(body)) return sendJson(res, 400, { error: tl('Validation failed') });
  const stops = shownStops(store!, trip, !!store!.listTripSharing().get(trip.id)?.coDriver.linkShowsHome);
  const tooMany = () => { res.setHeader('retry-after', '60'); return sendJson(res, 429, { error: tl('Too many requests. Try again shortly.') }); };
  if (action === 'visited') {
    if (typeof body.stop !== 'string' || typeof body.visited !== 'boolean' || (body.visitedAt !== undefined && (typeof body.visitedAt !== 'string' || !validTimestamp(body.visitedAt)))) return sendJson(res, 400, { error: tl('Validation failed') });
    const found = stops.find(({ day, stop }) => coDriverStopId(token, day.id, stop.id) === body.stop);
    if (!found) return sendJson(res, 404, { error: tl('Not found') });
    if (visitLimit.over(hash)) return tooMany();
    const association = store!.setStopVisited(found.day.id, found.stop.id, body.visited, body.visitedAt);
    return association ? sendJson(res, 200, { association: { visitedAt: association.visitedAt } }) : sendJson(res, 404, { error: tl('Not found') });
  }
  // From anywhere, but only to a stop of this trip, so a link isn't a routing service for everyone.
  const position = (l: any): l is Location => typeof l?.latitude === 'number' && Math.abs(l.latitude) <= 90 && typeof l.longitude === 'number' && Math.abs(l.longitude) <= 180;
  if (!position(body.from) || !position(body.to)) return sendJson(res, 400, { error: tl('Validation failed') });
  const to = stops.find(({ stop }) => metresApart(stop.location, body.to) < 1)?.stop.location;
  if (!to) return sendJson(res, 404, { error: tl('Not found') });
  if (!providers.routing) return sendJson(res, 503, { error: tl('Routing provider is not configured on this server.'), notConfigured: true });
  if (routeLimit.over(hash)) return tooMany();
  try {
    const route = await routeAsNearAsPossible(providers.routing, { label: '', latitude: body.from.latitude, longitude: body.from.longitude }, to, routeOptions(store!, trip));
    if (!isProviderResponse(route)) throw new Error('Provider returned an invalid response envelope.');
    return sendJson(res, 200, route);
  } catch (error) {
    logProviderFailure('route', error);
    return sendJson(res, 503, { error: tl('The routing service isn’t answering right now. Try again in a minute.') });
  }
}

function sendPlanner(res: ServerResponse, trip: Trip, data: unknown, policy = PLANNER_CSP): void {
  const fill: Record<string, string> = { lang: lang(), title: esc(trip.name), data: JSON.stringify(data).replace(/</g, '\\u003c') };
  send(res, 200, planner.replace(/\{(lang|title|data)\}/g, (_, key: string) => fill[key]), policy);
}
/** What a read-only link shows of the finished drive; undefined when it was made for the plan, or the trip isn't finished. */
const finishedDrive = (trip: Trip, store: TripStore, kept: DriveStores) => !canDrive(trip) && kept.completionStore?.get(trip.id).outcome ? store.listTripSharing().get(trip.id)?.linkDrive : undefined;

/** GET /shared/:token/photos/:name/original and /thumbnail: a photo on the page of a finished drive. */
async function handleSharedPhoto(req: IncomingMessage, res: ServerResponse, token: string, [name, size, ...more]: string[], store: TripStore | undefined, kept: DriveStores): Promise<true> {
  const hash = hashShareToken(token), tripId = store?.tripIdForShareLink(hash), trip = tripId ? store!.get(tripId) : undefined;
  if (trip && (photoLimit.over(hash) || (size !== 'thumbnail' && wholePhotoLimit.over(hash)))) { res.setHeader('retry-after', '60'); return sendJson(res, 429, { error: tl('Too many requests. Try again shortly.') }); }
  const photo = trip && !more.length && (size === 'original' || size === 'thumbnail') && finishedDrive(trip, store!, kept)?.includes('photos')
    ? await sharedPhoto(token, name, size === 'thumbnail', store!, trip, kept) : undefined;
  if (!photo) return sendJson(res, 404, { error: tl('Not found') });
  res.writeHead(200, { 'content-type': 'image/webp', 'content-length': photo.byteLength, 'cache-control': 'private, max-age=300', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'" }).end(req.method === 'HEAD' ? undefined : photo);
  return true;
}

/**
 * GET /shared/:token: a trip's plan for someone without an account. No notes, journal, photos or tracks. Where it starts and ends is shown as the
 * middle of the town, with the drives and times worked out from there, unless the link was made to show the exact places; without an address
 * search to find the town they are left out. Stops near them are always left out. The map's data has none of it either.
 * A link made for a finished drive shows the drive's page instead (shared-drive.ts), for as long as the trip is finished.
 * A co-driver link is the same page, with driving mode and Mark visited. Returns true when it answered.
 */
export async function handleSharedTripPage(req: IncomingMessage, res: ServerResponse, store: TripStore | undefined, providers: ProviderApiOptions = {}, kept: DriveStores = {}): Promise<boolean> {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;
  if (!path.startsWith(SHARE_LINK_PREFIX)) return false;
  const [token, action, ...more] = path.slice(SHARE_LINK_PREFIX.length).split('/');
  if (TOKEN.test(token) && (action === 'visited' || action === 'route') && !more.length) return handleCoDriver(req, res, token, action, store, providers);
  const notFound = () => send(res, 404, page(tl('Link not found'), `<h1>${esc(tl('This link doesn’t open a trip.'))}</h1><p class="muted">${esc(tl('It may have been turned off or replaced by a new link. Ask whoever sent it for a new one.'))}</p>`));
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { allow: 'GET, HEAD' }).end(); return true; }
  if (TOKEN.test(token) && action === 'photos') return handleSharedPhoto(req, res, token, more, store, kept);
  const file = ASSETS.get(path);
  if (file) {
    // Asked for by its version, a file never changes, so browsers keep it.
    const kept = req.url === file.address;
    res.writeHead(200, { 'content-type': file.type + '; charset=utf-8', 'cache-control': kept ? 'public, max-age=31536000, immutable' : 'no-cache' }).end(req.method === 'HEAD' ? undefined : file.content);
    return true;
  }
  const hash = store && action === undefined && TOKEN.test(token) ? hashShareToken(token) : undefined;
  const viewed = hash && store!.tripIdForShareLink(hash), tripId = viewed || (hash && store!.tripIdForShareLink(hash, 'codriver'));
  const trip = tripId ? store!.get(tripId) : undefined;
  if (!trip) { notFound(); return true; }
  const showing = finishedDrive(trip, store!, kept);
  if (viewed && showing) {
    if (driveLimit.over(hash!)) {
      res.setHeader('retry-after', '60');
      send(res, 429, page(trip.name, `<h1>${esc(tl('Too many requests. Try again shortly.'))}</h1>`));
      return true;
    }
    const { distance, currency } = store!.getUserPreferences(store!.listTripSharing().get(trip.id)?.ownerId ?? '');
    sendPlanner(res, trip, { answers: await sharedDrive(token, trip, showing, store!, providers, kept), note: '', finished: true, units: { distance, currency } });
    return true;
  }
  const sharing = store!.listTripSharing().get(trip.id), showHome = !!(viewed ? sharing : sharing?.coDriver)?.linkShowsHome;
  const drives = !viewed && canDrive(trip);
  const homes = [trip.startLocation, ...(trip.endLocation ? [trip.endLocation] : [])];
  const towns = showHome ? [] : await Promise.all(homes.map(home => townOf(home, providers.geocoding)));
  const shown = (l: Location) => showHome || !nearHome(trip, l);
  /** A place as this page may show it: itself, or the town of the home it is near. */
  const general = (l: Location): Point | undefined => shown(l) ? place(l) : towns[homes.length > 1 && metresApart(homes[1], l) < metresApart(homes[0], l) ? 1 : 0];
  // Only what the page shows is copied, field by field, so nothing added to a trip later is public by accident. Ids are the page's own.
  const plan = store!.listDays(trip.id).sort((a, b) => a.dayNumber - b.dayNumber)
    .map(day => ({ day, stops: store!.listDayStops(day.id).sort((a, b) => a.association.order - b.association.order) }));
  const ids = new Map(plan.flatMap(({ day, stops }) => stops.filter(s => shown(s.stop.location)).map(s => [s.stop.id, day.id] as const))
    .map(([stopId, dayId], i) => [stopId, drives ? coDriverStopId(token, dayId, stopId) : 's' + (i + 1)]));
  const base = '/api/trips/shared', answers: Record<string, unknown> = {}, options = routeOptions(store!, trip);
  let leftOut = false, routing = providers.routing;
  const days = [];
  for (const [n, { day, stops }] of plan.entries()) {
    const id = 'd' + (n + 1), saved = store!.listRouteLegs(day.id), visible = stops.filter(s => ids.has(s.stop.id));
    let legs = saved, untimed = false, startTime = day.startTime;
    if (!showHome) {
      // The saved drives between places this page may show, and new ones from and to the town. A saved drive to or from home would give it away: its
      // road leads to the door, and two distances are enough to work out where home is. Checked against today's places, so a drive saved before
      // the start was moved doesn't show the old one.
      legs = [];
      let moved = false;
      // Several hidden places in a row, such as home and the corner shop, are one town: there is no drive between them.
      const points = dayPoints(store!, trip.id, day.id).map(({ location, stopId }) => ({ location, stopId: stopId && ids.get(stopId) && stopId, at: general(location), hidden: !shown(location) }))
        .filter((p, i, all) => !p.hidden || !all[i - 1]?.hidden || p.at !== all[i - 1].at);
      for (const [i, to] of points.entries()) {
        const from = points[i - 1];
        if (!from) continue;
        const ends = { ...(from.stopId ? { fromStopId: from.stopId } : {}), ...(to.stopId ? { toStopId: to.stopId } : {}) };
        if (!from.hidden && !to.hidden) {
          const leg = saved.find(l => l.toStopId === to.stopId && metresApart(l.fromLocation, from.location) < 1 && metresApart(l.toLocation, to.location) < 1);
          if (leg) legs.push({ ...leg, ...ends });
        } else if (from.at && to.at) {
          moved = true;
          if (metresApart(from.at, to.at) < 1) continue;
          const asked = driveBetween(from.at, to.at, options, routing), drive = await soon(asked) ?? await driveBetween(from.at, to.at, options);
          if (drive.provider === STRAIGHT_LINE) routing = undefined; // not answering: don't keep the page waiting for every drive
          legs.push({ ...drive, ...ends, id: '', tripDayId: day.id, order: legs.length + 1, fromLocation: from.at, toLocation: to.at });
        } else {
          leftOut = true;
          // Arrival times after a drive that is left out would say how long it takes, so that day has none.
          untimed ||= !!to.stopId;
        }
      }
      // A stop that is left out takes time nobody is told about.
      untimed ||= stops.slice(0, stops.findLastIndex(s => ids.has(s.stop.id)) + 1).some(s => !ids.has(s.stop.id));
      if (moved && day.arriveTime && !untimed) {
        // The saved start was worked out from the real drives, as startOf does in store.ts.
        const drive = (stopId?: string) => minutes(legs.find(l => l.toStopId === stopId)?.durationSeconds);
        let at = 0, reached = 0;
        for (const { stop } of visible) { reached = at + drive(stop.id); at = reached + stop.durationMinutes; }
        if (legs.some(l => !l.toStopId)) reached = at + drive();
        const start = Math.max(0, Number(day.arriveTime.slice(0, 2)) * 60 + Number(day.arriveTime.slice(3)) - reached);
        startTime = [Math.floor(start / 60), start % 60].map(x => String(x).padStart(2, '0')).join(':');
      }
    }
    answers[`${base}/days/${id}/stops`] = { stops: visible.map(({ stop: s, association }, order) => ({
      association: { order, ...(drives && association.visitedAt ? { visitedAt: association.visitedAt } : {}) },
      stop: { id: ids.get(s.id), name: s.name, category: s.category, durationMinutes: s.durationMinutes, location: place(s.location) },
    })) };
    answers[`${base}/days/${id}/route-legs`] = { routeLegs: legs.map((l, i) => ({
      id: `${id}-${i}`, fromStopId: l.fromStopId && ids.get(l.fromStopId), toStopId: l.toStopId && ids.get(l.toStopId), fromLocation: place(l.fromLocation), toLocation: place(l.toLocation),
      distanceMetres: l.distanceMetres, durationSeconds: l.durationSeconds, provider: l.provider, geometry: l.geometry, tollMetres: l.tollMetres,
    })) };
    days.push({ id, dayNumber: day.dayNumber, date: day.date, ...(untimed ? { untimed } : { startTime }), startLocation: day.startLocation && general(day.startLocation), endLocation: day.endLocation && general(day.endLocation) });
  }
  answers[base + '/days'] = { days };
  // Without a phase, the planner offers Drive.
  if (!drives) answers[base + '/lifecycle'] = { phase: 'planned' };
  answers['/api/trips'] = {
    trips: [{
      id: 'shared', name: trip.name, startDate: trip.startDate, endDate: trip.endDate, preferences: { lunchWindow: {}, dinnerWindow: {} },
      startLocation: general(trip.startLocation), endLocation: trip.endLocation && general(trip.endLocation),
    }],
    access: { shared: 'view' },
  };
  const note = [drives ? tl('Shared with you as a co-driver: you can navigate and mark stops visited.') : tl('A read-only copy of this trip plan, shared with you by link.'),
    ...(towns.some(Boolean) ? [tl('Where it starts and ends is shown as the middle of the town, not the exact place.')] : []),
    ...(leftOut ? [tl('Drives to and from where it starts and ends are left out.')] : [])].join(' ');
  const data = { answers, note, ...(drives ? { drive: hash!.slice(0, 16) } : {}) };
  sendPlanner(res, trip, data, drives ? CO_DRIVER_CSP : PLANNER_CSP);
  return true;
}

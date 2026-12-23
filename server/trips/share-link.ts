import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { lang, tl } from '../../lib/i18n.ts';
import type { Location, Trip } from './model.ts';
import type { TripStore } from './store.ts';

/** The one public page besides /healthz. Cloudflare Access lets this path through too (server/tunnel.ts). */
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

/** GET /shared/:token: a trip's plan for someone without an account. No notes, journal, photos or tracks, and no start, end, stop near them or drive to them unless the link was made to show those: the map's data has none of it either. Returns true when it answered. */
export function handleSharedTripPage(req: IncomingMessage, res: ServerResponse, store: TripStore | undefined): boolean {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;
  if (!path.startsWith(SHARE_LINK_PREFIX)) return false;
  const notFound = () => send(res, 404, page(tl('Link not found'), `<h1>${esc(tl('This link doesn’t open a trip.'))}</h1><p class="muted">${esc(tl('It may have been turned off or replaced by a new link. Ask whoever sent it for a new one.'))}</p>`));
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { allow: 'GET, HEAD' }).end(); return true; }
  const file = ASSETS.get(path);
  if (file) {
    res.writeHead(200, { 'content-type': file.type + '; charset=utf-8', 'cache-control': 'no-cache' }).end(req.method === 'HEAD' ? undefined : file.content);
    return true;
  }
  const token = path.slice(SHARE_LINK_PREFIX.length);
  const tripId = store && TOKEN.test(token) ? store.tripIdForShareLink(hashShareToken(token)) : undefined;
  const trip = tripId ? store!.get(tripId) : undefined;
  if (!trip) { notFound(); return true; }
  const showHome = !!store!.listTripSharing().get(trip.id)?.linkShowsHome;
  const shown = (l: Location) => showHome || !nearHome(trip, l);
  // Only what the page shows is copied, field by field, so nothing added to a trip later is public by accident. Ids are the page's own.
  const place = (l: Location) => ({ label: l.label, latitude: l.latitude, longitude: l.longitude });
  const plan = store!.listDays(trip.id).sort((a, b) => a.dayNumber - b.dayNumber)
    .map(day => ({ day, stops: store!.listDayStops(day.id).sort((a, b) => a.association.order - b.association.order).map(x => x.stop) }));
  // A drive is left out, road and distance, unless both its ends are places this page may show. Its road leads to the door, and two distances
  // are enough to work out where home is. Checked against today's places, so a drive saved before the start was moved doesn't show the old one.
  const places = plan.flatMap(({ day, stops }) => [...stops.map(s => s.location), day.startLocation, day.endLocation]).filter(l => l !== undefined).filter(shown);
  const isPlace = (l: Location) => places.some(p => metresApart(p, l) < 1);
  const ids = new Map(plan.flatMap(({ stops }) => stops.filter(s => shown(s.location))).map((s, i) => [s.id, 's' + (i + 1)]));
  const base = '/api/trips/shared', answers: Record<string, unknown> = {};
  let leftOut = false;
  const days = plan.map(({ day, stops }, n) => {
    const id = 'd' + (n + 1), saved = store!.listRouteLegs(day.id);
    const legs = showHome ? saved : saved.filter(l => isPlace(l.fromLocation) && isPlace(l.toLocation) && (!l.toStopId || ids.has(l.toStopId)));
    leftOut ||= legs.length < saved.length;
    // Arrival times after a drive or stop that is left out would say how long it takes, so that day has none.
    const last = stops.findLastIndex(s => ids.has(s.id));
    const untimed = stops.slice(0, last + 1).some(s => !ids.has(s.id) || saved.some(l => l.toStopId === s.id && !legs.includes(l)));
    answers[`${base}/days/${id}/stops`] = { stops: stops.filter(s => ids.has(s.id)).map((s, order) => ({ association: { order }, stop: { id: ids.get(s.id), name: s.name, category: s.category, durationMinutes: s.durationMinutes, location: place(s.location) } })) };
    answers[`${base}/days/${id}/route-legs`] = { routeLegs: legs.map((l, i) => ({
      id: `${id}-${i}`, fromStopId: l.fromStopId && ids.get(l.fromStopId), toStopId: l.toStopId && ids.get(l.toStopId), fromLocation: place(l.fromLocation), toLocation: place(l.toLocation),
      distanceMetres: l.distanceMetres, durationSeconds: l.durationSeconds, provider: l.provider, geometry: l.geometry, tollMetres: l.tollMetres,
    })) };
    const ends = (l?: Location) => l && shown(l) ? place(l) : undefined;
    return { id, dayNumber: day.dayNumber, date: day.date, ...(untimed ? { untimed } : { startTime: day.startTime }), startLocation: ends(day.startLocation), endLocation: ends(day.endLocation) };
  });
  answers[base + '/days'] = { days };
  answers[base + '/lifecycle'] = { phase: 'planned' };
  answers['/api/trips'] = {
    trips: [{
      id: 'shared', name: trip.name, startDate: trip.startDate, endDate: trip.endDate, preferences: { lunchWindow: {}, dinnerWindow: {} },
      ...(showHome ? { startLocation: place(trip.startLocation), ...(trip.endLocation ? { endLocation: place(trip.endLocation) } : {}) } : {}),
    }],
    access: { shared: 'view' },
  };
  const note = tl('A read-only copy of this trip plan, shared with you by link.') + (leftOut ? ' ' + tl('Drives to and from where it starts and ends are left out.') : '');
  const fill: Record<string, string> = { lang: lang(), title: esc(trip.name), data: JSON.stringify({ answers, note }).replace(/</g, '\\u003c') };
  send(res, 200, planner.replace(/\{(lang|title|data)\}/g, (_, key: string) => fill[key]), PLANNER_CSP);
  return true;
}

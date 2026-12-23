import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import type { Location, Trip } from './model.ts';
import type { TripStore } from './store.ts';

/** The one public page besides /healthz. Cloudflare Access lets this path through too (server/tunnel.ts). */
export const SHARE_LINK_PREFIX = '/shared/';
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export const hashShareToken = (token: string) => createHash('sha256').update(token).digest('hex');
/** A new link token: 256 random bits. Only its hash is stored, so it is shown once. */
export function newShareToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashShareToken(token) };
}

export const esc = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const radians = (degrees: number) => degrees * Math.PI / 180;
export const metresApart = (a: Location, b: Location) => Math.hypot(radians(b.latitude - a.latitude), radians(b.longitude - a.longitude) * Math.cos(radians(a.latitude))) * 6_371_000;
/** Within 300 m of where the trip starts or ends, which is often home. Left out of shared copies unless asked. */
export const nearHome = (trip: Trip, l: Location) => [trip.startLocation, ...(trip.endLocation ? [trip.endLocation] : [])].some(h => metresApart(h, l) <= 300);
const point = (l: Location) => l.latitude.toFixed(6) + ',' + l.longitude.toFixed(6);
function mapsUrl(points: Location[]): string {
  const url = new URL('https://www.google.com/maps/dir/');
  url.searchParams.set('api', '1');
  // One place only: Google Maps then starts from wherever the reader is.
  if (points.length > 1) url.searchParams.set('origin', point(points[0]));
  url.searchParams.set('destination', point(points[points.length - 1]));
  if (points.length > 2) url.searchParams.set('waypoints', points.slice(1, -1).map(point).join('|'));
  url.searchParams.set('travelmode', 'driving');
  return url.toString();
}
const km = (metres: number) => (metres / 1000).toFixed(metres < 10000 ? 1 : 0) + ' km';
const hours = (seconds: number) => { const m = Math.round(seconds / 60); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + String(m % 60).padStart(2, '0'); };

// The map's script is under /shared/ too, so it needs no sign-in and Cloudflare Access lets it through. No token is as short as its name.
const MAP_SCRIPT = SHARE_LINK_PREFIX + 'map.js';
const mapScript = ['polyline.js', 'map.js', 'shared-map.js'].map(file => readFileSync(new URL('../../web/' + file, import.meta.url), 'utf8')).join('\n');
const mapScriptVersion = createHash('sha256').update(mapScript).digest('hex').slice(0, 12);
const MAPLIBRE = 'https://unpkg.com/maplibre-gl@5.24.1/dist/maplibre-gl';
const MAP_HEAD = `<link rel="stylesheet" href="${MAPLIBRE}.css" integrity="sha256-qx5w1Z7EBGW65+cDDaLzzPKBM/1QLmK9WY7vut/XpzI=" crossorigin>
<script defer src="${MAPLIBRE}.js" integrity="sha256-qcniqjbU1bY7Ex8nwScvGiiIPu7MDt3R4Nv65AM7x8k=" crossorigin></script><script defer src="${MAP_SCRIPT}?v=${mapScriptVersion}"></script><style>
#map{height:min(55vh,420px);margin-top:14px;border:1px solid var(--line);border-radius:14px;isolation:isolate;font:inherit}
.pin{box-sizing:border-box;display:grid;place-items:center;width:28px;height:28px;border:2px solid #fff;border-radius:50%;background:var(--text);color:var(--card);font-size:12px;font-weight:700;box-shadow:0 2px 8px #0005}
.pin[style]{color:#fff}.pin.wide{width:max-content;padding:0 8px;border-radius:99px;transform:translateX(-25%)}
.dot{display:inline-block;width:10px;height:10px;margin-right:8px;border-radius:50%}
#map .maplibregl-popup{z-index:6}#map .maplibregl-popup-content,#map .maplibregl-ctrl-group,#map .maplibregl-ctrl-attrib{background:var(--card);color:var(--text)}#map .maplibregl-popup-content{padding:12px 32px 12px 14px;border-radius:12px}#map .maplibregl-popup-tip{display:none}#map .maplibregl-ctrl-attrib a{color:var(--accent)}
@media (max-width:600px){#map .maplibregl-ctrl-group button{width:44px;height:44px}}
@media (prefers-color-scheme:dark){#map .maplibregl-ctrl-group button,#map .maplibregl-ctrl-attrib-button{filter:invert(1)}#map .maplibregl-ctrl-group{border:1px solid var(--line)}}
</style>`;
/** The same colours, in the same order, as the planner's days (colours in web/app.js). */
const DAY_COLOURS = ['#16845b', '#3976c7', '#bd842e', '#b94f68', '#8061bb', '#238d9b'];

function send(res: ServerResponse, status: number, html: string, map = false): void {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer',
    'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'${map ? ` ${MAPLIBRE}.css; script-src 'self' ${MAPLIBRE}.js; worker-src blob:; connect-src https://tiles.openfreemap.org; img-src data: blob:` : ''}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  }).end(html);
}
export const page = (title: string, body: string, head = '') => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>
:root{color-scheme:light dark;--bg:#f5f7f4;--card:#fff;--text:#14201a;--muted:#5d6b63;--line:#dfe5e1;--accent:#2a63d4}
@media (prefers-color-scheme:dark){:root{--bg:#101512;--card:#181f1b;--text:#e7eee9;--muted:#9aa8a0;--line:#2a332e;--accent:#7aa5ff}}
body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 system-ui,sans-serif}main{max-width:720px;margin:0 auto;padding:24px 16px 48px}
h1{margin:0 0 4px;font-size:26px}h2{margin:0;font-size:15px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}.muted{color:var(--muted);font-size:13px}
section{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px 16px;margin-top:14px}ol{margin:10px 0 0;padding-left:22px}li{margin:6px 0}
a{color:var(--accent)}.head{display:flex;justify-content:space-between;gap:12px;align-items:baseline;flex-wrap:wrap}
</style>${head}</head><body><main>${body}</main></body></html>`;

/** GET /shared/:token: a trip's plan for someone without an account. No notes, journal, photos or tracks, and no start, end, stop near them or drive to them unless the link was made to show those: the map's data has none of it either. Returns true when it answered. */
export function handleSharedTripPage(req: IncomingMessage, res: ServerResponse, store: TripStore | undefined): boolean {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;
  if (!path.startsWith(SHARE_LINK_PREFIX)) return false;
  const notFound = () => send(res, 404, page(tl('Link not found'), `<h1>${esc(tl('This link doesn’t open a trip.'))}</h1><p class="muted">${esc(tl('It may have been turned off or replaced by a new link. Ask whoever sent it for a new one.'))}</p>`));
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { allow: 'GET, HEAD' }).end(); return true; }
  if (path === MAP_SCRIPT) {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' }).end(req.method === 'HEAD' ? undefined : mapScript);
    return true;
  }
  const token = path.slice(SHARE_LINK_PREFIX.length);
  const tripId = store && TOKEN.test(token) ? store.tripIdForShareLink(hashShareToken(token)) : undefined;
  const trip = tripId ? store!.get(tripId) : undefined;
  if (!trip) { notFound(); return true; }
  const showHome = !!store!.listTripSharing().get(trip.id)?.linkShowsHome;
  const shown = (l: Location) => showHome || !nearHome(trip, l);
  const at = (l: Location): [number, number] => [l.latitude, l.longitude];
  const plan = store!.listDays(trip.id).sort((a, b) => a.dayNumber - b.dayNumber)
    .map(day => ({ day, stops: store!.listDayStops(day.id).sort((a, b) => a.association.order - b.association.order).map(x => x.stop) }));
  // A drive is left out, road and distance, unless both its ends are places this page may show. Its road leads to the door, and two distances
  // are enough to work out where home is. Checked against today's places, so a drive saved before the start was moved doesn't show the old one.
  const places = plan.flatMap(({ day, stops }) => [...stops.map(s => s.location), day.startLocation, day.endLocation]).filter(l => l !== undefined).filter(shown);
  const isPlace = (l: Location) => places.some(p => metresApart(p, l) < 1);
  let leftOut = false;
  const mapDays: Array<{ title: string; colour: string; lines: Array<{ from: [number, number]; to: [number, number]; road?: string }>; stops: Array<{ at: [number, number]; name: string }> }> = [];
  let previous: Location = trip.startLocation;
  const days = plan.map(({ day, stops }) => {
    const visible = stops.filter(s => shown(s.location));
    const saved = store!.listRouteLegs(day.id), legs = showHome ? saved : saved.filter(l => isPlace(l.fromLocation) && isPlace(l.toLocation));
    leftOut ||= legs.length < saved.length;
    const start = day.startLocation ?? previous;
    previous = day.endLocation ?? stops.at(-1)?.location ?? previous;
    const title = tl('Day {n}', { n: day.dayNumber }), colour = DAY_COLOURS[(day.dayNumber - 1) % DAY_COLOURS.length];
    const lines = legs.map(l => ({ from: at(l.fromLocation), to: at(l.toLocation), ...(l.geometry ? { road: l.geometry } : {}) }));
    // A straight line to a stop with no saved drive, as in the planner.
    stops.forEach((s, i) => {
      const from = i ? stops[i - 1].location : start;
      if (!legs.some(l => l.toStopId === s.id) && shown(from) && shown(s.location)) lines.push({ from: at(from), to: at(s.location) });
    });
    mapDays.push({ title, colour, lines, stops: visible.map(s => ({ at: at(s.location), name: s.name })) });
    const distance = legs.reduce((n, l) => n + l.distanceMetres, 0), duration = legs.reduce((n, l) => n + l.durationSeconds, 0);
    const summary = [day.date, legs.length ? tl('{distance} driving, about {time}', { distance: km(distance), time: hours(duration) }) : ''].filter(Boolean).join(' · ');
    return `<section><div class="head"><h2>${visible.length ? `<span class="dot" style="background:${colour}"></span>` : ''}${esc(title)}</h2>${visible.length ? `<a href="${esc(mapsUrl([start, ...stops.map(s => s.location)].filter(shown)))}" rel="noopener noreferrer" target="_blank">${esc(tl('Open in Google Maps'))}</a>` : ''}</div>`
      + (summary ? `<p class="muted">${esc(summary)}</p>` : '')
      + (visible.length ? `<ol>${visible.map(s => `<li><strong>${esc(s.name)}</strong>${s.durationMinutes ? ` <span class="muted">· ${esc(tl('{n} min', { n: s.durationMinutes }))}</span>` : ''}${s.location.label && s.location.label !== s.name ? `<br><span class="muted">${esc(s.location.label)}</span>` : ''}</li>`).join('')}</ol>` : `<p class="muted">${esc(tl('No stops yet.'))}</p>`)
      + '</section>';
  });
  const loop = !trip.endLocation || metresApart(trip.startLocation, trip.endLocation) < 1;
  const ends = !showHome ? [] : [
    { at: at(trip.startLocation), mark: loop ? '▶⚑' : '▶', name: loop ? tl('Start and end: {place}', { place: trip.startLocation.label }) : tl('Start: {place}', { place: trip.startLocation.label }) },
    ...(loop ? [] : [{ at: at(trip.endLocation!), mark: '⚑', name: tl('Destination: {place}', { place: trip.endLocation!.label }) }]),
  ];
  const hasMap = ends.length > 0 || mapDays.some(d => d.lines.length || d.stops.length);
  const map = hasMap ? `<div id="map" role="region" aria-label="${esc(tl('Trip map'))}" data-map="${esc(JSON.stringify({ days: mapDays, ends, zoomIn: tl('Zoom in'), zoomOut: tl('Zoom out'), close: tl('Close') }))}" hidden></div>` : '';
  const dates = [trip.startDate, trip.endDate].filter(Boolean).join(' – ');
  send(res, 200, page(trip.name, `<h1>${esc(trip.name)}</h1><p class="muted">${esc([showHome ? tl('From {place}', { place: trip.startLocation.label }) : '', dates].filter(Boolean).join(' · '))}</p>`
    + map
    + (days.join('') || `<section><p class="muted">${esc(tl('No days planned yet.'))}</p></section>`)
    + `<p class="muted">${esc(tl('A read-only copy of this trip plan, shared with you by link.'))}${leftOut ? ' ' + esc(tl('Drives to and from where it starts and ends are left out.')) : ''}</p>`, hasMap ? MAP_HEAD : ''), hasMap);
  return true;
}

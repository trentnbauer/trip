import { createHash, randomBytes } from 'node:crypto';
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

function send(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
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

/** GET /shared/:token: a trip's plan for someone without an account. No notes, journal, photos or tracks, and no start, end or stop near them unless the link was made to show those. Returns true when it answered. */
export function handleSharedTripPage(req: IncomingMessage, res: ServerResponse, store: TripStore | undefined): boolean {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;
  if (!path.startsWith(SHARE_LINK_PREFIX)) return false;
  const notFound = () => send(res, 404, page(tl('Link not found'), `<h1>${esc(tl('This link doesn’t open a trip.'))}</h1><p class="muted">${esc(tl('It may have been turned off or replaced by a new link. Ask whoever sent it for a new one.'))}</p>`));
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { allow: 'GET, HEAD' }).end(); return true; }
  const token = path.slice(SHARE_LINK_PREFIX.length);
  const tripId = store && TOKEN.test(token) ? store.tripIdForShareLink(hashShareToken(token)) : undefined;
  const trip = tripId ? store!.get(tripId) : undefined;
  if (!trip) { notFound(); return true; }
  const showHome = !!store!.listTripSharing().get(trip.id)?.linkShowsHome;
  const shown = (l: Location) => showHome || !nearHome(trip, l);
  let previous: Location = trip.startLocation;
  const days = store!.listDays(trip.id).sort((a, b) => a.dayNumber - b.dayNumber).map(day => {
    const stops = store!.listDayStops(day.id).sort((a, b) => a.association.order - b.association.order).map(x => x.stop);
    const visible = stops.filter(s => shown(s.location));
    const legs = store!.listRouteLegs(day.id);
    const start = day.startLocation ?? previous;
    if (stops.length) previous = stops[stops.length - 1].location;
    const distance = legs.reduce((n, l) => n + l.distanceMetres, 0), duration = legs.reduce((n, l) => n + l.durationSeconds, 0);
    const summary = [day.date, legs.length ? tl('{distance} driving, about {time}', { distance: km(distance), time: hours(duration) }) : ''].filter(Boolean).join(' · ');
    return `<section><div class="head"><h2>${esc(tl('Day {n}', { n: day.dayNumber }))}</h2>${visible.length ? `<a href="${esc(mapsUrl([start, ...stops.map(s => s.location)].filter(shown)))}" rel="noopener noreferrer" target="_blank">${esc(tl('Open in Google Maps'))}</a>` : ''}</div>`
      + (summary ? `<p class="muted">${esc(summary)}</p>` : '')
      + (visible.length ? `<ol>${visible.map(s => `<li><strong>${esc(s.name)}</strong>${s.durationMinutes ? ` <span class="muted">· ${esc(tl('{n} min', { n: s.durationMinutes }))}</span>` : ''}${s.location.label && s.location.label !== s.name ? `<br><span class="muted">${esc(s.location.label)}</span>` : ''}</li>`).join('')}</ol>` : `<p class="muted">${esc(tl('No stops yet.'))}</p>`)
      + '</section>';
  });
  const dates = [trip.startDate, trip.endDate].filter(Boolean).join(' – ');
  send(res, 200, page(trip.name, `<h1>${esc(trip.name)}</h1><p class="muted">${esc([showHome ? tl('From {place}', { place: trip.startLocation.label }) : '', dates].filter(Boolean).join(' · '))}</p>`
    + (days.join('') || `<section><p class="muted">${esc(tl('No days planned yet.'))}</p></section>`)
    + `<p class="muted">${esc(tl('A read-only copy of this trip plan, shared with you by link.'))}</p>`));
  return true;
}

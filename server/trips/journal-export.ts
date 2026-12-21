import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import type { JournalStore } from './journal-store.ts';
import type { Location } from './model.ts';
import type { TripPhotoStore } from './photo-store.ts';
import { esc, page } from './share-link.ts';
import type { TripStore } from './store.ts';

const radians = (degrees: number) => degrees * Math.PI / 180;
const metresApart = (a: Location, b: Location) => Math.hypot(radians(b.latitude - a.latitude), radians(b.longitude - a.longitude) * Math.cos(radians(a.latitude))) * 6_371_000;
const km = (metres: number) => (metres / 1000).toFixed(metres < 10000 ? 1 : 0) + ' km';
const PRINT = '<style>img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:8px;display:block}.photos{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:10px}'
  + '.note{margin-top:10px;padding-left:10px;border-left:3px solid var(--accent)}.note p{margin:2px 0;white-space:pre-wrap}@media print{section{break-inside:avoid}body{background:#fff}}</style>';

/**
 * GET /api/trips/:id/journal/export.html: the trip's journal as one self-contained page to keep or send, with photo
 * thumbnails embedded. It never holds photo coordinates (thumbnails carry no EXIF), and with ?home=hide it leaves out
 * where the trip starts and ends and any stop within 300 m of those places.
 */
export function handleJournalExport(req: IncomingMessage, res: ServerResponse, journals?: JournalStore, photos?: TripPhotoStore, trips?: TripStore): boolean {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const match = /^\/api\/trips\/([^/]+)\/journal\/export\.html$/.exec(url.pathname);
  if (!match) return false;
  const fail = (status: number, error: string) => res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify({ error }));
  if (req.method !== 'GET') { fail(405, tl('Method not allowed.')); return true; }
  if (!journals || !photos || !trips) { fail(503, tl('Trip journal is unavailable.')); return true; }
  let tripId: string;
  try { tripId = decodeURIComponent(match[1]); } catch { fail(400, tl('Invalid journal address.')); return true; }
  const trip = trips.get(tripId);
  if (!trip) { fail(404, tl('Trip not found.')); return true; }
  const hideHome = url.searchParams.get('home') === 'hide';
  const homes = [trip.startLocation, ...(trip.endLocation ? [trip.endLocation] : [])];
  const private_ = (l: Location) => hideHome && homes.some(h => metresApart(h, l) <= 300);
  const zone = trip.preferences.timeZone;
  const clock = zone ? new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : undefined;
  const entries = journals.list(tripId), pictures = photos.list(tripId);
  const days = trips.listDays(tripId);
  const photoDay = (p: typeof pictures[number]) => p.dayId ?? days.find(d => d.date && p.takenAt?.slice(0, 10) === d.date)?.id;
  const img = (p: typeof pictures[number]) => {
    const data = photos.getThumbnail(tripId, p.id);
    return data ? `<img src="data:image/webp;base64,${Buffer.from(data).toString('base64')}" alt="${esc(p.takenAt ? tl('Photo taken {date}', { date: p.takenAt.slice(0, 16).replace('T', ' ') }) : tl('Trip photo'))}">` : '';
  };
  const note = (n: typeof entries[number]) => `<div class="note">${n.title ? `<strong>${esc(n.title)}</strong>` : ''}<p>${esc(n.body)}</p></div>`;
  const sections = days.sort((a, b) => a.dayNumber - b.dayNumber).map(day => {
    const stops = trips.listDayStops(day.id).sort((a, b) => a.association.order - b.association.order).filter(x => !private_(x.stop.location));
    const metres = trips.listRouteLegs(day.id).reduce((n, l) => n + l.distanceMetres, 0);
    const shown = pictures.filter(p => photoDay(p) === day.id).map(img).filter(Boolean);
    return `<section><h2>${esc(tl('Day {n}', { n: day.dayNumber }))}</h2><p class="muted">${esc([day.date, metres ? tl('{distance} driven', { distance: km(metres) }) : ''].filter(Boolean).join(' · '))}</p>`
      + (stops.length ? `<ol>${stops.map(({ stop, association }) => `<li>${esc(stop.name)}${association.visitedAt && clock ? ` <span class="muted">${esc(tl('visited {time}', { time: clock.format(new Date(association.visitedAt)) }))}</span>` : ''}</li>`).join('')}</ol>` : '')
      + (shown.length ? `<div class="photos">${shown.join('')}</div>` : '')
      + entries.filter(n => n.dayId === day.id).map(note).join('') + '</section>';
  });
  const loose = entries.filter(n => !n.dayId || !days.some(d => d.id === n.dayId));
  const where = hideHome ? '' : trip.endLocation ? tl('{from} to {to}', { from: trip.startLocation.label, to: trip.endLocation.label }) : tl('From {place}', { place: trip.startLocation.label });
  const html = page(trip.name, PRINT + `<h1>${esc(trip.name)}</h1><p class="muted">${esc([where, [trip.startDate, trip.endDate].filter(Boolean).join(' – ')].filter(Boolean).join(' · '))}</p>`
    + sections.join('') + (loose.length ? `<section><h2>${esc(tl('Other notes'))}</h2>${loose.map(note).join('')}</section>` : '')
    + `<p class="muted">${esc(tl('A copy of this trip journal, saved from Trip.'))}</p>`);
  const slug = trip.name.normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'trip';
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-disposition': `attachment; filename="${slug}-journal.html"`, 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" }).end(html);
  return true;
}

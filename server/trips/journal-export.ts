import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import type { TripCompletionOutcome } from './completion.ts';
import type { TripCompletionStore } from './completion-store.ts';
import type { JournalStore } from './journal-store.ts';
import type { Location } from './model.ts';
import type { TripPhotoStore } from './photo-store.ts';
import { esc, nearHome, page } from './share-link.ts';
import type { TripStore } from './store.ts';

const km = (metres: number) => (metres / 1000).toFixed(metres < 10000 ? 1 : 0) + ' km';
/** The date of a moment in a time zone, as YYYY-MM-DD; the server's own zone when none or an unknown one is given. */
function dayFormat(timeZone?: string): (iso: string) => string {
  let format: Intl.DateTimeFormat;
  try { format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }); }
  catch { format = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }); }
  return iso => format.format(new Date(iso));
}
function distanceText(outcome?: TripCompletionOutcome): string {
  if (outcome?.distanceMetres === undefined) return '';
  const distance = km(outcome.distanceMetres);
  return outcome.distanceSource === 'odometer' ? tl('{distance} driven, from odometer readings', { distance })
    : outcome.distanceSource === 'recorded_track' ? tl('{distance} driven, from the recorded track', { distance })
    : tl('{distance} planned, nothing was recorded', { distance });
}
const PRINT = '<style>img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:8px;display:block}.photos{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:10px}'
  + '.note{margin-top:10px;padding-left:10px;border-left:3px solid var(--accent)}.note p{margin:2px 0;white-space:pre-wrap}@media print{section{break-inside:avoid}body{background:#fff}}</style>';

/**
 * GET /api/trips/:id/journal/export.html: the trip's journal as one self-contained page to keep or send, with photo
 * thumbnails embedded. It never holds photo coordinates (thumbnails carry no EXIF), and with ?home=hide it leaves out
 * where the trip starts and ends and any stop within 300 m of those places. A finished trip shows its real dates and
 * distance, in the trip's time zone, else the one the browser gives as ?tz=.
 */
export function handleJournalExport(req: IncomingMessage, res: ServerResponse, journals?: JournalStore, photos?: TripPhotoStore, trips?: TripStore, completions?: TripCompletionStore): boolean {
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
  const private_ = (l: Location) => hideHome && nearHome(trip, l);
  const zone = trip.preferences.timeZone;
  const outcome = completions?.get(tripId).outcome;
  const localDay = dayFormat(zone ?? url.searchParams.get('tz') ?? undefined);
  const actual = outcome?.actualStartedAt ? { start: localDay(outcome.actualStartedAt), end: localDay(outcome.actualEndedAt ?? outcome.completedAt) } : undefined;
  const clock = zone ? new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : undefined;
  const entries = journals.list(tripId), pictures = photos.list(tripId);
  const days = trips.listDays(tripId).sort((a, b) => a.dayNumber - b.dayNumber);
  const img = (p: typeof pictures[number]) => {
    const data = photos.getThumbnail(tripId, p.id);
    return data ? `<img src="data:image/webp;base64,${Buffer.from(data).toString('base64')}" alt="${esc(p.takenAt ? tl('Photo taken {date}', { date: p.takenAt.slice(0, 16).replace('T', ' ') }) : tl('Trip photo'))}">` : '';
  };
  const note = (n: typeof entries[number]) => `<div class="note">${n.title ? `<strong>${esc(n.title)}</strong>` : ''}<p>${esc(n.body)}</p></div>`;
  // The same as drivenDate in web/app.js: when a day's stops were visited, else counted from the start.
  const dayDate = (day: typeof days[number], index: number) => {
    if (!actual) return day.date;
    const seen = trips.listDayStops(day.id).flatMap(x => x.association.visitedAt ? [localDay(x.association.visitedAt)] : []).filter(d => d >= actual.start && d <= actual.end).sort()[0];
    const counted = new Date(Date.parse(actual.start + 'T00:00:00Z') + index * 864e5).toISOString().slice(0, 10);
    return seen ?? (counted <= actual.end ? counted : undefined);
  };
  const dates = days.map(dayDate);
  const photoDay = (p: typeof pictures[number]) => p.dayId ?? (p.takenAt ? days[dates.indexOf(p.takenAt.slice(0, 10))]?.id : undefined);
  const sections = days.map((day, index) => {
    const stops = trips.listDayStops(day.id).sort((a, b) => a.association.order - b.association.order).filter(x => !private_(x.stop.location));
    const metres = trips.listRouteLegs(day.id).reduce((n, l) => n + l.distanceMetres, 0);
    const shown = pictures.filter(p => photoDay(p) === day.id).map(img).filter(Boolean);
    return `<section><h2>${esc(tl('Day {n}', { n: day.dayNumber }))}</h2><p class="muted">${esc([dates[index], metres ? tl('Planned route: {distance}', { distance: km(metres) }) : ''].filter(Boolean).join(' · '))}</p>`
      + (stops.length ? `<ol>${stops.map(({ stop, association }) => `<li>${esc(stop.name)}${association.visitedAt && clock ? ` <span class="muted">${esc(tl('visited {time}', { time: clock.format(new Date(association.visitedAt)) }))}</span>` : ''}</li>`).join('')}</ol>` : '')
      + (shown.length ? `<div class="photos">${shown.join('')}</div>` : '')
      + entries.filter(n => n.dayId === day.id).map(note).join('') + '</section>';
  });
  // No date, or none of the trip's days: shown apart. A copy without home also leaves out the ones taken there.
  const other = pictures.filter(p => !days.some(d => d.id === photoDay(p)) && !(hideHome && p.latitude !== undefined && p.longitude !== undefined && nearHome(trip, { label: '', latitude: p.latitude, longitude: p.longitude }))).map(img).filter(Boolean);
  const loose = entries.filter(n => !n.dayId || !days.some(d => d.id === n.dayId));
  const where = hideHome ? '' : trip.endLocation ? tl('{from} to {to}', { from: trip.startLocation.label, to: trip.endLocation.label }) : tl('From {place}', { place: trip.startLocation.label });
  const html = page(trip.name, PRINT + `<h1>${esc(trip.name)}</h1><p class="muted">${esc([where, actual ? [...new Set([actual.start, actual.end])].join(' – ') : [trip.startDate, trip.endDate].filter(Boolean).join(' – '), distanceText(outcome)].filter(Boolean).join(' · '))}</p>`
    + sections.join('') + (other.length ? `<section><h2>${esc(tl('Other photos'))}</h2><div class="photos">${other.join('')}</div></section>` : '') + (loose.length ? `<section><h2>${esc(tl('Other notes'))}</h2>${loose.map(note).join('')}</section>` : '')
    + `<p class="muted">${esc(tl('A copy of this trip journal, saved from Trip.'))}</p>`);
  const slug = trip.name.normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'trip';
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-disposition': `attachment; filename="${slug}-journal.html"`, 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" }).end(html);
  return true;
}

import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import { exportGoogleMyMapsCsv } from '../exports/google-my-maps.ts';
import { exportKml } from '../exports/kml.ts';
import { exportKmz } from '../exports/kmz.ts';
import { exportGpx } from '../exports/gpx.ts';
import { exportTripJson } from '../exports/json.ts';
import { exportIcal } from '../exports/ical.ts';
import type { TripStore } from './store.ts';

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(JSON.stringify(body));
}

function methodNotAllowed(res: ServerResponse): void {
  sendJson(res, 405, { error: tl('Method not allowed') }, { allow: 'GET' });
}

function filenameSlug(value: string): string {
  return value.normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'trip';
}

/** Handles CSV and KML download routes for a persisted trip. */
export async function handleTripExportApi(
  req: IncomingMessage,
  res: ServerResponse,
  store?: TripStore,
): Promise<boolean> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  if (!pathname.startsWith('/api/trips/')) return false;
  const parts = pathname.slice('/api/trips/'.length).split('/');
  if (parts.length !== 3 || parts[1] !== 'exports'
    || !['google-maps.csv', 'itinerary.kml', 'itinerary.kmz', 'itinerary.gpx', 'itinerary.json', 'itinerary.ics'].includes(parts[2])) return false;

  if (!store) {
    sendJson(res, 503, { error: tl('Trip storage is unavailable') });
    return true;
  }
  if (req.method !== 'GET') {
    methodNotAllowed(res);
    return true;
  }

  let tripId: string;
  try {
    tripId = decodeURIComponent(parts[0]);
  } catch {
    sendJson(res, 400, { error: tl('Invalid trip ID') });
    return true;
  }
  const trip = store.get(tripId);
  if (!trip) {
    sendJson(res, 404, { error: tl('Not found') });
    return true;
  }

  const days = store.listDays(tripId);
  const dayParam = url.searchParams.get('days');
  let selectedDayNumbers: number[] | undefined;
  if (dayParam !== null) {
    const tokens = dayParam.split(',');
    const parsed = tokens.map(token => /^\d+$/.test(token) ? Number(token) : Number.NaN);
    if (parsed.some(value => !Number.isInteger(value) || value < 1)
      || new Set(parsed).size !== parsed.length
      || parsed.some(value => !days.some(day => day.dayNumber === value))) {
      sendJson(res, 400, { error: tl('Invalid day selection') });
      return true;
    }
    selectedDayNumbers = parsed;
  }

  const exportDays = days.map(day => ({
    dayNumber: day.dayNumber,
    date: day.date ?? (trip.startDate ? (() => {
      const date = new Date(trip.startDate + 'T00:00:00.000Z');
      date.setUTCDate(date.getUTCDate() + day.dayNumber - 1);
      return date.toISOString().slice(0, 10);
    })() : undefined),
    stops: store.listDayStops(day.id).map(({ association, stop }) => ({ association, stop })),
    routeLegs: store.listRouteLegs(day.id),
  }));
  const slug = filenameSlug(trip.name);

  if (parts[2] === 'itinerary.ics') {
    try {
      const calendar = exportIcal(exportDays, { name: trip.name, selectedDayNumbers });
      res.writeHead(200, {
        'content-type': 'text/calendar; charset=utf-8',
        'content-disposition': `attachment; filename="${slug}-itinerary.ics"`,
        'cache-control': 'no-store',
      }).end(calendar);
    } catch {
      sendJson(res, 422, { error: tl('Validation failed') });
    }
    return true;
  }

  if (parts[2] === 'itinerary.json') {
    const document = exportTripJson(trip, days.map(day => ({
      day,
      stops: store.listDayStops(day.id),
      routeLegs: store.listRouteLegs(day.id),
    })), { selectedDayNumbers });
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="${slug}-itinerary.json"`,
      'cache-control': 'no-store',
    }).end(document);
    return true;
  }

  if (parts[2] === 'google-maps.csv') {
    const csv = exportGoogleMyMapsCsv(exportDays, { selectedDayNumbers });
    res.writeHead(200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${slug}-google-maps.csv"`,
      'cache-control': 'no-store',
    }).end(csv);
    return true;
  }

  if (parts[2] === 'itinerary.gpx') {
    const gpx = exportGpx(exportDays, { name: trip.name, selectedDayNumbers });
    res.writeHead(200, {
      'content-type': 'application/gpx+xml; charset=utf-8',
      'content-disposition': `attachment; filename="${slug}-itinerary.gpx"`,
      'cache-control': 'no-store',
    }).end(gpx);
    return true;
  }

  const kml = exportKml(exportDays, { selectedDayNumbers });
  if (parts[2] === 'itinerary.kml') {
    res.writeHead(200, {
      'content-type': 'application/vnd.google-earth.kml+xml; charset=utf-8',
      'content-disposition': `attachment; filename="${slug}-itinerary.kml"`,
      'cache-control': 'no-store',
    }).end(kml);
    return true;
  }

  const kmz = exportKmz(kml);
  res.writeHead(200, {
    'content-type': 'application/vnd.google-earth.kmz',
    'content-disposition': `attachment; filename="${slug}-itinerary.kmz"`,
    'cache-control': 'no-store',
  }).end(kmz);
  return true;
}

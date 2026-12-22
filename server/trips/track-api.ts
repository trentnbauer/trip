import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../../lib/i18n.ts';
import { parseGpxTrack } from './gpx.ts';
import type { TripTrackStore } from './track-store.ts';
import type { TripStore } from './store.ts';

const MAX_BYTES = 10 * 1024 * 1024;
export const MAX_TRACKS_PER_TRIP = 50;
function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}
async function readTrack(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BYTES) throw new RangeError('GPX file exceeds the 10 MiB limit.');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}
function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return (Array.isArray(value) ? value[0] : value)?.trim().toLowerCase();
}

/** GPX upload routes run after normal sign-in middleware. */
export async function handleTripTrackApi(req: IncomingMessage, res: ServerResponse, tracks?: TripTrackStore, trips?: TripStore): Promise<boolean> {
  const match = /^\/api\/trips\/([^/]+)\/track(?:\/([^/]+)(\/original)?)?$/.exec(new URL(req.url ?? '/', 'http://localhost').pathname);
  if (!match) return false;
  if (!tracks || !trips) { send(res, 503, { error: tl('Trip tracks are unavailable.') }); return true; }
  let tripId: string, trackId: string | undefined;
  try { tripId = decodeURIComponent(match[1]); trackId = match[2] ? decodeURIComponent(match[2]) : undefined; }
  catch { send(res, 400, { error: tl('Invalid track address.') }); return true; }
  if (!trips.get(tripId)) { send(res, 404, { error: tl('Trip not found.') }); return true; }
  try {
    if (!trackId && req.method === 'GET') { send(res, 200, tracks.list(tripId)); return true; }
    if (!trackId && req.method === 'POST') {
      const contentType = header(req, 'content-type');
      if (contentType && !['application/gpx+xml', 'application/xml', 'text/xml', 'application/octet-stream'].includes(contentType.split(';')[0])) {
        send(res, 415, { error: tl('GPX upload must be an XML file.') }); return true;
      }
      if (tracks.list(tripId).length >= MAX_TRACKS_PER_TRIP) { send(res, 413, { error: tl('This trip already has {n} tracks, the most one trip can hold.', { n: MAX_TRACKS_PER_TRIP }) }); return true; }
      const data = await readTrack(req);
      const parsed = parseGpxTrack(data);
      send(res, 201, tracks.create(tripId, data, parsed)); return true;
    }
    if (trackId && match[3] === '/original' && req.method === 'GET') {
      const track = tracks.get(tripId, trackId);
      if (!track) { send(res, 404, { error: tl('Trip track not found.') }); return true; }
      res.writeHead(200, { 'content-type': 'application/gpx+xml', 'content-length': track.data.byteLength,
        'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
        'content-disposition': `attachment; filename="${track.id}.gpx"` });
      res.end(Buffer.from(track.data)); return true;
    }
    if (trackId && !match[3] && req.method === 'GET') {
      const track = tracks.get(tripId, trackId);
      if (!track) { send(res, 404, { error: tl('Trip track not found.') }); return true; }
      const { data: _data, ...metadata } = track; send(res, 200, metadata); return true;
    }
    if (trackId && !match[3] && req.method === 'DELETE') {
      if (!tracks.delete(tripId, trackId)) { send(res, 404, { error: tl('Trip track not found.') }); return true; }
      send(res, 200, { deleted: true }); return true;
    }
    send(res, 405, { error: tl('Method not allowed.') });
  } catch (error) {
    const status = error instanceof RangeError ? 413 : error instanceof TypeError ? 400 : 500;
    send(res, status, { error: status < 500 && error instanceof Error ? error.message : tl('Trip track upload failed.') });
  }
  return true;
}

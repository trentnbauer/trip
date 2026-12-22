export interface GpxTrackPoint {
  latitude: number;
  longitude: number;
  time?: string;
}
export interface ParsedGpxTrack {
  pointCount: number;
  segmentCount: number;
  distanceMetres: number;
  startedAt?: string;
  endedAt?: string;
  durationSeconds?: number;
}
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_POINTS = 100_000;
const radians = (degrees: number) => degrees * Math.PI / 180;
function distance(a: GpxTrackPoint, b: GpxTrackPoint): number {
  const dLat = radians(b.latitude - a.latitude), dLon = radians(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 6371008.8 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}
function attribute(attrs: string, name: string): string | undefined {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*["']([^"']+)["']`, 'i').exec(attrs);
  return match?.[1];
}
/** Every <tag> element's attributes and content. Goes through the text once, so a file full of unclosed tags can't stall the server. */
function* elements(xml: string, tag: string): Generator<{ attrs: string; content: string }> {
  const open = new RegExp(`<(?:[A-Za-z0-9_-]+:)?${tag}\\b([^<>]*)>`, 'gi'), close = new RegExp(`</(?:[A-Za-z0-9_-]+:)?${tag}\\s*>`, 'gi');
  for (let start; (start = open.exec(xml));) {
    if (start[1].endsWith('/')) { yield { attrs: start[1].slice(0, -1), content: '' }; continue; }
    close.lastIndex = open.lastIndex;
    const end = close.exec(xml);
    if (!end) return;
    yield { attrs: start[1], content: xml.slice(open.lastIndex, end.index) };
    open.lastIndex = close.lastIndex;
  }
}
function parseSegment(xml: string): GpxTrackPoint[] {
  const points: GpxTrackPoint[] = [];
  for (const { attrs, content } of elements(xml, 'trkpt')) {
    const lat = Number(attribute(attrs, 'lat')), lon = Number(attribute(attrs, 'lon'));
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      throw new RangeError('GPX track contains an invalid coordinate.');
    }
    const timeMatch = /<(?:[A-Za-z0-9_-]+:)?time\b[^<>]*>([^<]+)<\/(?:[A-Za-z0-9_-]+:)?time\s*>/i.exec(content);
    let time: string | undefined;
    if (timeMatch) {
      time = timeMatch[1].trim();
      if (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(time) || !Number.isFinite(Date.parse(time))) {
        throw new RangeError('GPX track contains an invalid timestamp.');
      }
      const previous = points.at(-1)?.time;
      if (previous && Date.parse(time) < Date.parse(previous)) throw new RangeError('GPX timestamps must be in chronological order.');
    }
    points.push({ latitude: lat, longitude: lon, ...(time ? { time } : {}) });
    if (points.length > MAX_POINTS) throw new RangeError('GPX track contains too many points.');
  }
  return points;
}

/** Parses bounded GPX trackpoints without resolving external entities or loading external resources. */
/** The track's points, segment by segment, after the same checks as parseGpxTrack. */
export function gpxSegments(input: Uint8Array | string): GpxTrackPoint[][] {
  const byteLength = typeof input === 'string' ? Buffer.byteLength(input, 'utf8') : input.byteLength;
  if (!byteLength) throw new RangeError('GPX file is empty.');
  if (byteLength > MAX_BYTES) throw new RangeError('GPX file exceeds the 10 MiB limit.');
  const xml = typeof input === 'string' ? input : Buffer.from(input).toString('utf8');
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new TypeError('GPX document types and entities are not supported.');
  if (!/<(?:[A-Za-z0-9_-]+:)?gpx\b/i.test(xml)) throw new TypeError('File is not a GPX document.');
  const segments: GpxTrackPoint[][] = [];
  for (const { content } of elements(xml, 'trkseg')) {
    const points = parseSegment(content);
    if (points.length) segments.push(points);
  }
  if (!segments.length) {
    const points = parseSegment(xml);
    if (points.length) segments.push(points);
  }
  const pointCount = segments.reduce((sum, points) => sum + points.length, 0);
  if (pointCount > MAX_POINTS) throw new RangeError('GPX track contains too many points.');
  if (pointCount < 2 || !segments.some(points => points.length >= 2)) throw new RangeError('GPX track must contain at least two points in one segment.');
  return segments;
}

export function parseGpxTrack(input: Uint8Array | string): ParsedGpxTrack {
  const segments = gpxSegments(input);
  const pointCount = segments.reduce((sum, points) => sum + points.length, 0);
  let totalDistance = 0;
  for (const points of segments) for (let i = 1; i < points.length; i++) totalDistance += distance(points[i - 1], points[i]);
  const firstTimed = segments.flat().find(point => point.time)?.time;
  const lastTimed = [...segments.flat()].reverse().find(point => point.time)?.time;
  const durationSeconds = firstTimed && lastTimed ? (Date.parse(lastTimed) - Date.parse(firstTimed)) / 1000 : undefined;
  if (durationSeconds !== undefined && durationSeconds < 0) throw new RangeError('GPX timestamps must be in chronological order.');
  return {
    pointCount, segmentCount: segments.length, distanceMetres: Math.round(totalDistance * 10) / 10,
    ...(firstTimed ? { startedAt: firstTimed } : {}), ...(lastTimed ? { endedAt: lastTimed } : {}),
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
  };
}

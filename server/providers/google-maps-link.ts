import type { Coordinates } from '../trips/model.ts';
import type { GeocodingProvider } from './contracts.ts';
import { straightLineMetres } from '../trips/route-refresh.ts';
import { requestProvider, type ProviderRequestOptions } from './request.ts';

/** A place as the link gives it: with its position, or only as words to look up, sometimes with roughly where it is. */
export interface LinkPlace { name: string; at?: Coordinates; address?: string; roughly?: Coordinates }
export interface LocatedPlace extends Coordinates { name: string; approximate?: true }
/** 'list' is a saved list: its link holds only the list's id, none of its places. */
export type MapsLink = { kind: 'places'; places: LinkPlace[] } | { kind: 'list' } | { kind: 'unknown' };

const MAX_PLACES = 30;
const isGoogleMaps = (url: URL) => /^(www\.|maps\.)?google\.(com|[a-z]{2}|com?\.[a-z]{2})$/.test(url.hostname) && (url.hostname.startsWith('maps.') || /^\/maps(\/|$)/.test(url.pathname));
const isShort = (url: URL) => url.hostname === 'maps.app.goo.gl' || (url.hostname === 'goo.gl' && url.pathname.startsWith('/maps/'));

function coordinates(latitude: number, longitude: number): Coordinates | undefined {
  return Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 ? { latitude, longitude } : undefined;
}
/** One end of a route or a search, in words: "-38.1,144.6", or "Pier Cafe, 1 Beach Rd, Torquay". */
function fromWords(words: string | null): LinkPlace | undefined {
  const text = (words ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!text) return undefined;
  const m = /^(?:loc:)?\s*(-?\d{1,2}(?:\.\d+)?),\s*(-?\d{1,3}(?:\.\d+)?)$/.exec(text), at = m && coordinates(Number(m[1]), Number(m[2]));
  return at ? { name: '', at } : { name: text.split(',')[0].trim() || text, address: text };
}
/** A path segment's words. A malformed % is left as it is. */
function segmentWords(segment: string): string {
  const text = segment.replace(/\+/g, ' ');
  try { return decodeURIComponent(text); } catch { return text; }
}

/** Google's data= text: !<field><type><value>, where type m is a group holding the next <value> entries. */
interface Entry { key: string; value: string; inside: Entry[] }
function parseData(data: string): Entry[] {
  const flat = data.split('!').slice(1, 2000).map(t => /^(\d+[a-z])(.*)$/s.exec(t)).map(m => ({ key: m?.[1] ?? '', value: m?.[2] ?? '' }));
  const read = (from: number, to: number, depth: number): Entry[] => {
    const entries: Entry[] = [];
    for (let i = from; i < to;) {
      const { key, value } = flat[i], size = key.endsWith('m') ? Math.min(Number(value) || 0, to - i - 1) : 0;
      entries.push({ key, value, inside: size > 0 && depth < 20 ? read(i + 1, i + 1 + size, depth + 1) : [] });
      i += 1 + Math.max(0, size);
    }
    return entries;
  };
  return read(0, flat.length, 0);
}
/** The places of a directions link, in order: one 1m group each, with the position in its 2m. Roads dragged onto the route (3m) are not places. */
function routePositions(data: string): Array<Coordinates | undefined> {
  const route = parseData(data).find(e => e.key === '4m')?.inside.find(e => e.key === '4m');
  return (route?.inside ?? []).filter(e => e.key === '1m').map(stop => {
    const at = stop.inside.find(e => e.key === '2m')?.inside, number = (key: string) => Number(at?.find(e => e.key === key)?.value || NaN);
    return coordinates(number('2d'), number('1d'));
  });
}

/**
 * Roughly where a place is, from Google's id for it (0x<cell>:0x<number>). The first half is an S2 cell: a square on the globe, numbered along a curve.
 * Not documented by Google. Of six known landmarks, four came out within 300 m, one 2.5 km off, and a whole city 10 km off, so it is only ever shown as approximate.
 */
export function positionFromId(id: string | null | undefined): Coordinates | undefined {
  const hex = /^0x([0-9a-f]{1,16}):0x[0-9a-f]+$/i.exec(id ?? '')?.[1], cell = BigInt('0x' + (hex ?? '0')), face = Number(cell >> 61n);
  if (!cell || face > 5) return undefined;
  // How each quarter of a square is numbered, in the curve's four orientations.
  const quarter = [[0, 1, 3, 2], [0, 2, 3, 1], [3, 2, 0, 1], [3, 1, 0, 2]], turn = [1, 0, 0, 3];
  let orientation = face & 1, i = 0, j = 0;
  for (let level = 29; level >= 0; level--) {
    const step = Number(cell >> BigInt(2 * level + 1) & 3n), at = quarter[orientation][step];
    i = i * 2 + (at >> 1); j = j * 2 + (at & 1); orientation ^= turn[step];
  }
  const flat = (n: number) => { const s = (n + 0.5) / 2 ** 30; return s >= 0.5 ? (4 * s * s - 1) / 3 : (1 - 4 * (1 - s) ** 2) / 3; };
  const u = flat(i), v = flat(j), [x, y, z] = [[1, u, v], [-u, 1, v], [-u, -v, 1], [-1, -v, -u], [v, -1, -u], [v, u, -1]][face];
  return { latitude: Math.atan2(z, Math.hypot(x, y)) * 180 / Math.PI, longitude: Math.atan2(y, x) * 180 / Math.PI };
}

/** Reads the places written in a full Google Maps address. Nothing is fetched. */
export function parseMapsUrl(url: URL): MapsLink {
  const q = url.searchParams, parts = url.pathname.split('/').slice(1);
  const data = segmentWords(parts.find(p => p.startsWith('data=')) ?? '');
  const roughly = (place: LinkPlace | undefined, id: string | null | undefined) => { const near = positionFromId(id); return place && !place.at && near ? { ...place, roughly: near } : place; };
  const found = (places: Array<LinkPlace | undefined>): MapsLink => {
    const kept = places.filter(p => p !== undefined).slice(0, MAX_PLACES);
    return kept.length ? { kind: 'places', places: kept } : { kind: 'unknown' };
  };
  if (parts[1] === 'placelists' || /!11m\d+!2s/.test(data)) return { kind: 'list' };
  if (parts[1] === 'dir') {
    if (q.has('destination')) return found([q.get('origin'), ...(q.get('waypoints') ?? '').split('|'), q.get('destination')].map(fromWords));
    const end = parts.findIndex((p, i) => i > 1 && /^(@|data=|am=)/.test(p)), words = parts.slice(2, end < 0 ? undefined : end);
    if (end < 0 && words.at(-1) === '') words.pop();
    const positions = routePositions(data), matched = positions.length === words.length;
    // An empty segment is "Your location", which only the sender's phone knows.
    return found(words.map((segment, i) => {
      const place = fromWords(segmentWords(segment)), at = matched ? positions[i] : undefined;
      return place && at ? { ...place, at } : place;
    }));
  }
  if (q.has('daddr')) return found([q.get('saddr'), ...q.get('daddr')!.split(/ to:/)].map(fromWords));
  if (parts[1] === 'place' && parts[2]) {
    const m = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/.exec(data), at = m ? coordinates(Number(m[1]), Number(m[2])) : undefined;
    const name = segmentWords(parts[2]).trim();
    // A dropped pin is named by its position in degrees, which is no name for a stop.
    if (at) return found([{ name: /^\d+°/.test(name) || fromWords(name)?.at ? '' : name, at }]);
    return found([roughly(fromWords(name), /!1s(0x[0-9a-f]+:0x[0-9a-f]+)/i.exec(data)?.[1])]);
  }
  if (parts[1] === 'search' && parts[2] && !parts[2].startsWith('@')) return found([fromWords(segmentWords(parts[2]))]);
  return found([roughly(fromWords(q.get('query') ?? q.get('q')), q.get('ftid'))]);
}

/** Follows a short link to the full address. Only Google's two short-link hosts are ever asked, so a pasted link can't send the server anywhere else. */
async function openShortLink(url: URL, request?: ProviderRequestOptions): Promise<URL | undefined> {
  for (let hop = 0; hop < 4; hop++) {
    if (isGoogleMaps(url)) return url;
    if (!isShort(url)) return undefined;
    url.protocol = 'https:'; url.port = '';
    const response = await requestProvider(url, { redirect: 'manual', headers: { 'user-agent': 'trip' } }, { maxRetries: 1, ...request });
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 429 || response.status >= 500) throw new Error(`Google Maps link request failed (HTTP ${response.status}).`);
    const next = response.headers.get('location');
    if (!next || !URL.canParse(next, url)) return undefined;
    url = new URL(next, url);
  }
  return undefined;
}

/** What a Google Maps link points to. Undefined when the text isn't a Google Maps link at all. */
export async function readMapsLink(text: string, request?: ProviderRequestOptions): Promise<MapsLink | undefined> {
  // The Share button on a phone can copy the place's name in front of the link.
  const address = /https?:\/\/\S+/i.exec(text)?.[0] ?? 'https://' + text.trim();
  const url = URL.canParse(address) ? new URL(address) : undefined;
  if (!url || !(isGoogleMaps(url) || isShort(url))) return undefined;
  const full = await openShortLink(url, request);
  return full ? parseMapsUrl(full) : { kind: 'unknown' };
}

/** A name found further than this from where Google's id puts the place is another place of that name. */
const SAME_PLACE_METRES = 15_000;
/**
 * Gives each place its position. One the link names only in words is looked up by name and address. Failing that, it goes roughly where
 * Google's id for it says, or where its address alone is (often just the town), and is marked approximate. Not found: left out.
 */
export async function locatePlaces(places: LinkPlace[], geocoding?: GeocodingProvider): Promise<{ places: LocatedPlace[]; skipped: number }> {
  const find = async (query: string, near?: Coordinates) => {
    if (!query || !geocoding) return undefined;
    if (!near) return (await geocoding.search({ query, limit: 1 })).data[0];
    // With a rough position to fall back on, an address search that isn't answering loses nothing.
    const found = await geocoding.search({ query, limit: 10 }).then(r => r.data, () => []);
    return found.map(place => ({ ...place, metres: straightLineMetres({ ...near, label: '' }, place) })).filter(place => place.metres <= SAME_PLACE_METRES).sort((a, b) => a.metres - b.metres)[0];
  };
  const located: LocatedPlace[] = [];
  for (const { name, at, address = '', roughly } of places) {
    const exact = at ?? await find(address, roughly), comma = address.indexOf(',');
    const position = exact ?? roughly ?? await find(comma < 0 ? '' : address.slice(comma + 1).trim());
    if (position) located.push({ name, latitude: position.latitude, longitude: position.longitude, ...(exact ? {} : { approximate: true as const }) });
  }
  return { places: located, skipped: places.length - located.length };
}

// Fires, floods and closed roads in Victoria, from the state's own feeds. Both are read whole, so no trip or place leaves the server.
// This is safety information: whatever can't be read must end up as "not checked", never as "nothing found".
import { failureReason } from './request.ts';

const EMERGENCY_FEED = 'https://emergency.vic.gov.au/public/osom-geojson.json';
const EMERGENCY_SITE = 'https://emergency.vic.gov.au/respond/';
/** Needs a free key. The transport department allows 20 requests a minute and updates it every minute. */
const ROADS_FEED = 'https://api.opendata.transport.vic.gov.au/api/opendata/roads/disruptions/unplanned/v3';
const ROADS_SITE = 'https://traffic.transport.vic.gov.au/';
const KEEP_MS = 5 * 60_000, KEEP_FAILURE_MS = 60_000, TIMEOUT_MS = 15_000;
const PAGE_SIZE = 500, MAX_PAGES = 12;
/** A feed that says it was last updated longer ago than this has stopped, so it says nothing about now. */
const STALE_MS = 3 * 60 * 60_000;

/** A line of [longitude, latitude] points; an area is closed, with any holes after its outline. */
export interface AlertShape { type: 'point' | 'line' | 'area'; rings: Array<Array<[number, number]>> }
export interface VictoriaAlert {
  id: string;
  kind: 'emergency' | 'watch' | 'advice' | 'info' | 'fire' | 'flood' | 'closed';
  /** In the feed's own words. */
  title: string; place: string; detail?: string; updated?: string; url: string;
  shapes: AlertShape[];
  /** For the whole state, wherever its shape is. */
  statewide?: boolean;
  /** How near a route has to be for this to concern it, in metres. */
  within: number;
}
/** ok: false when the feed, or any part of it that matters, couldn't be read. What was read is still in alerts. */
export interface FeedCheck { ok: boolean; checkedAt: string; alerts: VictoriaAlert[] }
export interface VictoriaChecks { emergency: FeedCheck; /** Missing without a key. */ roads?: FeedCheck }

const record = (value: unknown): Record<string, any> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {};
const text = (value: unknown, max = 160): string => typeof value === 'string' || typeof value === 'number' ? String(value).replace(/\s+/g, ' ').trim().slice(0, max) : '';
const time = (value: unknown): string | undefined => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : undefined;

function ring(value: unknown): Array<[number, number]> {
  if (!Array.isArray(value) || !value.length) throw new TypeError('A shape has no points.');
  return value.map(p => {
    if (!Array.isArray(p) || typeof p[0] !== 'number' || typeof p[1] !== 'number' || !(Math.abs(p[0]) <= 180) || !(Math.abs(p[1]) <= 90)) throw new TypeError('A shape has a bad point.');
    return [p[0], p[1]];
  });
}
/** A GeoJSON geometry's shapes. Throws on anything it can't read, so that nothing is dropped unnoticed. */
export function readShapes(value: unknown): AlertShape[] {
  const { type, coordinates, geometries } = record(value), list = (v: unknown): unknown[] => { if (!Array.isArray(v) || !v.length) throw new TypeError('A shape is empty.'); return v; };
  if (type === 'Point') return [{ type: 'point', rings: [ring([coordinates])] }];
  if (type === 'MultiPoint') return list(coordinates).map(c => ({ type: 'point', rings: [ring([c])] }));
  if (type === 'LineString') return [{ type: 'line', rings: [ring(coordinates)] }];
  if (type === 'MultiLineString') return list(coordinates).map(c => ({ type: 'line', rings: [ring(c)] }));
  if (type === 'Polygon') return [{ type: 'area', rings: list(coordinates).map(ring) }];
  if (type === 'MultiPolygon') return list(coordinates).map(c => ({ type: 'area', rings: list(c).map(ring) }));
  if (type === 'GeometryCollection') return list(geometries).flatMap(readShapes);
  throw new TypeError('A shape has an unknown type.');
}

const features = (value: unknown): Array<Record<string, any>> => {
  const list = record(value).features;
  if (!Array.isArray(list)) throw new TypeError('The feed is not a list of features.');
  return list.map(record);
};
/** Runs one feature through its reader; a relevant one that can't be read makes the check incomplete. */
function collect(list: Array<Record<string, any>>, read: (feature: Record<string, any>) => VictoriaAlert | undefined): { ok: boolean; alerts: VictoriaAlert[] } {
  let ok = true;
  const alerts = list.flatMap(feature => { try { return read(feature) ?? []; } catch { ok = false; return []; } });
  return { ok, alerts };
}

const LEVELS: Array<[RegExp, VictoriaAlert['kind']]> = [[/^emergency/i, 'emergency'], [/^(watch|evacuat)/i, 'watch'], [/^advice/i, 'advice']];
/**
 * Every official warning, bushfires that aren't out, and floods. Left out: warnings about animals, building and rubbish fires,
 * planned burns, burnt ground, earthquakes, fallen trees, crashes and marine weather.
 */
export function readEmergencies(payload: unknown, now = Date.now()): { ok: boolean; alerts: VictoriaAlert[] } {
  const list = features(payload), said = record(record(payload).properties).lastUpdated;
  const at = typeof said === 'number' ? said : typeof said === 'string' ? Date.parse(said) : NaN;
  if (now - at > STALE_MS) throw new Error('The feed has not been updated for hours.');
  // Victoria always has something listed (burnt ground alone fills most of it), so an empty list is a fault.
  if (!list.length) throw new Error('The feed is empty.');
  return collect(list, ({ properties, geometry }) => {
    const p = record(properties), cap = record(p.cap), status = text(p.status), kinds = text(p.category1) + ' ' + text(p.category2);
    const base = { id: 'emergency:' + text(p.id), place: text(p.location), ...(time(p.updated ?? p.created) ? { updated: time(p.updated ?? p.created) } : {}) };
    if (p.feedType === 'warning') {
      if (cap.eventCode === 'animalDanger') return undefined;
      const level = text(p.name) || text(p.category1), statewide = p.statewide === 'Y';
      const shapes = statewide && !geometry ? [] : readShapes(geometry), areas = shapes.filter(s => s.type === 'area');
      return {
        ...base, kind: LEVELS.find(([re]) => re.test(text(p.category1)))?.[1] ?? 'info',
        title: [level, text(cap.event), text(p.action)].filter(Boolean).join(' · '),
        url: /^\d+$/.test(text(p.id)) ? EMERGENCY_SITE + '#!/warning/' + text(p.id) + '/moreinfo' : EMERGENCY_SITE,
        // The point in a warning is only where its label goes.
        shapes: areas.length ? areas : shapes, within: areas.length ? 1000 : 5000, ...(statewide ? { statewide } : {}),
      };
    }
    if (p.feedType !== 'incident' || /^(safe|complete|patrolled)$/i.test(status)) return undefined;
    const flood = /flood/i.test(kinds), fire = p.category1 === 'Fire' && !/building|structure|^other$/i.test(text(p.category2));
    if (!flood && !fire) return undefined;
    return {
      ...base, kind: flood ? 'flood' : 'fire', url: EMERGENCY_SITE, shapes: readShapes(geometry),
      title: [text(p.category2) || text(p.category1), status, text(p.sizeFmt)].filter(Boolean).join(' · '),
      // Fires are listed as one point, however big they are.
      within: flood || /^(under control|contained)$/i.test(status) ? 1000 : 5000,
    };
  });
}

/** Closed roads, and roads with flood, fire or landslip trouble that isn't over. */
export function readClosures(list: Array<Record<string, any>>): { ok: boolean; alerts: VictoriaAlert[] } {
  return collect(list, ({ properties, geometry }) => {
    const p = record(properties), impact = record(p.impact), type = text(impact.impactType), about = text(p.eventType) + ' ' + text(p.eventSubType);
    if (/^inactive$/i.test(text(p.status)) || /^(reopened|inactive)$/i.test(text(p.eventLocationStatus))) return undefined;
    const closed = /^road closed/i.test(type) || !!text(p.roadAccessType);
    if (!closed && (/^no blockage/i.test(type) || !/flood|landslip|\bfire\b/i.test(about.replace(/vehicle fire/gi, '')))) return undefined;
    const reference = record(p.reference), road = text(p.closedRoadName) || text(reference.localRoadName) || text(p.declaredRoadName);
    return {
      id: 'roads:' + (text(p.impactId) || text(p.id)), kind: 'closed', url: ROADS_SITE,
      title: [type || text(p.roadAccessType), text(p.eventType), text(impact.direction)].filter(x => x && x !== 'N/A').join(' · '),
      place: [road, text(reference.startIntersectionLocality)].filter(Boolean).join(', '),
      ...(text(p.description) ? { detail: text(p.description, 300) } : {}), ...(time(p.lastUpdated) ? { updated: time(p.lastUpdated) } : {}),
      // Room for a road drawn a little differently from the map the route was worked out on.
      shapes: readShapes(geometry), within: 40,
    };
  });
}

export class VictoriaAlerts {
  private readonly key?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly kept = new Map<string, { until: number; check: Promise<FeedCheck> }>();
  constructor(options: { roadsKey?: string; fetchImpl?: typeof fetch; now?: () => number } = {}) {
    this.key = options.roadsKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
  }
  /** Never throws: a feed that can't be read answers ok: false. */
  async check(): Promise<VictoriaChecks> {
    const [emergency, roads] = await Promise.all([
      this.feed('VicEmergency', async () => readEmergencies(await this.json(EMERGENCY_FEED), this.now())),
      this.key ? this.feed('Victorian road closures', () => this.closures()) : undefined,
    ]);
    return { emergency, ...(roads ? { roads } : {}) };
  }
  private feed(name: string, load: () => Promise<{ ok: boolean; alerts: VictoriaAlert[] }>): Promise<FeedCheck> {
    const kept = this.kept.get(name);
    if (kept && kept.until > this.now()) return kept.check;
    const entry = { until: Infinity, check: undefined as unknown as Promise<FeedCheck> };
    entry.check = load().catch(error => {
      console.warn(`Trip provider (${name}): ${failureReason(error)}`);
      return { ok: false, alerts: [] };
    }).then(found => {
      entry.until = this.now() + (found.ok ? KEEP_MS : KEEP_FAILURE_MS);
      return { ...found, checkedAt: new Date(this.now()).toISOString() };
    });
    this.kept.set(name, entry);
    return entry.check;
  }
  private async json(url: string, headers: Record<string, string> = {}): Promise<unknown> {
    // A redirect could carry the key to another server, so none is followed.
    const response = await this.fetchImpl(url, { headers: { accept: 'application/json', 'user-agent': 'Trip (https://github.com/trentnbauer/trip)', ...headers }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) { await response.body?.cancel(); throw new Error(`HTTP ${response.status}`); }
    return response.json();
  }
  private async page(page: number, limit: number): Promise<{ list: Array<Record<string, any>>; pages: number }> {
    const body = record(await this.json(`${ROADS_FEED}?page=${page}&limit=${limit}`, { KeyId: this.key! }));
    const pages = Number(record(body.meta).total_pages ?? NaN);
    if (!Number.isInteger(pages) || pages < 0) throw new TypeError('The feed does not say how long it is.');
    return { list: features(body.data), pages };
  }
  private async closures() {
    const first = await this.page(1, PAGE_SIZE), list = [...first.list];
    if (first.pages > MAX_PAGES) throw new Error(`The feed has ${first.pages} pages, too many to read.`);
    for (let n = 2; n <= first.pages; n++) list.push(...(await this.page(n, PAGE_SIZE)).list);
    return readClosures(list);
  }
  /** Asks for one closure, to show whether the key works. Throws when it doesn't. */
  async testKey(): Promise<void> { await this.page(1, 1); }
}

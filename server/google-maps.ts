// Google's own place card (Places UI Kit): the one Google Maps product whose terms allow it beside another company's map.
// Google's script runs in a small page of its own, so the app's content security policy stays as strict as without it.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { lang, tl } from '../lib/i18n.ts';
import { MemoryProviderCache } from './providers/cache.ts';
import type { SavedChecks } from './providers/saved-checks.ts';
import type { SettingsService } from './settings.ts';

const script = readFileSync(new URL('../web/google.js', import.meta.url), 'utf8');

/** GET /google: the page in the frame. It holds nothing private: the place comes in its # and the key from the API below. */
export function handleGooglePage(req: IncomingMessage, res: ServerResponse): boolean {
  if ((req.url ?? '/').split('?')[0] !== '/google' || (req.method !== 'GET' && req.method !== 'HEAD')) return false;
  const nonce = randomBytes(16).toString('base64');
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'SAMEORIGIN',
    // Google's strict policy for the Maps JavaScript API: only a script with the nonce, and what that script loads, can run.
    'content-security-policy': [
      "default-src 'self'", `script-src 'nonce-${nonce}' 'strict-dynamic' 'unsafe-eval' blob:`, "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src https://fonts.gstatic.com", "img-src 'self' data: blob: https://*.googleapis.com https://*.gstatic.com https://*.google.com https://*.googleusercontent.com https://*.ggpht.com",
      "connect-src 'self' data: blob: https://*.googleapis.com https://*.google.com https://*.gstatic.com", 'frame-src https://*.google.com', 'worker-src blob:',
      "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'self'",
    ].join('; '),
  }).end(req.method === 'HEAD' ? undefined : `<!doctype html><html lang="${lang()}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Google Maps</title><style>html,body{margin:0;height:100%}gmp-place-details,gmp-place-search{display:block;box-sizing:border-box;width:100%;height:100%;overflow:auto}gmp-place-details-compact{display:block;box-sizing:border-box;width:100%}[hidden]{display:none!important}</style><body><script nonce="${nonce}">${script}</script></body></html>`);
  return true;
}

const DAY = 86_400_000, LIMIT = 10_000, saidNo = new WeakSet<GooglePlaces>();

/**
 * Which Google place each stop is, and how many requests this month took. Place IDs are the only part of Google's answer
 * its terms let an app keep, so a place is searched for once, and its photos and reviews are asked for each time.
 */
export class GooglePlaces {
  private readonly saved: SavedChecks;
  private readonly now: () => number;
  // Also counted here, so a file that can't be written never lets the count stand still.
  private count = { month: '', used: 0 };
  constructor(saved: SavedChecks = new MemoryProviderCache({ maxEntries: 5000 }), now: () => number = Date.now) { this.saved = saved; this.now = now; }

  /** Google's free allowance starts again at midnight Pacific time on the 1st. */
  usage(): { used: number; limit: number } {
    const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit' }).format(this.now());
    const saved = Number(this.saved.get('used ' + month)) || 0;
    this.count = { month, used: Math.max(saved, this.count.month === month ? this.count.used : 0) };
    return { used: this.count.used, limit: LIMIT };
  }
  /** Counts one request before it is made. False once the month's free ones are used up. */
  spend(): boolean {
    if (this.usage().used >= LIMIT) {
      if (!saidNo.has(this)) console.warn(`Google Maps: this month's ${LIMIT} free requests are used up, so Trip stops asking until the 1st.`);
      saidNo.add(this);
      return false;
    }
    saidNo.delete(this);
    this.count.used++;
    this.saved.set('used ' + this.count.month, this.count.used, 400 * DAY); // outlives every place, so a full file never drops it
    return true;
  }
  /** The saved place ID, null when Google had no match, undefined when it hasn't been asked. */
  find(place: Place): string | null | undefined { return this.saved.get(key(place)) as string | null | undefined; }
  /** Google asks for IDs to be refreshed after 12 months. A place it didn't have is asked for again after 30 days. */
  save(place: Place, id: string | null): void { this.saved.set(key(place), id, (id ? 365 : 30) * DAY); }
}
interface Place { name: string; latitude: number; longitude: number }
const key = (p: Place) => `place ${p.latitude.toFixed(4)},${p.longitude.toFixed(4)} ${p.name.trim().toLowerCase()}`;

/**
 * /api/google-maps, behind sign-in. GET: how much of the month's allowance is used.
 * POST { name, latitude, longitude }: before asking Google about a place. Counts the request and answers { key, placeId }; a null placeId
 * means Google has no such place, and none means search for it. `again` searches whatever is saved.
 * PUT { ..., placeId }: what the search found. Counts the request that shows it.
 * A browser needs the key itself, so this is the one place a saved key is given out: Google limits it to Trip's address instead.
 */
export async function handleGoogleMapsApi(req: IncomingMessage, res: ServerResponse, settings: SettingsService | undefined, places: GooglePlaces): Promise<boolean> {
  if ((req.url ?? '/').split('?')[0] !== '/api/google-maps') return false;
  const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body)); return true; };
  if (!['GET', 'POST', 'PUT'].includes(req.method ?? '')) { res.writeHead(405, { allow: 'GET, POST, PUT' }).end(); return true; }
  const apiKey = settings?.effective().GOOGLE_MAPS_API_KEY;
  if (!apiKey) return send(503, { error: tl('Google Maps is not set up on this server.'), notConfigured: true });
  if (req.method === 'GET') return send(200, places.usage());
  if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') return send(415, { error: tl('Content-Type must be application/json') });
  let text = '', body: Record<string, unknown> | undefined;
  for await (const chunk of req) { text += chunk; if (text.length > 8192) return send(413, { error: tl('Request body is too large') }); }
  try { const parsed: unknown = JSON.parse(text); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed as Record<string, unknown>; } catch {}
  const { name, latitude, longitude, placeId, again } = body ?? {};
  const within = (v: unknown, max: number): v is number => typeof v === 'number' && Math.abs(v) <= max;
  if (typeof name !== 'string' || !name.trim() || name.length > 200 || !within(latitude, 90) || !within(longitude, 180)
    || (req.method === 'PUT' && placeId !== null && !(typeof placeId === 'string' && /^[\w-]{1,1000}$/.test(placeId)))) return send(400, { error: tl('Validation failed') });
  const place = { name, latitude, longitude }, spent = () => send(429, { error: tl('This month\'s free Google requests are used up.') });
  if (req.method === 'PUT') {
    places.save(place, placeId as string | null);
    return placeId === null || places.spend() ? send(200, {}) : spent();
  }
  const saved = again === true ? undefined : places.find(place);
  return saved === null || places.spend() ? send(200, { key: apiKey, placeId: saved }) : spent();
}

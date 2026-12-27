import { AsyncLocalStorage } from 'node:async_hooks';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { inLang, lang, langContext, localeFor, resolveLang, tl } from '../lib/i18n.ts';
import { handleTripApi } from './trips/api.ts';
import { isPage } from './pages.ts';
import { guardTripRequest } from './trips/sharing.ts';
import { handleSharedTripPage } from './trips/share-link.ts';
import { handleTripStopApi } from './trips/stop-api.ts';
import { handleTripExportApi } from './trips/export-api.ts';
import { handleTripRevisionApi } from './trips/revision-api.ts';
import { handleTripRouteLegApi } from './trips/route-legs-api.ts';
import { handleTripRoadAlertsApi } from './trips/road-alerts-api.ts';
import { handleTripFuelApi } from './trips/fuel-api.ts';
import { handleTripProgressApi } from './trips/progress-api.ts';
import { handleTripIdeasApi } from './trips/ideas-api.ts';
import { handleTripChecklistApi } from './trips/checklist-api.ts';
import { handleTripJournalApi } from './trips/journal-api.ts';
import { handleJournalExport } from './trips/journal-export.ts';
import { handleTripCostApi, type TripCostStore } from './trips/costs.ts';
import { handleTripJournalTimelineApi } from './trips/journal-timeline-api.ts';
import { handleTripCompletionApi } from './trips/completion-api.ts';
import { handleTripPhotoApi } from './trips/photo-api.ts';
import { handleTripTrackApi } from './trips/track-api.ts';
import { handleTripGarageVehicleApi } from './trips/garage-vehicle-api.ts';
import { handleTripGarageChecklistApi } from './trips/garage-checklist-api.ts';
import { handleTripGarageReturnApi } from './trips/garage-return-api.ts';
import type { TripGarageVehicleStore } from './trips/garage-vehicle-store.ts';
import type { TripTrackStore } from './trips/track-store.ts';
import type { TripPhotoStore } from './trips/photo-store.ts';
import type { TripCompletionStore } from './trips/completion-store.ts';
import type { JournalStore } from './trips/journal-store.ts';
import type { TripStore } from './trips/store.ts';
import { handleProviderApi, type ProviderApiOptions } from './providers/api.ts';
import { handleItinerarySuggestionApi } from './trips/suggestions-api.ts';
import { handleAdminApi, type SecretBox, type SettingsService } from './settings.ts';
import { handleEnvExportApi } from './env-export.ts';
import { handleBackupAdminApi, type BackupAdminService } from './backup-admin.ts';
import { handleActivityLogApi } from './activity-log-api.ts';
import { handleAiLogApi } from './ai-log-api.ts';
import type { ActivityEventInput, ActivityLogStore } from './activity-log.ts';
import type { Auth } from './auth.ts';
import { handlePreferencesApi } from './preferences.ts';
import { handleSecurityAdminApi, type SecurityAdminService } from './security-api.ts';
import { handleTunnelAdminApi, type TunnelAdminService } from './tunnel-api.ts';
import type { ReleasesInfo } from './releases.ts';
import { GooglePlaces, handleGoogleMapsApi, handleGooglePage } from './google-maps.ts';
import { handleGarageAdminApi, handleGarageVehiclesApi, type GarageAdminService } from './garage-api.ts';

// The starting point of the app: replace the page with your own. /healthz must stay: Docker's health check and CI use it.
export const version = process.env.APP_VERSION || 'dev';

// Each request keeps its own language across awaits, so tl() answers in the reader's language (wiki: Translating).
const als = new AsyncLocalStorage<readonly [string, string]>();
langContext({ get: () => als.getStore(), run: (pair, fn) => als.run(pair, fn) });

/** The browser's languages, best first, from an Accept-Language header such as "de-DE,de;q=0.9,en;q=0.8". */
export const acceptLangs = (h = ''): string[] => h.split(',').map((x) => x.split(';')[0].trim()).filter(Boolean);

export interface SecurityProtection {
  ipOf(req: IncomingMessage): string;
  blocked(ip: string): Promise<boolean>;
  failure(ip: string): void;
  signal?(ip: string, type: SecuritySignalType): void;
}

export interface AppOptions {
  tripStore?: TripStore;
  journalStore?: JournalStore;
  costStore?: TripCostStore;
  completionStore?: TripCompletionStore;
  photoStore?: TripPhotoStore;
  trackStore?: TripTrackStore;
  garageVehicleStore?: TripGarageVehicleStore;
  providers?: ProviderApiOptions;
  settings?: SettingsService;
  /** Which Google place each stop is, and the month's count of requests. In memory without it. */
  googlePlaces?: GooglePlaces;
  /** Seals what has to be shown again later: read-only links. */
  secretBox?: SecretBox;
  /** Sign-in. Without it every route is open (tests that don't need accounts). */
  auth?: Auth;
  security?: SecurityProtection;
  securitySignals?: SecuritySignalObserver;
  securityAdmin?: SecurityAdminService;
  /** Requests per address per minute before HTTP 429; 0 or unset turns it off. */
  rateLimit?: { over(ip: string): boolean };
  tunnelAdmin?: TunnelAdminService;
  garageAdmin?: GarageAdminService;
  backupAdmin?: BackupAdminService;
  /** What's new: this version and Trip's recent GitHub releases. */
  releases?: (current: string) => Promise<ReleasesInfo>;
  activityLog?: ActivityLogStore;
}

/** The inline theme script in index.html, allowed by its hash so no other inline script can run. */
const inlineScriptHashes = (() => {
  try {
    const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
    return [...html.matchAll(/<script>([\s\S]*?)<\/script\s*>/gi)].map(m => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`).join(' ');
  } catch { return ''; }
})();
/** Gives each local script and stylesheet in index.html an address that changes with its contents, so a copy cached under last version's address is never run with this page. */
const versionAssets = (html: string, assets: Record<string, { file: string }>): string =>
  html.replace(/(src|href)="(\/[\w-]+\.(?:js|css))"/g, (whole, attribute: string, path: string) => assets[path]
    ? `${attribute}="${path}?v=${createHash('sha256').update(readFileSync(new URL(assets[path].file, import.meta.url))).digest('hex').slice(0, 12)}"` : whole);
/** The one package the page loads from unpkg.com, which would otherwise serve anyone's code. */
const MAPLIBRE = 'https://unpkg.com/maplibre-gl@5.24.1/dist/';
/** Sent with every answer; a handler's own headers (a stricter CSP on shared pages and photos) replace these. */
export const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy': [
    "default-src 'self'",
    `script-src 'self' ${MAPLIBRE} https://challenges.cloudflare.com ${inlineScriptHashes}`.trim(),
    `style-src 'self' 'unsafe-inline' ${MAPLIBRE} https://fonts.googleapis.com`,
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    `connect-src 'self' ${MAPLIBRE} https://tiles.openfreemap.org`,
    "frame-src 'self' https://challenges.cloudflare.com",
    "worker-src 'self' blob:", "manifest-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; '),
  'x-content-type-options': 'nosniff',
  // OpenFreeMap asks web apps that save maps for offline use to send the site's origin as Referer, so not no-referrer.
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'DENY',
};

/**
 * Another website must not make changes with a visitor's sign-in, or on a server with sign-in off. SameSite=Lax cookies alone
 * don't stop a page on a sibling subdomain. Browsers let any page send the body types refused here without asking Trip first.
 * shortcut: over plain http browsers don't send Sec-Fetch-Site, so a POST without a body still gets through there; compare
 * Origin with the public address if that matters (not with Host, which some proxies replace).
 */
function refuseOtherSites(req: IncomingMessage): { status: number; error: string } | undefined {
  if (req.method === 'GET' || req.method === 'HEAD' || req.headers.authorization) return undefined; // a browser never adds an API key by itself
  const site = req.headers['sec-fetch-site'];
  if (site === 'cross-site' || site === 'same-site') return { status: 403, error: tl('Changes can only be made from Trip’s own pages.') };
  const sent = req.headers['content-type'], type = sent?.split(';', 1)[0].trim().toLowerCase();
  const hasBody = Number(req.headers['content-length']) > 0 || !!req.headers['transfer-encoding'];
  if (hasBody && (type === undefined || ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data'].includes(type))) return { status: 415, error: tl('Content-Type must be application/json') };
  return undefined;
}

export function createHandler(options: AppOptions = {}) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    // shortcut: the browser's languages only; once there are accounts, use the person's saved choice first (langOf in lib/i18n.ts).
    const langs = acceptLangs(req.headers['accept-language']), l = resolveLang(undefined, langs);
    inLang(l, localeFor(l, langs), () => {
      void route(req, res, options).catch(error => {
        console.error(`${req.method} request failed:`, error); // no address: a shared link's holds its token
        if (res.headersSent) {
          res.destroy();
          return;
        }
        const body = JSON.stringify({ error: tl('Internal server error') });
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(body);
      });
    });
  };
}

/** Default handler retained for health checks and tests that do not need a trip database. */
export const handle = createHandler();

/** The address asked for, or undefined when it can't be read, or would be read differently a second time. */
function readAddress(raw = '/'): URL | undefined {
  if (/^[/\\]{2}/.test(raw)) return undefined; // '//x/api' names another host
  try {
    const url = new URL(raw, 'http://localhost');
    decodeURIComponent(url.pathname);
    return url.pathname.startsWith('//') ? undefined : url;
  } catch { return undefined; }
}

async function route(req: IncomingMessage, res: ServerResponse, options: AppOptions): Promise<void> {
  const tripStore = options.tripStore;
  const logActivity = (request: IncomingMessage, event: Pick<ActivityEventInput, 'type' | 'summary' | 'metadata'>): void => {
    if (!options.activityLog) return;
    const user = options.auth?.userFor(request);
    try {
      options.activityLog.record({
        ...event,
        ...(user ? { actorId: user.id, actorName: user.name } : {}),
        ...(options.auth ? { ip: options.auth.clientAddress(request) } : {}),
      });
    } catch (error) { console.warn('Could not write activity event:', error); }
  };
  // One reading of the address for every check and handler: '//x/api/trips' and '/./api/trips' would otherwise look different to each.
  const sent = (req.url ?? '/').split('?')[0], url = readAddress(req.url), path = url?.pathname ?? '/';
  if (path !== '/healthz' && options.security) {
    const ip = options.security.ipOf(req);
    const admin = !!options.auth && !options.auth.disabled && options.auth.userFor(req)?.role === 'admin';
    if (!admin && ip && await options.security.blocked(ip)) {
      res.writeHead(403, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify({ error: tl('This address is temporarily blocked.') }));
      return;
    }
    if (!admin && ip && options.rateLimit?.over(ip)) {
      res.writeHead(429, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '60' }).end(JSON.stringify({ error: tl('Too many requests. Try again shortly.') }));
      return;
    }
    if (!admin && ip && options.securitySignals && options.security.signal) {
      res.once('finish', () => {
        const events = options.securitySignals?.observe({ ip, method: req.method || 'GET', path: sent, statusCode: res.statusCode,
          signedIn: !!options.auth && !options.auth.disabled && !!options.auth.userFor(req) }) ?? [];
        for (const event of events) options.security?.signal?.(ip, event);
      });
    }
  }
  if (!url) {
    res.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify({ error: tl('This address isn’t valid.') }));
    return;
  }
  req.url = url.pathname + url.search;
  if (req.method === 'GET' || req.method === 'HEAD') {
    const assets: Record<string, { file: string; type: string }> = {
      '/': { file: '../web/index.html', type: 'text/html; charset=utf-8' },
      '/app.js': { file: '../web/app.js', type: 'text/javascript; charset=utf-8' },
      '/polyline.js': { file: '../web/polyline.js', type: 'text/javascript; charset=utf-8' },
      '/hours.js': { file: '../web/hours.js', type: 'text/javascript; charset=utf-8' },
      '/map.js': { file: '../web/map.js', type: 'text/javascript; charset=utf-8' },
      '/styles.css': { file: '../web/styles.css', type: 'text/css; charset=utf-8' },
      '/phone.css': { file: '../web/phone.css', type: 'text/css; charset=utf-8' },
      '/admin-panels.js': { file: '../web/src/admin-panels.js', type: 'text/javascript; charset=utf-8' },
      '/admin-panels.css': { file: '../web/src/admin-panels.css', type: 'text/css; charset=utf-8' },
      '/sw.js': { file: '../web/sw.js', type: 'text/javascript; charset=utf-8' },
      '/favicon.svg': { file: '../web/favicon.svg', type: 'image/svg+xml' },
    };
    const asset = assets[isPage(path) ? '/' : path];
    if (asset) {
      const file = readFileSync(new URL(asset.file, import.meta.url));
      const content = asset.type.startsWith('text/html') ? Buffer.from(versionAssets(file.toString('utf8'), assets)) : file;
      // no-cache: the browser asks every time. A proxy can replace it (Cloudflare does, with 4 hours), so the page also asks for its scripts by content hash.
      res.writeHead(200, { 'content-type': asset.type, 'cache-control': 'no-cache', 'content-length': content.byteLength });
      res.end(req.method === 'HEAD' ? undefined : content);
      return;
    }
  }
  if (path === '/healthz') {
    res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
    return;
  }

  const refused = path.startsWith('/api/') && refuseOtherSites(req);
  if (refused) {
    res.writeHead(refused.status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify({ error: refused.error }));
    return;
  }

  if (handleGooglePage(req, res)) return;
  // Public, no sign-in: a trip's page, opened by its secret read-only or co-driver link.
  if (await handleSharedTripPage(req, res, tripStore, options.providers, options)) return;
  if (options.auth && (path === '/api/v1' || path.startsWith('/api/v1/')) && options.auth.apiKeyRequest(req, res)) return;
  if (options.auth && await options.auth.handle(req, res)) return;
  if (await handleSecurityAdminApi(req, res, options.securityAdmin, (request, event) => logActivity(request, {
    type: event.type, summary: event.type === 'ban_added' ? 'Added IP ban for ' + (event.targetIp ?? 'unknown address') : 'Removed IP ban ' + (event.decisionId ?? ''),
    metadata: { targetIp: event.targetIp, duration: event.duration, decisionId: event.decisionId },
  }), options.security?.ipOf(req))) return;
  if (await handleTunnelAdminApi(req, res, options.tunnelAdmin, (request, keys) => logActivity(request, {
    type: 'settings_changed', summary: 'Updated tunnel settings: ' + keys.join(', '), metadata: { keys },
  }))) return;
  if (path === '/api/releases' && req.method === 'GET') {
    // Behind sign-in (auth.handle above); without a releases source the version alone is still shown.
    const info = options.releases ? await options.releases(version) : { current: version, releases: [], all: [], source: 'none' };
    // Which optional parts work here, so the page can leave out buttons that would only lead to an error. AI ideas pick from real places.
    const features = { ai: !!options.providers?.itinerary && !!options.providers.places, garage: !!options.garageAdmin?.status().enabled, photos: !!options.providers?.photos, google: !!options.settings?.effective().GOOGLE_MAPS_API_KEY };
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify({ ...info, features }));
    return;
  }
  if (await handleGoogleMapsApi(req, res, options.settings, options.googlePlaces ??= new GooglePlaces())) return;
  if (await handleGarageAdminApi(req, res, options.garageAdmin)) return;
  if (await handleGarageVehiclesApi(req, res, options.garageAdmin)) return;
  if (await handleEnvExportApi(req, res, options.settings, options.auth)) return;
  if (handleBackupAdminApi(req, res, options.backupAdmin, options.auth, (request, backupName) => logActivity(request, {
    type: 'backup_created', summary: 'Created backup ' + backupName, metadata: { name: backupName, source: 'manual' },
  }))) return;
  if (handleActivityLogApi(req, res, options.activityLog, options.auth)) return;
  if (await handleAiLogApi(req, res, options.settings, options.auth)) return;
  if (await handleAdminApi(req, res, options.settings, (request, keys) => logActivity(request, {
    type: 'settings_changed', summary: 'Updated settings: ' + keys.join(', '), metadata: { keys },
  }))) return;
  const signedIn = options.auth && !options.auth.disabled ? options.auth.userFor(req) : undefined;
  if (await handlePreferencesApi(req, res, tripStore, signedIn)) return;
  if (await guardTripRequest(req, res, tripStore, signedIn, event => logActivity(req, event), options.secretBox)) return;
  if (await handleItinerarySuggestionApi(req, res, tripStore, options.providers, signedIn)) return;
  if (await handleProviderApi(req, res, options.providers)) return;
  if (await handleTripRevisionApi(req, res, tripStore, options.photoStore)) return;
  if (await handleTripRouteLegApi(req, res, tripStore, options.providers)) return;
  if (await handleTripRoadAlertsApi(req, res, tripStore, options.providers?.alerts, options.completionStore)) return;
  if (await handleTripFuelApi(req, res, tripStore, options.garageVehicleStore, options.garageAdmin)) return;
  if (await handleTripProgressApi(req, res, tripStore)) return;
  if (await handleTripIdeasApi(req, res, tripStore)) return;
  if (await handleTripChecklistApi(req, res, tripStore)) return;
  if (await handleTripCostApi(req, res, options.costStore, tripStore)) return;
  if (handleJournalExport(req, res, options.journalStore, options.photoStore, tripStore, options.completionStore)) return;
  if (await handleTripJournalTimelineApi(req, res, options.journalStore, options.photoStore, tripStore)) return;
  if (await handleTripJournalApi(req, res, options.journalStore, tripStore)) return;
  if (await handleTripCompletionApi(req, res, options.completionStore, tripStore, options.trackStore)) return;
  if (await handleTripPhotoApi(req, res, options.photoStore, tripStore, options.trackStore)) return;
  if (await handleTripTrackApi(req, res, options.trackStore, tripStore)) return;
  if (await handleTripGarageVehicleApi(req, res, options.garageVehicleStore, tripStore, options.garageAdmin)) return;
  if (await handleTripGarageReturnApi(req, res, options.garageVehicleStore, tripStore, options.costStore, options.completionStore, options.garageAdmin, sent => logActivity(req, {
    type: 'garage_updated', summary: `Sent to Garage for ${sent.carLabel.slice(0, 100)}: ${[...(sent.fillUps ? ['fill-ups: ' + sent.fillUps] : []), ...(sent.odometer ? ['odometer ' + sent.odometer] : [])].join(', ')}`, metadata: sent,
  }))) return;
  if (await handleTripGarageChecklistApi(req, res, options.garageVehicleStore, tripStore, options.garageAdmin)) return;
  if (await handleTripExportApi(req, res, tripStore)) return;
  if (await handleTripStopApi(req, res, tripStore, signedIn)) return;
  if (await handleTripApi(req, res, tripStore, signedIn, () => options.garageVehicleStore?.cars() ?? {}, () => options.completionStore?.started() ?? {}, options.photoStore)) return;
  if (path === '/' && (req.method === 'GET' || req.method === 'HEAD')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-language': lang() }).end(`<!doctype html><html lang="${lang()}"><title>App</title><p>${tl('Running version {version}.', { version })}</p></html>`);
    return;
  }
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end(tl('Not found'));
}

// Google's own place card (Places UI Kit): the one Google Maps product whose terms allow it beside another company's map.
// Google's script runs in a small page of its own, so the app's content security policy stays as strict as without it.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { lang, tl } from '../lib/i18n.ts';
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
  }).end(req.method === 'HEAD' ? undefined : `<!doctype html><html lang="${lang()}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Google Maps</title><style>html,body{margin:0;height:100%}gmp-place-details,gmp-place-search{display:block;box-sizing:border-box;width:100%;height:100%;overflow:auto}[hidden]{display:none!important}</style><body><script nonce="${nonce}">${script}</script></body></html>`);
  return true;
}

/** GET /api/google-maps, behind sign-in. A browser needs the key itself, so this is the one place a saved key is given out: Google limits it to Trip's address instead. */
export function handleGoogleMapsApi(req: IncomingMessage, res: ServerResponse, settings?: SettingsService): boolean {
  if ((req.url ?? '/').split('?')[0] !== '/api/google-maps') return false;
  if (req.method !== 'GET') { res.writeHead(405, { allow: 'GET' }).end(); return true; }
  const key = settings?.effective().GOOGLE_MAPS_API_KEY;
  res.writeHead(key ? 200 : 503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    .end(JSON.stringify(key ? { key } : { error: tl('Google Maps is not set up on this server.'), notConfigured: true }));
  return true;
}

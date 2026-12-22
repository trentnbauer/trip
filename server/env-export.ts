// Running config → env file (TEMPLATE.md §3). Admins only. Shows every variable the running config
// would produce and builds trip.env on request, secrets included, without ever writing it to disk.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl, tx, tlog } from '../lib/i18n.ts';
import { envBool } from './env.ts';
import type { Auth } from './auth.ts';
import { SETTINGS, type SettingsService } from './settings.ts';

/** Server settings read only from the environment, in .env.example order. Secrets are marked. */
export const ENV_ONLY: ReadonlyArray<{ key: string; secret?: boolean }> = [
  { key: 'TZ' }, { key: 'AUTH_DISABLE' }, { key: 'TRUST_PROXY' },
  { key: 'OSRM_REGION' },
  { key: 'BACKUP_INTERVAL_HOURS' }, { key: 'BACKUP_RETENTION_DAYS' }, { key: 'BACKUP_RUN_ON_START' },
  { key: 'CROWDSEC_DISABLE' }, { key: 'CROWDSEC_LAPI_URL' }, { key: 'BOUNCER_KEY_trip', secret: true },
  { key: 'CROWDSEC_TRUSTED_PROXIES' }, { key: 'CROWDSEC_FAILURE_ACTION' }, { key: 'CROWDSEC_LOG_FILE' },
  { key: 'CROWDSEC_MACHINE_FILE' }, { key: 'CROWDSEC_MACHINE_ID' }, { key: 'CROWDSEC_MACHINE_PASSWORD', secret: true },
  { key: 'RATE_LIMIT_PER_MINUTE' },
  { key: 'FAIL2BAN_DISABLE' }, { key: 'FAIL2BAN_DIR' },
  { key: 'TURNSTILE_SITE_KEY' }, { key: 'TURNSTILE_SECRET_KEY', secret: true }, { key: 'TURNSTILE_FAILURE_ACTION' }, { key: 'TURNSTILE_DISABLE' },
];
/** Left out of the file: runtime state. APP_SECRET_KEY is never listed. Unlike TEMPLATE.md §3, the Cloudflare API setup
 * is exported (the owner's choice), so a moved server can bring its tunnel back up. */
const LEFT_OUT = new Set(['APP_HOSTNAME_PREVIOUS']);
const RECENT_SIGN_IN_MS = 5 * 60 * 1000;

export type EnvStatus = 'same' | 'different' | 'app-only' | 'env-only';
export interface EnvVariable { key: string; secret: boolean; status: EnvStatus; value?: string }

/** What the running config would produce. Secret values never leave this module except in the download. */
export function envVariables(settings: SettingsService): Array<EnvVariable & { exportValue: string }> {
  const env = settings.environment(), saved = settings.saved(), out: Array<EnvVariable & { exportValue: string }> = [];
  for (const s of SETTINGS) {
    if (LEFT_OUT.has(s.key)) continue;
    const fromEnv = env[s.key]?.trim(), fromApp = saved[s.key];
    if (!fromEnv && !fromApp) continue;
    const status: EnvStatus = fromEnv && fromApp ? (fromEnv === fromApp ? 'same' : 'different') : fromEnv ? 'env-only' : 'app-only';
    out.push({ key: s.key, secret: s.secret, status, exportValue: (fromEnv || fromApp)!, ...(s.secret ? {} : { value: fromEnv || fromApp }) });
  }
  for (const v of ENV_ONLY) {
    const value = env[v.key]?.trim();
    if (value) out.push({ key: v.key, secret: !!v.secret, status: 'env-only', exportValue: value, ...(v.secret ? {} : { value }) });
  }
  return out;
}

/** Quotes a value that could be misread: spaces, #, quotes, = or a backslash. */
export function envLine(key: string, value: string): string {
  return `${key}=${/[\s#"'=\\$`]/.test(value) ? `"${value.replace(/[\\"$`]/g, c => '\\' + c)}"` : value}`;
}

export function envFile(settings: SettingsService, now = new Date()): string {
  return [
    `# Trip settings, exported ${now.toISOString()}. Contains secrets: keep it private.`,
    '# Exporting is locked off by the line below, so the secrets can only be downloaded once.',
    'ALLOW_ENV_EXPORT=false',
    ...envVariables(settings).map(v => envLine(v.key, v.exportValue)),
    '',
  ].join('\n');
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}

/** GET /api/admin/env, PUT /api/admin/env/export {enabled} and GET /api/admin/env/download. */
export async function handleEnvExportApi(req: IncomingMessage, res: ServerResponse, settings?: SettingsService, auth?: Auth): Promise<boolean> {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '');
  if (path !== '/api/admin/env' && !path.startsWith('/api/admin/env/')) return false;
  // Admins only, checked here as well as at the sign-in gate. With no sign-in configured, nobody qualifies.
  const user = auth?.userFor(req);
  if (!user || user.role !== 'admin') { send(res, 403, { error: tl('Only admins can do this.') }); return true; }
  if (!settings) { send(res, 503, { error: tl('Settings storage is unavailable') }); return true; }
  const lockedOff = settings.environment().ALLOW_ENV_EXPORT !== undefined && !envBool(settings.environment().ALLOW_ENV_EXPORT);
  const enabled = !lockedOff && settings.envExportOn();
  try {
    if (path === '/api/admin/env' && req.method === 'GET') {
      send(res, 200, { enabled, lockedOff, variables: envVariables(settings).map(({ exportValue: _, ...v }) => v) });
      return true;
    }
    if (path === '/api/admin/env/export' && req.method === 'PUT') {
      let body: unknown;
      try {
        const chunks: Buffer[] = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > 1024) throw new RangeError(); chunks.push(Buffer.from(chunk)); }
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch { throw new RangeError(tx('Send {"enabled": true} or {"enabled": false}.')); }
      if (!body || typeof body !== 'object' || Array.isArray(body) || typeof (body as { enabled?: unknown }).enabled !== 'boolean' || Object.keys(body).length !== 1) {
        throw new RangeError(tx('Send {"enabled": true} or {"enabled": false}.'));
      }
      const on = (body as { enabled: boolean }).enabled;
      if (on) {
        if (lockedOff) throw new RangeError(tx('ALLOW_ENV_EXPORT=false locks the export off.'));
        if (user.id === 'auth-disabled') throw new RangeError(tx('Turn sign-in back on (AUTH_DISABLE) before exporting settings.'));
        if (!user.signedInAt || Date.now() - Date.parse(user.signedInAt) > RECENT_SIGN_IN_MS) {
          throw new RangeError(tx('Sign out and sign in again, then turn this on within 5 minutes.'));
        }
      }
      settings.setEnvExport(on);
      console.log(`${user.name} turned the env file export ${on ? 'on' : 'off'}.`);
      send(res, 200, { enabled: on });
      return true;
    }
    if (path === '/api/admin/env/download' && req.method === 'GET') {
      // With sign-in off anyone could download the secrets, so the download waits until it is back on.
      if (user.id === 'auth-disabled') { send(res, 403, { error: tl('Turn sign-in back on (AUTH_DISABLE) before exporting settings.') }); return true; }
      if (!enabled) { send(res, 403, { error: tl(lockedOff ? 'ALLOW_ENV_EXPORT=false locks the export off.' : 'Turn the export on first.') }); return true; }
      console.log(`${user.name} downloaded the env file.`);
      res.writeHead(200, {
        'content-type': 'text/plain; charset=utf-8', 'content-disposition': 'attachment; filename="trip.env"',
        'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
      }).end(envFile(settings));
      return true;
    }
    send(res, 405, { error: tl('Method not allowed.') });
  } catch (error) {
    if (error instanceof RangeError) send(res, 400, { error: tlog(error.message) });
    else throw error;
  }
  return true;
}

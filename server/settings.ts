import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { join, resolve } from 'node:path';
import { tl, tlog, tx } from '../lib/i18n.ts';
import { envBool } from './env.ts';
import { audienceTag, teamDomain } from './access.ts';
import { safeIssuer } from './oidc.ts';
import type { SavedChecks } from './providers/saved-checks.ts';
import { replyExcerpt } from './providers/request.ts';
import { createProvidersFromEnv, OTHER_AIS, splitServers, type ProviderEnvironment } from './providers/config.ts';
import type { ProviderApiOptions } from './providers/api.ts';
import { CommonsPhotosProvider } from './providers/commons-photos.ts';
import { VictoriaAlerts } from './providers/victoria-alerts.ts';

/** Admin settings, named by the environment variable that sets each one. */
export const SETTINGS = [
  { key: 'PROVIDER_USER_AGENT', section: 'maps', url: false, secret: false },
  { key: 'NOMINATIM_BASE_URL', section: 'maps', url: true, secret: false },
  { key: 'OVERPASS_ENDPOINT', section: 'maps', url: true, secret: false },
  { key: 'VALHALLA_BASE_URL', section: 'maps', url: true, secret: false },
  { key: 'OSRM_BASE_URL', section: 'maps', url: true, secret: false },
  { key: 'WEATHER_BASE_URL', section: 'maps', url: true, secret: false },
  { key: 'AI_BASE_URL', section: 'ai', url: true, secret: false },
  { key: 'AI_MODEL', section: 'ai', url: false, secret: false },
  { key: 'AI_PROVIDER_NAME', section: 'ai', url: false, secret: false },
  { key: 'AI_API_KEY', section: 'ai', url: false, secret: true },
  { key: 'AI_BACKUP_BASE_URL', section: 'ai', url: true, secret: false },
  { key: 'AI_BACKUP_MODEL', section: 'ai', url: false, secret: false },
  { key: 'AI_BACKUP_API_KEY', section: 'ai', url: false, secret: true },
  { key: 'AI_BACKUP_MODE', section: 'ai', url: false, secret: false },
  { key: 'AI_3_BASE_URL', section: 'ai', url: true, secret: false },
  { key: 'AI_3_MODEL', section: 'ai', url: false, secret: false },
  { key: 'AI_3_API_KEY', section: 'ai', url: false, secret: true },
  { key: 'AI_3_MODE', section: 'ai', url: false, secret: false },
  { key: 'AI_4_BASE_URL', section: 'ai', url: true, secret: false },
  { key: 'AI_4_MODEL', section: 'ai', url: false, secret: false },
  { key: 'AI_4_API_KEY', section: 'ai', url: false, secret: true },
  { key: 'AI_4_MODE', section: 'ai', url: false, secret: false },
  { key: 'AI_5_BASE_URL', section: 'ai', url: true, secret: false },
  { key: 'AI_5_MODEL', section: 'ai', url: false, secret: false },
  { key: 'AI_5_API_KEY', section: 'ai', url: false, secret: true },
  { key: 'AI_5_MODE', section: 'ai', url: false, secret: false },
  { key: 'TUNNEL_ENABLED', section: 'tunnel', url: false, secret: false },
  { key: 'TUNNEL_NAME', section: 'tunnel', url: false, secret: false },
  { key: 'CLOUDFLARE_ACCOUNT_ID', section: 'tunnel', url: false, secret: false },
  { key: 'CLOUDFLARE_API_TOKEN', section: 'tunnel', url: false, secret: true },
  { key: 'APP_HOSTNAME', section: 'tunnel', url: false, secret: false },
  { key: 'APP_HOSTNAME_PREVIOUS', section: 'tunnel', url: false, secret: false },
  { key: 'ACCESS_ALLOW', section: 'tunnel', url: false, secret: false },
  { key: 'TUNNEL_TOKEN', section: 'tunnel', url: false, secret: true },
  { key: 'GARAGE_BASE_URL', section: 'garage', url: true, secret: false },
  { key: 'GARAGE_API_KEY', section: 'garage', url: false, secret: true },
  { key: 'OAUTH_ISSUER', section: 'signin', url: true, secret: false },
  { key: 'OAUTH_CLIENT_ID', section: 'signin', url: false, secret: false },
  { key: 'OAUTH_CLIENT_SECRET', section: 'signin', url: false, secret: true },
  { key: 'OAUTH_NAME', section: 'signin', url: false, secret: false },
  { key: 'OAUTH_TRUST_EMAIL', section: 'signin', url: false, secret: false },
  { key: 'ACCESS_TEAM_DOMAIN', section: 'signin', url: false, secret: false },
  { key: 'ACCESS_AUD', section: 'signin', url: false, secret: false },
  { key: 'APP_URL', section: 'email', url: false, secret: false },
  { key: 'SMTP_HOST', section: 'email', url: false, secret: false },
  { key: 'SMTP_PORT', section: 'email', url: false, secret: false },
  { key: 'SMTP_SECURITY', section: 'email', url: false, secret: false },
  { key: 'SMTP_USER', section: 'email', url: false, secret: false },
  { key: 'SMTP_PASSWORD', section: 'email', url: false, secret: true },
  { key: 'SMTP_FROM', section: 'email', url: false, secret: false },
  { key: 'SMTP_FROM_NAME', section: 'email', url: false, secret: false },
  { key: 'TURNSTILE_SITE_KEY', section: 'security', url: false, secret: false },
  { key: 'TURNSTILE_SECRET_KEY', section: 'security', url: false, secret: true },
  { key: 'TURNSTILE_FAILURE_ACTION', section: 'security', url: false, secret: false },
  { key: 'CROWDSEC_TRUSTED_PROXIES', section: 'security', url: false, secret: false },
  { key: 'CROWDSEC_FAILURE_ACTION', section: 'security', url: false, secret: false },
  { key: 'RATE_LIMIT_PER_MINUTE', section: 'security', url: false, secret: false },
  { key: 'BACKUP_INTERVAL_HOURS', section: 'backups', url: false, secret: false },
  { key: 'BACKUP_RETENTION_DAYS', section: 'backups', url: false, secret: false },
  { key: 'BACKUP_RUN_ON_START', section: 'backups', url: false, secret: false },
  { key: 'BACKUP_DISABLE', section: 'backups', url: false, secret: false },
  { key: 'NOMINATIM_DISABLE', section: 'maps', url: false, secret: false },
  { key: 'OVERPASS_DISABLE', section: 'maps', url: false, secret: false },
  { key: 'VALHALLA_DISABLE', section: 'maps', url: false, secret: false },
  { key: 'OSRM_DISABLE', section: 'maps', url: false, secret: false },
  { key: 'WEATHER_DISABLE', section: 'maps', url: false, secret: false },
  { key: 'COMMONS_DISABLE', section: 'maps', url: false, secret: false },
  { key: 'GOOGLE_MAPS_API_KEY', section: 'maps', url: false, secret: true },
  { key: 'GOOGLE_MAPS_DISABLE', section: 'maps', url: false, secret: false },
  { key: 'VICTORIA_ROADS_API_KEY', section: 'maps', url: false, secret: true },
  { key: 'ROAD_ALERTS_DISABLE', section: 'maps', url: false, secret: false },
  { key: 'AI_DISABLE', section: 'ai', url: false, secret: false },
  { key: 'AI_LOG', section: 'ai', url: false, secret: false },
  { key: 'GARAGE_DISABLE', section: 'garage', url: false, secret: false },
  { key: 'OAUTH_DISABLE', section: 'signin', url: false, secret: false },
  { key: 'ACCESS_SIGNIN_DISABLE', section: 'signin', url: false, secret: false },
  { key: 'SMTP_DISABLE', section: 'email', url: false, secret: false },
  { key: 'UPDATE_EMAIL_DISABLE', section: 'email', url: false, secret: false },
  { key: 'TURNSTILE_DISABLE', section: 'security', url: false, secret: false },
  { key: 'CROWDSEC_DISABLE', section: 'security', url: false, secret: false },
  { key: 'FAIL2BAN_DISABLE', section: 'security', url: false, secret: false },
  { key: 'RATE_LIMIT_DISABLE', section: 'security', url: false, secret: false },
] as const;
/** The variables of the AI services after the first. */
const OTHER_AI_KEYS = OTHER_AIS.flatMap(name => [name + '_BASE_URL', name + '_MODEL', name + '_API_KEY', name + '_MODE']);
/** Each feature's off switch, and the settings the running app doesn't see while it is off. They stay saved. AI_LOG is an on switch, and like the others false in the environment leaves it to the app. */
const SWITCHES: Record<string, string[]> = {
  NOMINATIM_DISABLE: ['NOMINATIM_BASE_URL'], OVERPASS_DISABLE: ['OVERPASS_ENDPOINT'], VALHALLA_DISABLE: ['VALHALLA_BASE_URL'], OSRM_DISABLE: ['OSRM_BASE_URL'],
  WEATHER_DISABLE: ['WEATHER_BASE_URL'], AI_DISABLE: ['AI_BASE_URL', 'AI_MODEL', 'AI_API_KEY', 'AI_PROVIDER_NAME', ...OTHER_AI_KEYS], GARAGE_DISABLE: ['GARAGE_BASE_URL', 'GARAGE_API_KEY'],
  OAUTH_DISABLE: ['OAUTH_ISSUER', 'OAUTH_CLIENT_ID', 'OAUTH_CLIENT_SECRET'], TURNSTILE_DISABLE: ['TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY'],
  SMTP_DISABLE: ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_FROM'], UPDATE_EMAIL_DISABLE: [],
  GOOGLE_MAPS_DISABLE: ['GOOGLE_MAPS_API_KEY'], COMMONS_DISABLE: [], ROAD_ALERTS_DISABLE: ['VICTORIA_ROADS_API_KEY'], ACCESS_SIGNIN_DISABLE: [], CROWDSEC_DISABLE: [], FAIL2BAN_DISABLE: [], RATE_LIMIT_DISABLE: [], BACKUP_DISABLE: [], AI_LOG: [],
};
/** Settings that take one of a few words, and whole numbers with their limits. */
const CHOICES: Record<string, string[]> = { TURNSTILE_FAILURE_ACTION: ['pass', 'block'], CROWDSEC_FAILURE_ACTION: ['pass', 'ban'], ...Object.fromEntries(OTHER_AIS.map(name => [name + '_MODE', ['backup', 'always']])), BACKUP_RUN_ON_START: ['true', 'false'], ACCESS_ALLOW: ['users', 'public'], OAUTH_TRUST_EMAIL: ['true', 'false'], SMTP_SECURITY: ['starttls', 'ssl', 'none'], ...Object.fromEntries(Object.keys(SWITCHES).map(key => [key, ['true', 'false']])) };
const NUMBERS: Record<string, [number, number]> = { RATE_LIMIT_PER_MINUTE: [0, 100000], BACKUP_INTERVAL_HOURS: [1, 8760], BACKUP_RETENTION_DAYS: [1, 3650], SMTP_PORT: [1, 65535] };
/** Settings that take several servers, tried in order. */
const PROBES: Record<string, string> = {
  NOMINATIM_BASE_URL: 'status?format=json',
  OVERPASS_ENDPOINT: '?data=' + encodeURIComponent('[out:json];out;'),
  VALHALLA_BASE_URL: 'status',
  OSRM_BASE_URL: 'nearest/v1/driving/1,1', // router.project-osrm.org refuses 0,0
  WEATHER_BASE_URL: 'v1/forecast?latitude=0&longitude=0&current=temperature_2m',
};
export const MULTI_SERVER_KEYS: ReadonlySet<string> = new Set(['NOMINATIM_BASE_URL', 'OVERPASS_ENDPOINT', 'OSRM_BASE_URL', 'VALHALLA_BASE_URL', 'WEATHER_BASE_URL']);
const MAX_SERVERS = 5;
/** Stored next to the settings but never set from the environment or the settings form. */
const ENV_EXPORT_SWITCH = 'ENV_EXPORT_SWITCHED_ON';
export type SettingKey = typeof SETTINGS[number]['key'];
export const SECRET_SETTING_KEYS: string[] = SETTINGS.filter(s => s.secret).map(s => s.key);
const byKey = new Map<string, typeof SETTINGS[number]>(SETTINGS.map(s => [s.key, s]));

export interface SecretBox { seal(plain: string): string; open(sealed: string): string | undefined }

/** AES-256-GCM with APP_SECRET_KEY, or a generated key kept in the data folder when it is empty (TEMPLATE.md §4). */
export function createSecretBox(env: ProviderEnvironment = process.env, dataDir = process.env.DATA_DIR || resolve('data')): SecretBox {
  let raw = env.APP_SECRET_KEY?.trim();
  if (raw && raw.length < 32) throw new Error('APP_SECRET_KEY must be at least 32 characters. Generate one with: openssl rand -hex 32');
  if (!raw) {
    const file = join(dataDir, 'secret.key');
    if (existsSync(file)) raw = readFileSync(file, 'utf8').trim();
    else {
      raw = randomBytes(32).toString('hex');
      mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      writeFileSync(file, raw, { mode: 0o600 });
    }
    console.warn('APP_SECRET_KEY is not set, so stored secrets use a key kept in the data folder. To keep it outside, set APP_SECRET_KEY to the contents of secret.key in that folder: a different key can’t read what is already saved.');
  }
  const key = createHash('sha256').update(raw).digest();
  return {
    seal(plain) {
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      return 'v1.' + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
    },
    open(sealed) {
      try {
        if (!sealed.startsWith('v1.')) return undefined;
        const data = Buffer.from(sealed.slice(3), 'base64');
        const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
        decipher.setAuthTag(data.subarray(12, 28));
        return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
      } catch { return undefined; }
    },
  };
}

export interface SettingsStore {
  listAppSettings(): Record<string, string>;
  saveAppSettings(values: Readonly<Record<string, string | null>>): void;
}

export interface SettingView { key: SettingKey; section: string; secret: boolean; source: 'env' | 'saved' | 'unset'; locked: boolean; set: boolean; value?: string; unreadable?: boolean }

/** A setting's value from the environment. An off switch counts only when it is true, so *_DISABLE=false, as .env.example had it, leaves the switch to the app. */
export function envValue(env: ProviderEnvironment, key: string): string | undefined {
  const value = env[key]?.trim();
  return value && (!SWITCHES[key] || envBool(value)) ? value : undefined;
}

/** Environment, else saved, else unset. A value from the environment is locked: it wins on every start. */
export function resolveSettings(env: ProviderEnvironment, saved: Record<string, string>, box: SecretBox): { effective: Record<string, string>; views: SettingView[] } {
  const effective: Record<string, string> = {};
  const views = SETTINGS.map((s): SettingView => {
    const fromEnv = envValue(env, s.key);
    const stored = saved[s.key];
    const opened = stored !== undefined && s.secret ? box.open(stored) : stored;
    const value = fromEnv || opened || undefined;
    if (value) effective[s.key] = value;
    return {
      key: s.key, section: s.section, secret: s.secret,
      source: fromEnv ? 'env' : value ? 'saved' : 'unset', locked: !!fromEnv, set: !!value,
      // Secrets are write-only: only whether they are set ever leaves the server.
      ...(value && !s.secret ? { value } : {}),
      ...(!fromEnv && stored !== undefined && opened === undefined ? { unreadable: true } : {}),
    };
  });
  for (const [key, hidden] of Object.entries(SWITCHES)) if (envBool(effective[key])) for (const one of hidden) delete effective[one];
  if (envBool(effective.RATE_LIMIT_DISABLE)) effective.RATE_LIMIT_PER_MINUTE = '0';
  return { effective, views };
}

/** Holds the live providers and swaps them when settings change; the provider API reads the same object. */
export class SettingsService {
  readonly providers: ProviderApiOptions = {};
  /** Why a configured service is off, e.g. an address saved without its model. */
  problems: string[] = [];
  private store: SettingsStore; private env: ProviderEnvironment; private box: SecretBox; private savedChecks?: SavedChecks;
  constructor(store: SettingsStore, env: ProviderEnvironment, box: SecretBox, savedChecks?: SavedChecks) { this.savedChecks = savedChecks; this.store = store; this.env = env; this.box = box; this.reload(); }

  views() { return resolveSettings(this.env, this.store.listAppSettings(), this.box).views; }

  /** The environment this service reads, for the env file export. */
  environment(): ProviderEnvironment { return this.env; }

  /** Saved values only (secrets decrypted), for comparing with the environment. Stays server-side. */
  saved(): Record<string, string> {
    const saved = this.store.listAppSettings(), out: Record<string, string> = {};
    for (const s of SETTINGS) {
      const stored = saved[s.key];
      const value = stored !== undefined && s.secret ? this.box.open(stored) : stored;
      if (value) out[s.key] = value;
    }
    return out;
  }

  /** The admin's switch for downloading the env file; off until turned on. */
  envExportOn(): boolean { return this.store.listAppSettings()[ENV_EXPORT_SWITCH] === 'true'; }
  setEnvExport(on: boolean): void { this.store.saveAppSettings({ [ENV_EXPORT_SWITCH]: on ? 'true' : null }); }

  /** Effective values, including decrypted secrets, stay server-side. */
  effective(): Record<string, string> { return resolveSettings(this.env, this.store.listAppSettings(), this.box).effective; }

  reload(): void {
    const { effective, views } = resolveSettings(this.env, this.store.listAppSettings(), this.box);
    for (const view of views.filter(v => v.unreadable)) console.warn(`${view.key} could not be read with the current APP_SECRET_KEY. Enter it again in Admin settings.`);
    // Each service is built on its own, so one half-filled service never turns the others off.
    const next: ProviderApiOptions = {}, problems: string[] = [];
    const pick = (...keys: string[]) => Object.fromEntries(keys.filter(k => effective[k]).map(k => [k, effective[k]]));
    for (const part of [pick('PROVIDER_USER_AGENT', 'NOMINATIM_BASE_URL'), pick('PROVIDER_USER_AGENT', 'OVERPASS_ENDPOINT'), pick('VALHALLA_BASE_URL', 'OSRM_BASE_URL'), pick('WEATHER_BASE_URL'), { ...pick('AI_BASE_URL', 'AI_MODEL', 'AI_PROVIDER_NAME', 'AI_API_KEY', ...OTHER_AI_KEYS, 'AI_LOG'), DATA_DIR: this.env.DATA_DIR }]) {
      try { Object.assign(next, createProvidersFromEnv(part, this.savedChecks)); }
      catch (error) { problems.push(error instanceof Error ? error.message : String(error)); }
    }
    // Wikimedia Commons is one public service with no address to fill in, but it asks every app to say who it is.
    if (effective.PROVIDER_USER_AGENT && !envBool(effective.COMMONS_DISABLE)) next.photos = new CommonsPhotosProvider({ userAgent: effective.PROVIDER_USER_AGENT, saved: this.savedChecks });
    // The State of Victoria's public feeds. They are only read for a trip that is about to be driven there, and are told nothing about it.
    if (!envBool(effective.ROAD_ALERTS_DISABLE)) next.alerts = new VictoriaAlerts({ roadsKey: effective.VICTORIA_ROADS_API_KEY });
    if (problems.join() !== this.problems.join()) for (const problem of problems) console.warn(`A provider is off: ${problem}`);
    this.problems = problems;
    for (const key of Object.keys(this.providers) as Array<keyof ProviderApiOptions>) delete this.providers[key];
    Object.assign(this.providers, next);
  }

  /** Validates and saves a change; throws RangeError with a reader-facing message. */
  save(input: Record<string, unknown>): string[] {
    const views = new Map(this.views().map(v => [v.key, v]));
    const changes: Record<string, string | null> = {};
    for (const [key, raw] of Object.entries(input)) {
      const def = byKey.get(key), view = views.get(key as SettingKey);
      if (!def || !view) throw new RangeError(tx('Unknown setting {key}.', { key }));
      if (view.locked) throw new RangeError(tx('{key} is set by the environment, which wins on restart.', { key }));
      if (raw !== null && typeof raw !== 'string') throw new RangeError(tx('{key} must be text.', { key }));
      let value = typeof raw === 'string' ? raw.trim() : '';
      if (MULTI_SERVER_KEYS.has(key)) {
        const servers = splitServers(value);
        if (servers.length > MAX_SERVERS) throw new RangeError(tx('{key} takes up to {max} servers.', { key, max: MAX_SERVERS }));
        value = servers.join(',');
      }
      const max = key === 'TUNNEL_TOKEN' || key === 'CLOUDFLARE_API_TOKEN' ? 4096 : 500;
      if (value.length > max) throw new RangeError(tx('{key} is too long.', { key }));
      if (value && CHOICES[key] && !CHOICES[key].includes(value)) throw new RangeError(tx('{key} must be one of: {choices}.', { key, choices: CHOICES[key].join(', ') }));
      if (value && NUMBERS[key] && !(/^\d+$/.test(value) && +value >= NUMBERS[key][0] && +value <= NUMBERS[key][1])) {
        throw new RangeError(tx('{key} must be a whole number from {min} to {max}.', { key, min: NUMBERS[key][0], max: NUMBERS[key][1] }));
      }
      if (value && key === 'CROWDSEC_TRUSTED_PROXIES' && value.split(/[\s,]+/).some(p => p && !isIP(p))) {
        throw new RangeError(tx('CROWDSEC_TRUSTED_PROXIES must be exact IP addresses, separated by commas.'));
      }
      if (value && key === 'ACCESS_TEAM_DOMAIN') {
        const team = teamDomain(value);
        if (!team) throw new RangeError(tx('{key} must be your team’s address, such as team.cloudflareaccess.com.', { key }));
        value = team;
      }
      if (value && key === 'ACCESS_AUD' && !audienceTag(value)) throw new RangeError(tx('{key} must be the 64 letters and numbers Cloudflare shows for the application.', { key }));
      if (value && key === 'APP_URL') {
        const url = URL.canParse(value) ? new URL(value) : undefined;
        if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new RangeError(tx('{key} must be the address you open Trip at, such as https://trip.example.com.', { key }));
        value = url.origin;
      }
      if (value && key === 'SMTP_HOST' && !/^[a-z0-9_.:-]+$/i.test(value)) throw new RangeError(tx('{key} must be a server name such as smtp.example.com, without https:// or a path.', { key }));
      if (value && key === 'SMTP_FROM' && !/^[^\s@,<>"]+@[^\s@,<>"]+$/.test(value)) throw new RangeError(tx('{key} must be an email address.', { key }));
      if (value && key === 'APP_HOSTNAME') {
        const labels = value.toLowerCase().split('.');
        const validLabel = (label: string) => label.length > 0 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label);
        if (value.length > 253 || labels.length < 2 || labels.some((label, i) => i === labels.length - 1 ? !/^[a-z]{2,63}$/.test(label) : !validLabel(label))) {
          throw new RangeError(tx('APP_HOSTNAME must be a public hostname such as trip.example.com.'));
        }
      }
      for (const one of value && def.url ? (MULTI_SERVER_KEYS.has(key) ? value.split(',') : [value]) : []) {
        let url: URL | undefined;
        try { url = new URL(one); } catch { /* reported below */ }
        if (!url || !['http:', 'https:'].includes(url.protocol)) throw new RangeError(tx('{key} must be an http or https address.', { key }));
        if (key === 'OAUTH_ISSUER' && (!safeIssuer(url.href) || url.username || url.password || url.search || url.hash)) throw new RangeError(tx('{key} must be an https address without credentials, a query or a fragment.', { key }));
        if (key === 'GARAGE_BASE_URL' && (url.username || url.password || url.search || url.hash)) {
          throw new RangeError('GARAGE_BASE_URL must not contain credentials, a query or a fragment.');
        }
        // A saved address is fetched by the server, so it must not reach the cloud metadata service or Trip itself.
        // shortcut: checks the address as written, not what its name resolves to; DNS rebinding needs an egress firewall.
        // An IPv4 address written as IPv6 (::ffff:a9fe:a9fe) and a trailing dot reach the same place, so they are undone first.
        const host = url.hostname.replace(/^\[|\]$|\.$/g, '').toLowerCase()
          .replace(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/, (_, a, b) => [a, b].flatMap(x => [parseInt(x, 16) >> 8, parseInt(x, 16) & 255]).join('.'));
        if (/^169\.254\./.test(host) || ['fd00:ec2::254', '100.100.100.200', 'metadata', 'metadata.google.internal'].includes(host)) {
          throw new RangeError(tx('{key} cannot point at a cloud metadata address.', { key }));
        }
        const port = url.port || (url.protocol === 'https:' ? '443' : '80');
        if ((host === 'localhost' || host.startsWith('127.') || host === '::1' || host === '0.0.0.0') && port === String(process.env.PORT || 3000)) {
          throw new RangeError(tx('{key} cannot point at Trip itself.', { key }));
        }
      }
      changes[key] = value ? (def.secret ? this.box.seal(value) : value) : null;
    }
    // The key is only ever sent to the address it was saved with, so a new address needs the key again.
    // A key saved before any address goes to the first one, which the admin sees filled in beside it.
    for (const name of ['AI', ...OTHER_AIS] as const) {
      const address = `${name}_BASE_URL` as const, secret = `${name}_API_KEY` as const, ai = views.get(address);
      if (address in changes && !(secret in changes) && !views.get(secret)!.locked && ai?.value && (changes[address] ?? '') !== ai.value) changes[secret] = null;
    }
    const garageUrl = views.get('GARAGE_BASE_URL');
    if ('GARAGE_BASE_URL' in changes && !('GARAGE_API_KEY' in changes) && !views.get('GARAGE_API_KEY')!.locked
      && (changes.GARAGE_BASE_URL ?? '') !== (garageUrl?.value ?? '')) changes.GARAGE_API_KEY = null;
    const issuer = views.get('OAUTH_ISSUER');
    if ('OAUTH_ISSUER' in changes && !('OAUTH_CLIENT_SECRET' in changes) && !views.get('OAUTH_CLIENT_SECRET')!.locked && issuer?.value && (changes.OAUTH_ISSUER ?? '') !== issuer.value) changes.OAUTH_CLIENT_SECRET = null;
    const smtp = views.get('SMTP_HOST');
    if ('SMTP_HOST' in changes && !('SMTP_PASSWORD' in changes) && !views.get('SMTP_PASSWORD')!.locked && smtp?.value && (changes.SMTP_HOST ?? '') !== smtp.value) changes.SMTP_PASSWORD = null;
    this.store.saveAppSettings(changes);
    this.reload();
    return Object.keys(changes);
  }

  /** Asks each configured address for any HTTP answer, to show whether it is reachable. Answers for the first, with every server listed. */
  async test(key: string): Promise<{ ok: boolean; status?: number; ms: number; error?: string; servers?: Array<{ url: string; ok: boolean; status?: number; ms: number; error?: string; tolls?: boolean | 'soft'; unpaved?: boolean }> }> {
    if (key === 'VICTORIA_ROADS_API_KEY') {
      const roadsKey = envValue(this.env, key) ?? this.saved()[key], started = Date.now();
      if (!roadsKey) throw new RangeError(tx('{key} is not set.', { key }));
      try { await new VictoriaAlerts({ roadsKey }).testKey(); return { ok: true, status: 200, ms: Date.now() - started }; }
      catch (error) {
        const refused = error instanceof Error && /^HTTP 40[13]$/.test(error.message);
        return { ok: false, ms: Date.now() - started, error: refused ? tl('Transport Victoria didn’t accept this key.') : connectionProblem(error) };
      }
    }
    const def = byKey.get(key);
    const value = def?.url ? this.views().find(v => v.key === key)?.value : undefined; // also while it is switched off
    if (!value) throw new RangeError(tx('{key} is not set.', { key }));
    if (key === 'OAUTH_ISSUER') {
      const result = await this.testOne(value.replace(/\/+$/, '') + '/.well-known/openid-configuration');
      return result.ok && result.status !== 200 ? { ...result, ok: false, error: tl('No sign-in provider answered at this address (HTTP {status}).', { status: result.status! }) } : result;
    }
    if (!MULTI_SERVER_KEYS.has(key)) return this.testOne(value);
    // Ask each service a real question, resolved the way its provider builds URLs, so a working server answers 200.
    const probe = PROBES[key] ?? '';
    const servers = await Promise.all(splitServers(value).map(async url => {
      // Under the address's own path (…/routed-car), as the providers do; Overpass's address is the endpoint itself.
      const base = probe.startsWith('?') ? url : url.replace(/\/*$/, '/');
      const result = { url, ...await this.testOne(new URL(probe, base).href, key === 'OVERPASS_ENDPOINT') };
      // Public OSRM servers answer but can't leave out toll roads, so say which can.
      if (result.status !== 200) return result;
      if (key === 'OSRM_BASE_URL') return { ...result, tolls: await this.avoidsTolls(base), unpaved: false };
      return key === 'VALHALLA_BASE_URL' ? { ...result, ...await this.valhallaCan(base) } : result;
    }));
    const { url: _url, ...first } = servers[0];
    return { ...first, servers };
  }

  /** true or false once the server has said whether it can route around toll roads; undefined if it didn't say. */
  private async avoidsTolls(url: string): Promise<boolean | undefined> {
    try {
      const response = await fetch(new URL('route/v1/driving/1,1;1.01,1.01?overview=false&exclude=toll', url), { redirect: 'manual', signal: AbortSignal.timeout(8000), headers: { 'user-agent': this.views().find(v => v.key === 'PROVIDER_USER_AGENT')?.value || 'trip' } });
      if (response.status === 200) { await response.body?.cancel(); return true; }
      const body = await response.json().catch(() => null) as { code?: unknown } | null;
      return response.status === 400 && body?.code === 'InvalidValue' ? false : undefined;
    } catch { return undefined; }
  }

  /**
   * Unpaved roads: exclude_unpaved arrived in Valhalla 3.1.4. Tolls: a strict exclusion needs 3.6 and the server's
   * allow_hard_exclusions (warning 208 says it's off); otherwise Trip falls back to avoiding them where it can ('soft').
   * The toll question uses a point only a whole-planet server knows, so a regional server is reported as 'soft'.
   */
  private async valhallaCan(base: string): Promise<{ unpaved?: boolean; tolls?: boolean | 'soft' }> {
    const get = async (path: string) => {
      try {
        const response = await fetch(new URL(path, base), { redirect: 'manual', signal: AbortSignal.timeout(8000), headers: { 'user-agent': this.views().find(v => v.key === 'PROVIDER_USER_AGENT')?.value || 'trip' } });
        return await response.json().catch(() => null) as Record<string, unknown> | null;
      } catch { return null; }
    };
    const version = String((await get('status'))?.version ?? '').match(/^(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number);
    const atLeast = (...want: number[]) => !!version && (version[0] - want[0] || version[1] - want[1] || version[2] - want[2]) >= 0;
    const probe = await get('route?json=' + encodeURIComponent(JSON.stringify({ locations: [{ lat: 1, lon: 1 }, { lat: 1.01, lon: 1.01 }], costing: 'auto', costing_options: { auto: { exclude_tolls: true } }, format: 'osrm' })));
    const refused = Array.isArray(probe?.warnings) && probe.warnings.some((w: { code?: unknown }) => w?.code === 208);
    return {
      ...(version ? { unpaved: atLeast(3, 1, 4) } : {}),
      // Every Valhalla can at least prefer roads without tolls, and Trip checks each route it gets back.
      tolls: probe?.code === 'Ok' && !refused && atLeast(3, 6, 0) ? true : 'soft' as const,
    };
  }

  private async testOne(url: string, wantsJson = false): Promise<{ ok: boolean; status?: number; ms: number; error?: string }> {
    const started = Date.now();
    try {
      const response = await fetch(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(8000), headers: { 'user-agent': this.views().find(v => v.key === 'PROVIDER_USER_AGENT')?.value || 'trip' } });
      if (wantsJson && response.status === 200) {
        const reply = await response.text();
        try { JSON.parse(reply); }
        catch { return { ok: false, status: 200, ms: Date.now() - started, error: tl('This server answers, but with an error page instead of data: {reply}', { reply: replyExcerpt(reply) }) }; }
      } else await response.body?.cancel();
      return { ok: true, status: response.status, ms: Date.now() - started };
    } catch (error) {
      return { ok: false, ms: Date.now() - started, error: connectionProblem(error) };
    }
  }
}

/** Why a test got no answer, in words that say what to do about it. */
function connectionProblem(error: unknown): string {
  if (error instanceof Error && error.name === 'TimeoutError') return tl('No answer within 8 seconds.');
  const code = error instanceof Error ? (error.cause as NodeJS.ErrnoException | undefined)?.code : undefined;
  if (code === 'ECONNREFUSED') return tl('The server refused the connection. It may be down, or, if it is a public server, blocking this address for a while after too many requests.');
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return tl('The server took too long to accept a connection.');
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return tl('No server was found at that name. Check the address, and that this server can look up names (DNS).');
  return code ? tl('Could not connect ({code}).', { code }) : tl('Could not connect.');
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') throw new RangeError(tl('Content-Type must be application/json'));
  let size = 0; const chunks: Buffer[] = [];
  for await (const chunk of req) { size += chunk.length; if (size > 64 * 1024) throw new RangeError(tl('Request body is too large')); chunks.push(Buffer.from(chunk)); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new RangeError(tl('Invalid JSON request body')); }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));

/** GET/PATCH /api/admin/settings and POST /api/admin/settings/{KEY}/test. */
export async function handleAdminApi(req: IncomingMessage, res: ServerResponse, service?: SettingsService, onChange?: (req: IncomingMessage, keys: string[]) => void): Promise<boolean> {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '');
  if (!path.startsWith('/api/admin/')) return false;
  if (!service) { send(res, 503, { error: tl('Settings storage is unavailable') }); return true; }
  try {
    if (path === '/api/admin/settings') {
      if (req.method === 'PATCH') {
        const body = await readBody(req);
        if (!isPlainObject(body) || !isPlainObject(body.values) || Object.keys(body).length !== 1) throw new RangeError(tl('Validation failed'));
        const changedKeys = service.save(body.values);
        onChange?.(req, changedKeys);
      } else if (req.method !== 'GET') { res.writeHead(405, { allow: 'GET, PATCH' }).end(); return true; }
      send(res, 200, { settings: service.views(), providers: Object.fromEntries(['geocoding', 'places', 'routing', 'weather', 'photos', 'itinerary'].map(k => [k, k in service.providers])), problems: service.problems });
      return true;
    }
    const test = /^\/api\/admin\/settings\/([A-Z_]+)\/test$/.exec(path);
    if (test) {
      if (req.method !== 'POST') { res.writeHead(405, { allow: 'POST' }).end(); return true; }
      send(res, 200, await service.test(test[1]));
      return true;
    }
    send(res, 404, { error: tl('Not found') });
  } catch (error) {
    if (error instanceof RangeError) send(res, 400, { error: tlog(error.message) });
    else throw error;
  }
  return true;
}

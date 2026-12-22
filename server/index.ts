import { createServer } from 'node:http';
import { createHandler, version } from './app.ts';
import { createReleases } from './releases.ts';
import { openTripStore } from './trips/store.ts';
import { openJournalStore } from './trips/journal-store.ts';
import { openTripCostStore } from './trips/costs.ts';
import { openTripCompletionStore } from './trips/completion-store.ts';
import { openTripPhotoStore } from './trips/photo-store.ts';
import { openTripTrackStore } from './trips/track-store.ts';
import { openTripGarageVehicleStore } from './trips/garage-vehicle-store.ts';
import { createSecretBox, SettingsService } from './settings.ts';
import { Auth } from './auth.ts';
import { envBool, securityIntegrations } from './env.ts';
import { existsSync, readFileSync } from 'node:fs';
import { crowdsec, shareConfig } from './crowdsec.ts';
import { basename, dirname, join, resolve } from 'node:path';
import { fail2ban } from './fail2ban.ts';
import { TunnelManager, allowListWith } from './tunnel.ts';
import { GarageClient } from './garage.ts';
import { summariseGarageFuel, type GarageFuelRecord } from './garage-fuel.ts';
import { securityHealth } from './security-health.ts';
import { SecuritySignals } from './security-signals.ts';
import { rateLimiter } from './rate-limit.ts';
import { parseBackupSchedulerConfig, runBackupScheduler } from './trips/backup-scheduler.ts';
import { createBackupAdminService } from './backup-admin.ts';
import { openActivityLogStore } from './activity-log.ts';

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';
const databasePath = join(process.env.DATA_DIR || resolve('data'), 'trips.sqlite');
const tripStore = openTripStore(databasePath);
const activityLog = openActivityLogStore(databasePath);
const journalStore = openJournalStore(databasePath);
const costStore = openTripCostStore(databasePath);
const completionStore = openTripCompletionStore(databasePath);
const photoStore = openTripPhotoStore(databasePath);
const trackStore = openTripTrackStore(databasePath);
const garageVehicleStore = openTripGarageVehicleStore(databasePath);
const backupConfig = parseBackupSchedulerConfig([
  '--interval-hours=' + (process.env.BACKUP_INTERVAL_HOURS || '24'),
  '--retention-days=' + (process.env.BACKUP_RETENTION_DAYS || '30'),
  '--run-on-start=' + (process.env.BACKUP_RUN_ON_START || 'true'),
], process.env);
const backupAdmin = createBackupAdminService({ databasePath, backupDirectory: backupConfig.backupDirectory,
  intervalHours: backupConfig.intervalHours, retentionDays: backupConfig.retentionDays });
// Scheduled backups run in the app itself; each cycle catches its own errors.
void runBackupScheduler(backupConfig, backupPath => activityLog.record({ type: 'scheduled_backup_created', actorName: 'System',
  summary: 'Scheduled backup created', metadata: { name: basename(backupPath), source: 'scheduled' } }));
const settings = new SettingsService(tripStore, process.env, createSecretBox());
const tunnel = new TunnelManager(() => settings.effective(), host => settings.save({ APP_HOSTNAME_PREVIOUS: host }));
const garage = new GarageClient(() => ({ baseUrl: settings.effective().GARAGE_BASE_URL, apiKey: settings.effective().GARAGE_API_KEY }));
const garageAdmin = {
  status: () => {
    const views = settings.views();
    const address = views.find(view => view.key === 'GARAGE_BASE_URL');
    const key = views.find(view => view.key === 'GARAGE_API_KEY');
    return { configured: !!address?.set && !!key?.set, address: address?.value ?? null, keySet: !!key?.set, enabled: !!address?.set && !!key?.set, lastOkAt: garage.lastOkAt, lastError: garage.lastError };
  },
  cars: () => garage.cars(),
  car: (id: string) => garage.car(id),
  fuelSummary: async (id: string, units: 'km' | 'mi') => {
    const result = await garage.car(id);
    const history = Array.isArray(result.history) ? result.history as GarageFuelRecord[] : [];
    return summariseGarageFuel(history, units);
  },
  test: () => garage.test(),
};
const integrations = securityIntegrations(process.env);
const crowdsecEnabled = integrations.crowdsec;
const fail2banEnabled = integrations.fail2ban;
if (crowdsecEnabled && fail2banEnabled) console.warn('Trip: CrowdSec and Fail2Ban are both configured; CrowdSec takes precedence.');
const crowdsecLogFile = process.env.CROWDSEC_LOG_FILE || '';
if (crowdsecLogFile) shareConfig(resolve('docker/crowdsec'), join(dirname(crowdsecLogFile), 'config'));
const cs = crowdsec(() => {
  let machineId = process.env.CROWDSEC_MACHINE_ID || '', machinePass = process.env.CROWDSEC_MACHINE_PASSWORD || '';
  const file = process.env.CROWDSEC_MACHINE_FILE;
  if (file && existsSync(file)) try { const saved = JSON.parse(readFileSync(file, 'utf8')); machineId ||= saved.id || ''; machinePass ||= saved.password || ''; } catch { /* sidecar may be writing its first-run file */ }
  return { enabled: crowdsecEnabled, lapiUrl: process.env.CROWDSEC_LAPI_URL || '', key: process.env.BOUNCER_KEY_trip || '', machineId, machinePass,
    trustedProxies: process.env.CROWDSEC_TRUSTED_PROXIES || '', logFile: process.env.CROWDSEC_LOG_FILE || '', failureAction: process.env.CROWDSEC_FAILURE_ACTION === 'ban' ? 'ban' : 'pass', tunnel: tunnel.running() };
});
const f2b = fail2ban(process.env.FAIL2BAN_DIR || '');
const securitySignals = crowdsecEnabled ? new SecuritySignals() : undefined;
const security = {
  ipOf: (req: import('node:http').IncomingMessage) => cs.ipOf(req),
  blocked: async (ip: string) => crowdsecEnabled ? cs.decision(ip) : fail2banEnabled ? f2b.blocked(ip) : false,
  failure: (ip: string) => { if (crowdsecEnabled) cs.event(ip, 'trip_auth_failed'); else if (fail2banEnabled) f2b.failure(ip); },
  signal: (ip: string, type: 'trip_http_flood' | 'trip_http_probe') => { if (crowdsecEnabled) cs.event(ip, type); },
};
// TURNSTILE_DISABLE=true is the way back in: as if no keys were set.
const { turnstileSiteKey, turnstileSecret } = integrations;
const securityAdmin = {
  async status(): Promise<Record<string, unknown>> {
    if (crowdsecEnabled) {
      const [engineError, machineError] = await Promise.all([cs.check(), cs.machineCheck()]);
      let lastEvent: { type: string; source_ip: string; timestamp: string } | null = null;
      try {
        const line = readFileSync(crowdsecLogFile, 'utf8').trim().split(String.fromCharCode(10)).at(-1);
        if (line) lastEvent = JSON.parse(line);
      } catch { /* no auth event has been written yet */ }
      let lastBan: { at: string; ip: string } | null = null;
      if (!machineError) try { lastBan = await cs.lastAlert(); } catch { /* machine status is already reported separately */ }
      const decisions = !engineError ? await cs.list().catch(() => []) : [];
      return { provider: 'crowdsec', enabled: true, engineError, machineError, logExists: !!crowdsecLogFile && existsSync(crowdsecLogFile), lastEvent, lastBan, decisions, trustedProxies: process.env.CROWDSEC_TRUSTED_PROXIES || '', failureAction: process.env.CROWDSEC_FAILURE_ACTION || 'pass', turnstileConfigured: !!(turnstileSiteKey && turnstileSecret), turnstileFallbackActive: await turnstileRequired() };
    }
    if (fail2banEnabled) {
      const [bans, activity, lastEvent] = await Promise.all([f2b.list(), f2b.activity(), f2b.lastEvent()]);
      return { provider: 'fail2ban', enabled: true, logExists: existsSync(join(process.env.FAIL2BAN_DIR!, 'log', 'auth.log')), bans, activity, lastEvent, turnstileConfigured: !!(turnstileSiteKey && turnstileSecret), turnstileFallbackActive: await turnstileRequired() };
    }
    return { provider: 'off', enabled: false, turnstileConfigured: !!(turnstileSiteKey && turnstileSecret), turnstileFallbackActive: await turnstileRequired() };
  },
  async test(): Promise<Record<string, unknown>> {
    if (crowdsecEnabled) return { provider: 'crowdsec', engineError: await cs.check(), machineError: await cs.machineCheck(), turnstileConfigured: !!(turnstileSiteKey && turnstileSecret), turnstileFallbackActive: await turnstileRequired() };
    if (fail2banEnabled) return { provider: 'fail2ban', logExists: existsSync(join(process.env.FAIL2BAN_DIR!, 'log', 'auth.log')), bans: await f2b.list(), turnstileConfigured: !!(turnstileSiteKey && turnstileSecret), turnstileFallbackActive: await turnstileRequired() };
    return { provider: 'off', error: 'Neither CrowdSec nor Fail2Ban is enabled.', turnstileConfigured: !!(turnstileSiteKey && turnstileSecret), turnstileFallbackActive: await turnstileRequired() };
  },
  decisions: async () => { if (!crowdsecEnabled) throw new Error('The CrowdSec bouncer is not enabled.'); return cs.list(); },
  add: async (ip: string, duration: string, reason: string) => { if (!crowdsecEnabled) throw new Error('The CrowdSec bouncer is not enabled.'); await cs.add(ip, duration, reason); },
  remove: async (id: string) => { if (!crowdsecEnabled) throw new Error('The CrowdSec bouncer is not enabled.'); await cs.remove(id); },
  fail2banBans: async () => fail2banEnabled ? f2b.list() : [],
  fail2banActivity: async () => fail2banEnabled ? f2b.activity() : [],
  activity: async () => crowdsecEnabled ? cs.activity() : fail2banEnabled ? f2b.activity() : [],
  health: async () => securityHealth({ ...(await securityAdmin.status()), engineHealthy: fail2banEnabled && f2b.healthy() }),
};
let failoverCheckedAt = 0, failoverRequired = false;
async function turnstileRequired(): Promise<boolean> {
  if (!turnstileSiteKey || !turnstileSecret) return false;
  if (Date.now() - failoverCheckedAt < 5000) return failoverRequired;
  let required: boolean;
  if (crowdsecEnabled) required = !!(await cs.check());
  else if (fail2banEnabled) required = !f2b.healthy();
  else required = true;
  failoverRequired = required;
  failoverCheckedAt = Date.now();
  return failoverRequired;
}
// People follow the Cloudflare Access allow list: added when an admin gives them an email, taken off when removed.
// Only while the tunnel runs with a list (a blank list keeps the hostname open, and one address would lock everyone else out),
// and not when ACCESS_EMAILS comes from the environment, which wins on restart.
const accessFollowsPeople = (add: string, drop: string) => {
  const allow = settings.effective().ACCESS_EMAILS || '';
  if (!tunnel.enabled() || !allow.trim() || process.env.ACCESS_EMAILS?.trim()) return;
  const next = allowListWith(allow, add, drop);
  if (next === allow.split(/[\s,]+/).filter(Boolean).join('\n')) return;
  try { settings.save({ ACCESS_EMAILS: next }); } catch (error) { console.error('Trip Cloudflare Access list:', (error as Error).message); return; }
  void tunnel.sync(); // a Cloudflare failure shows on the tunnel page, as for any change there
};
const auth = new Auth({ onEmailChange: accessFollowsPeople, store: tripStore, disabled: envBool(process.env.AUTH_DISABLE), trustProxy: envBool(process.env.TRUST_PROXY),
  clientAddress: security.ipOf, onFailure: security.failure,
  onAuthenticated: (user, ip, event) => {
    try { activityLog.record({ type: event, actorId: user.id, actorName: user.name, ip,
      summary: event === 'sign_in' ? user.name + ' signed in' : event === 'account_created' ? user.name + ' created the admin account' : user.name + ' claimed their account' }); }
    catch (error) { console.warn('Could not write sign-in activity event:', error); }
  },
  turnstile: turnstileSiteKey && turnstileSecret ? { siteKey: turnstileSiteKey, secret: turnstileSecret, required: turnstileRequired, blockWhenUnavailable: process.env.TURNSTILE_FAILURE_ACTION === 'block' } : undefined });
const logKey = (req: import('node:http').IncomingMessage, type: 'api_key_created' | 'api_key_removed' | 'api_key_used', key: { id: string; name: string }) => {
  const user = auth.userFor(req);
  try { activityLog.record({ type, actorId: user?.id, actorName: user?.name, ip: auth.clientAddress(req), metadata: { keyId: key.id },
    summary: type === 'api_key_created' ? 'Made API key ' + key.name : type === 'api_key_removed' ? 'Removed API key ' + key.name : 'API key ' + key.name + ': ' + req.method + ' ' + (req.url ?? '').split('?')[0] }); }
  catch (error) { console.warn('Could not write API key activity event:', error); }
};
auth.onApiKeyChange = logKey;
auth.onApiKeyWrite = (req, key) => logKey(req, 'api_key_used', key);
void tunnel.sync().then(() => { const s = tunnel.status(); if (s.setupError) console.error('Trip Cloudflare tunnel:', s.setupError); });
const server = createServer(createHandler({ tripStore, journalStore, costStore, completionStore, photoStore, trackStore, garageVehicleStore, providers: settings.providers, settings, auth, security, securitySignals, securityAdmin, rateLimit: rateLimiter(Number.parseInt(process.env.RATE_LIMIT_PER_MINUTE || '600', 10) || 0), garageAdmin, backupAdmin, releases: createReleases(version), activityLog, tunnelAdmin: {
  status: () => tunnel.status(),
  update: async values => { settings.save(values); await tunnel.sync(); return tunnel.status(); },
  test: () => tunnel.test(),
} })).listen(port, host, () => console.log(`Listening on ${host}:${port} (version ${version})`));
// docker stop sends SIGTERM: finish open requests, then close the database.
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => server.close(() => {
  tunnel.stop();
  activityLog.close();
  garageVehicleStore.close();
  trackStore.close();
  photoStore.close();
  completionStore.close();
  journalStore.close();
  costStore.close();
  tripStore.close();
  process.exit(0);
}));

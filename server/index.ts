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
import { GooglePlaces } from './google-maps.ts';
import { openSavedChecks } from './providers/saved-checks.ts';
import { Auth } from './auth.ts';
import { envBool, securityIntegrations } from './env.ts';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { crowdsec, shareConfig } from './crowdsec.ts';
import { basename, dirname, join, resolve } from 'node:path';
import { fail2ban } from './fail2ban.ts';
import { TunnelManager, accessList } from './tunnel.ts';
import { GarageClient, type GarageFuelInput } from './garage.ts';
import { Access, accessSetup } from './access.ts';
import { Oidc, oidcConfig } from './oidc.ts';
import { Mailer } from './mailer.ts';
import { emailUpdate } from './update-email.ts';
import { garageCarFuel } from './garage-fuel.ts';
import { securityHealth } from './security-health.ts';
import { SecuritySignals } from './security-signals.ts';
import { rateLimiter } from './rate-limit.ts';
import { parseBackupSchedulerConfig, runBackupScheduler, type BackupSchedulerConfig } from './trips/backup-scheduler.ts';
import { createBackupAdminService } from './backup-admin.ts';
import { openActivityLogStore } from './activity-log.ts';

// A plain copy: settings are read several times for each request, and every look at process.env itself asks the system.
const env = { ...process.env };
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
const secretBox = createSecretBox();
const settings = new SettingsService(tripStore, env, secretBox, openSavedChecks(join(dirname(databasePath), 'route-checks.sqlite')));
// Not in backups: losing it costs a search per place, and Google's own daily limit still holds.
const googlePlaces = new GooglePlaces(openSavedChecks(join(dirname(databasePath), 'google-places.sqlite'), Date.now, 5000));
const backupConfig: BackupSchedulerConfig = { ...parseBackupSchedulerConfig([
  '--interval-hours=' + (settings.effective().BACKUP_INTERVAL_HOURS || '24'),
  '--retention-days=' + (settings.effective().BACKUP_RETENTION_DAYS || '30'),
  '--run-on-start=' + (settings.effective().BACKUP_RUN_ON_START || 'true'),
], process.env), databasePath, enabled: () => !envBool(settings.effective().BACKUP_DISABLE) };
const backupAdmin = createBackupAdminService(backupConfig);
// Scheduled backups run in the app itself; each cycle catches its own errors.
void runBackupScheduler(backupConfig, backupPath => activityLog.record({ type: 'scheduled_backup_created', actorName: 'System',
  summary: 'Scheduled backup created', metadata: { name: basename(backupPath), source: 'scheduled' } }));
const tunnel = new TunnelManager(() => { const e = settings.effective(); return { ...e, ACCESS_EMAILS: accessList(e.ACCESS_ALLOW, e.ACCESS_ALLOW === 'users' ? tripStore.listUsers().map(u => u.email) : []) }; }, host => settings.save({ APP_HOSTNAME_PREVIOUS: host }));
const garage = new GarageClient(() => ({ baseUrl: settings.effective().GARAGE_BASE_URL, apiKey: settings.effective().GARAGE_API_KEY }));
const garageAdmin = {
  status: () => {
    const views = settings.views();
    const address = views.find(view => view.key === 'GARAGE_BASE_URL');
    const key = views.find(view => view.key === 'GARAGE_API_KEY');
    return { configured: !!address?.set && !!key?.set, address: address?.value ?? null, keySet: !!key?.set, enabled: !!settings.effective().GARAGE_API_KEY && !!settings.effective().GARAGE_BASE_URL, lastOkAt: garage.lastOkAt, lastError: garage.lastError };
  },
  cars: () => garage.cars(),
  car: (id: string) => garage.car(id),
  addFuel: (id: string, fill: GarageFuelInput) => garage.addFuel(id, fill),
  addOdometer: (id: string, odometer: number) => garage.addOdometer(id, odometer),
  fuelSummary: async (id: string, units: 'km' | 'mi') => garageCarFuel(await garage.car(id), units),
  me: () => garage.me(),
  test: () => garage.test(),
};
// Read each time, so the switches in Admin apply at once.
const integrations = () => securityIntegrations({ ...env, ...settings.effective() });
const crowdsecEnabled = () => integrations().crowdsec;
const fail2banEnabled = () => integrations().fail2ban;
// What the compose file set up, whether or not it is switched off.
const setUp = securityIntegrations({ ...process.env, CROWDSEC_DISABLE: '', FAIL2BAN_DISABLE: '' });
if (crowdsecEnabled() && fail2banEnabled()) console.warn('Trip: CrowdSec and Fail2Ban are both configured; CrowdSec takes precedence.');
const crowdsecLogFile = process.env.CROWDSEC_LOG_FILE || '';
if (crowdsecLogFile) shareConfig(resolve('docker/crowdsec'), join(dirname(crowdsecLogFile), 'config'));
// The log is written on failed sign-ins; made empty now so CrowdSec has a file to read and Admin doesn't call it missing.
if (setUp.crowdsec && crowdsecLogFile) try { mkdirSync(dirname(crowdsecLogFile), { recursive: true }); appendFileSync(crowdsecLogFile, '', { mode: 0o644 }); }
catch (error) { console.warn('Trip CrowdSec event log:', (error as Error).message); }
const cs = crowdsec(() => {
  let machineId = process.env.CROWDSEC_MACHINE_ID || '', machinePass = process.env.CROWDSEC_MACHINE_PASSWORD || '';
  const file = process.env.CROWDSEC_MACHINE_FILE;
  if (file && existsSync(file)) try { const saved = JSON.parse(readFileSync(file, 'utf8')); machineId ||= saved.id || ''; machinePass ||= saved.password || ''; } catch { /* sidecar may be writing its first-run file */ }
  return { enabled: crowdsecEnabled(), lapiUrl: process.env.CROWDSEC_LAPI_URL || '', key: process.env.BOUNCER_KEY_trip || '', machineId, machinePass,
    trustedProxies: settings.effective().CROWDSEC_TRUSTED_PROXIES || '', logFile: process.env.CROWDSEC_LOG_FILE || '', failureAction: settings.effective().CROWDSEC_FAILURE_ACTION === 'ban' ? 'ban' : 'pass', tunnel: tunnel.running() };
});
const f2b = fail2ban(process.env.FAIL2BAN_DIR || '');
const securitySignals = new SecuritySignals();
const security = {
  ipOf: (req: import('node:http').IncomingMessage) => cs.ipOf(req),
  blocked: async (ip: string) => crowdsecEnabled() ? cs.decision(ip) : fail2banEnabled() ? f2b.blocked(ip) : false,
  failure: (ip: string) => { if (crowdsecEnabled()) cs.event(ip, 'trip_auth_failed'); else if (fail2banEnabled()) f2b.failure(ip); },
  signal: (ip: string, type: 'trip_http_flood' | 'trip_http_probe') => { if (crowdsecEnabled()) cs.event(ip, type); },
};
// TURNSTILE_DISABLE=true is the way back in: as if no keys were set.
const turnstileKeys = () => { const i = integrations(); return { site: i.turnstileSiteKey, secret: i.turnstileSecret }; };
const turnstileOn = () => { const k = turnstileKeys(); return !!(k.site && k.secret); };
const securityAdmin = {
  async status(): Promise<Record<string, unknown>> {
    if (crowdsecEnabled()) {
      const [engineError, machineError] = await Promise.all([cs.check(), cs.machineCheck()]);
      let lastEvent: { type: string; source_ip: string; timestamp: string } | null = null;
      try {
        const line = readFileSync(crowdsecLogFile, 'utf8').trim().split(String.fromCharCode(10)).at(-1);
        if (line) lastEvent = JSON.parse(line);
      } catch { /* no auth event has been written yet */ }
      let lastBan: { at: string; ip: string } | null = null;
      if (!machineError) try { lastBan = await cs.lastAlert(); } catch { /* machine status is already reported separately */ }
      const decisions = !engineError ? await cs.list().catch(() => []) : [];
      return { provider: 'crowdsec', enabled: true, engineError, machineError, logExists: !!crowdsecLogFile && existsSync(crowdsecLogFile), logSet: !!crowdsecLogFile, lastEvent, lastBan, decisions, trustedProxies: settings.effective().CROWDSEC_TRUSTED_PROXIES || '', failureAction: settings.effective().CROWDSEC_FAILURE_ACTION || 'pass', turnstileConfigured: turnstileOn(), turnstileFallbackActive: await turnstileRequired() };
    }
    if (fail2banEnabled()) {
      const [bans, activity, lastEvent] = await Promise.all([f2b.list(), f2b.activity(), f2b.lastEvent()]);
      return { provider: 'fail2ban', enabled: true, logExists: existsSync(join(process.env.FAIL2BAN_DIR!, 'log', 'auth.log')), bans, activity, lastEvent, turnstileConfigured: turnstileOn(), turnstileFallbackActive: await turnstileRequired() };
    }
    return { provider: 'off', enabled: false, available: setUp.crowdsec ? 'crowdsec' : setUp.fail2ban ? 'fail2ban' : null, turnstileConfigured: turnstileOn(), turnstileFallbackActive: await turnstileRequired() };
  },
  async test(): Promise<Record<string, unknown>> {
    if (crowdsecEnabled()) return { provider: 'crowdsec', engineError: await cs.check(), machineError: await cs.machineCheck(), turnstileConfigured: turnstileOn(), turnstileFallbackActive: await turnstileRequired() };
    if (fail2banEnabled()) return { provider: 'fail2ban', logExists: existsSync(join(process.env.FAIL2BAN_DIR!, 'log', 'auth.log')), bans: await f2b.list(), turnstileConfigured: turnstileOn(), turnstileFallbackActive: await turnstileRequired() };
    return { provider: 'off', error: 'Neither CrowdSec nor Fail2Ban is enabled.', turnstileConfigured: turnstileOn(), turnstileFallbackActive: await turnstileRequired() };
  },
  decisions: async () => { if (!crowdsecEnabled()) throw new Error('The CrowdSec bouncer is not enabled.'); return cs.list(); },
  add: async (ip: string, duration: string, reason: string) => { if (!crowdsecEnabled()) throw new Error('The CrowdSec bouncer is not enabled.'); await cs.add(ip, duration, reason); },
  remove: async (id: string) => { if (!crowdsecEnabled()) throw new Error('The CrowdSec bouncer is not enabled.'); await cs.remove(id); },
  fail2banBans: async () => fail2banEnabled() ? f2b.list() : [],
  fail2banActivity: async () => fail2banEnabled() ? f2b.activity() : [],
  activity: async () => crowdsecEnabled() ? cs.activity() : fail2banEnabled() ? f2b.activity() : [],
  health: async () => securityHealth({ ...(await securityAdmin.status()), engineHealthy: fail2banEnabled() && f2b.healthy() }),
};
let failoverCheckedAt = 0, failoverRequired = false;
async function turnstileRequired(): Promise<boolean> {
  if (!turnstileOn()) return false;
  if (!crowdsecEnabled() && !fail2banEnabled()) return true;
  if (Date.now() - failoverCheckedAt < 5000) return failoverRequired;
  failoverRequired = crowdsecEnabled() ? !!(await cs.check()) : !f2b.healthy();
  failoverCheckedAt = Date.now();
  return failoverRequired;
}
// With ACCESS_ALLOW=users, Cloudflare Access lets in everyone with a Trip account, so an email change re-applies it.
const accessFollowsPeople = () => {
  if (!tunnel.enabled() || settings.effective().ACCESS_ALLOW !== 'users') return;
  void tunnel.sync(); // a Cloudflare failure shows on the tunnel page, as for any change there
};
const mailer = new Mailer(() => settings.effective());
const auth = new Auth({ mailer, oidc: new Oidc(() => oidcConfig(settings.effective())), access: new Access(() => accessSetup(settings.effective(), tunnel.accessAud)), onEmailChange: accessFollowsPeople, store: tripStore, disabled: envBool(process.env.AUTH_DISABLE), trustProxy: envBool(process.env.TRUST_PROXY),
  clientAddress: security.ipOf, onFailure: security.failure,
  onAuthenticated: (user, ip, event) => {
    try { activityLog.record({ type: event, actorId: user.id, actorName: user.name, ip,
      summary: event === 'sign_in' ? user.name + ' signed in' : event === 'account_created' ? user.name + ' created the admin account' : event === 'password_reset' ? user.name + ' reset their password' : user.name + ' claimed their account' }); }
    catch (error) { console.warn('Could not write sign-in activity event:', error); }
  },
  // Read on every sign-in, so keys saved in Admin apply at once.
  turnstile: { get siteKey() { return turnstileKeys().site; }, get secret() { return turnstileKeys().secret; }, required: turnstileRequired,
    get blockWhenUnavailable() { return settings.effective().TURNSTILE_FAILURE_ACTION === 'block'; } } });
const logKey = (req: import('node:http').IncomingMessage, type: 'api_key_created' | 'api_key_removed' | 'api_key_used', key: { id: string; name: string }) => {
  const user = auth.userFor(req);
  try { activityLog.record({ type, actorId: user?.id, actorName: user?.name, ip: auth.clientAddress(req), metadata: { keyId: key.id },
    summary: type === 'api_key_created' ? 'Made API key ' + key.name : type === 'api_key_removed' ? 'Removed API key ' + key.name : 'API key ' + key.name + ': ' + req.method + ' ' + (req.url ?? '').split('?')[0] }); }
  catch (error) { console.warn('Could not write API key activity event:', error); }
};
auth.onApiKeyChange = logKey;
auth.onApiKeyWrite = (req, key) => logKey(req, 'api_key_used', key);
void tunnel.sync().then(() => { const s = tunnel.status(); if (s.setupError) console.error('Trip Cloudflare tunnel:', s.setupError); });
const releases = createReleases(version);
const checkForUpdate = () => void emailUpdate({ version, releases, mailer, store: tripStore, on: () => !envBool(settings.effective().UPDATE_EMAIL_DISABLE) });
setTimeout(checkForUpdate, 60_000).unref();
setInterval(checkForUpdate, 3_600_000).unref();
const server = createServer(createHandler({ tripStore, journalStore, costStore, completionStore, photoStore, trackStore, garageVehicleStore, providers: settings.providers, settings, googlePlaces, secretBox, auth, security, get securitySignals() { return crowdsecEnabled() ? securitySignals : undefined; }, securityAdmin, rateLimit: rateLimiter(() => Number.parseInt(settings.effective().RATE_LIMIT_PER_MINUTE || '600', 10) || 0), garageAdmin, backupAdmin, releases, activityLog, tunnelAdmin: {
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

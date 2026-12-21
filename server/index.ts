import { createServer } from 'node:http';
import { createHandler, version } from './app.ts';
import { openTripStore } from './trips/store.ts';
import { createSecretBox, SettingsService } from './settings.ts';
import { Auth } from './auth.ts';
import { envBool } from './env.ts';
import { existsSync, readFileSync } from 'node:fs';
import { crowdsec, shareConfig } from './crowdsec.ts';
import { dirname, resolve } from 'node:path';
import { fail2ban } from './fail2ban.ts';

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';
const tripStore = openTripStore();
const settings = new SettingsService(tripStore, process.env, createSecretBox());
const crowdsecEnabled = !envBool(process.env.CROWDSEC_DISABLE) && !!process.env.CROWDSEC_LAPI_URL?.trim() && !!process.env.BOUNCER_KEY_trip?.trim();
const fail2banEnabled = !envBool(process.env.FAIL2BAN_DISABLE) && !!process.env.FAIL2BAN_DIR?.trim();
if (crowdsecEnabled && fail2banEnabled) console.warn('Trip: CrowdSec and Fail2Ban are both configured; CrowdSec takes precedence.');
const crowdsecLogFile = process.env.CROWDSEC_LOG_FILE || '';
if (crowdsecEnabled && crowdsecLogFile) shareConfig(resolve('docker/crowdsec'), join(dirname(crowdsecLogFile), 'config'));
const cs = crowdsec(() => {
  let machineId = process.env.CROWDSEC_MACHINE_ID || '', machinePass = process.env.CROWDSEC_MACHINE_PASSWORD || '';
  const file = process.env.CROWDSEC_MACHINE_FILE;
  if (file && existsSync(file)) try { const saved = JSON.parse(readFileSync(file, 'utf8')); machineId ||= saved.id || ''; machinePass ||= saved.password || ''; } catch { /* sidecar may be writing its first-run file */ }
  return { enabled: crowdsecEnabled, lapiUrl: process.env.CROWDSEC_LAPI_URL || '', key: process.env.BOUNCER_KEY_trip || '', machineId, machinePass,
    trustedProxies: process.env.CROWDSEC_TRUSTED_PROXIES || '', logFile: process.env.CROWDSEC_LOG_FILE || '', failureAction: process.env.CROWDSEC_FAILURE_ACTION === 'ban' ? 'ban' : 'pass' };
});
const f2b = fail2ban(process.env.FAIL2BAN_DIR || '');
const security = {
  ipOf: (req: import('node:http').IncomingMessage) => cs.ipOf(req),
  blocked: async (ip: string) => crowdsecEnabled ? cs.decision(ip) : fail2banEnabled ? f2b.blocked(ip) : false,
  failure: (ip: string) => { if (crowdsecEnabled) cs.event(ip, 'trip_auth_failed'); else if (fail2banEnabled) f2b.failure(ip); },
};
const auth = new Auth({ store: tripStore, disabled: envBool(process.env.AUTH_DISABLE), trustProxy: envBool(process.env.TRUST_PROXY),
  clientAddress: security.ipOf, onFailure: security.failure });
const server = createServer(createHandler({ tripStore, providers: settings.providers, settings, auth, security })).listen(port, host, () => console.log(`Listening on ${host}:${port} (version ${version})`));
// docker stop sends SIGTERM: finish open requests, then close the database.
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => server.close(() => {
  tripStore.close();
  process.exit(0);
}));

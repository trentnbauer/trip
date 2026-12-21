import { createServer } from 'node:http';
import { createHandler, version } from './app.ts';
import { openTripStore } from './trips/store.ts';
import { createSecretBox, SettingsService } from './settings.ts';
import { Auth } from './auth.ts';
import { envBool } from './env.ts';\nimport { existsSync, readFileSync } from 'node:fs';\nimport { crowdsec } from './crowdsec.ts';\nimport { fail2ban } from './fail2ban.ts';

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';
const tripStore = openTripStore();
const settings = new SettingsService(tripStore, process.env, createSecretBox());
const auth = new Auth({ store: tripStore, disabled: envBool(process.env.AUTH_DISABLE), trustProxy: envBool(process.env.TRUST_PROXY) });
const server = createServer(createHandler({ tripStore, providers: settings.providers, settings, auth })).listen(port, host, () => console.log(`Listening on ${host}:${port} (version ${version})`));
// docker stop sends SIGTERM: finish open requests, then close the database.
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => server.close(() => {
  tripStore.close();
  process.exit(0);
}));

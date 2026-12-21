import { createServer } from 'node:http';
import { createHandler, version } from './app.ts';
import { openTripStore } from './trips/store.ts';
import { createSecretBox, SettingsService } from './settings.ts';

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';
const tripStore = openTripStore();
const settings = new SettingsService(tripStore, process.env, createSecretBox());
const server = createServer(createHandler({ tripStore, providers: settings.providers, settings })).listen(port, host, () => console.log(`Listening on ${host}:${port} (version ${version})`));
// docker stop sends SIGTERM: finish open requests, then close the database.
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => server.close(() => {
  tripStore.close();
  process.exit(0);
}));

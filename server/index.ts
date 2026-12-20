import { createServer } from 'node:http';
import { createHandler, version } from './app.ts';
import { openTripStore } from './trips/store.ts';
import { createProvidersFromEnv } from './providers/config.ts';

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';
const providers = createProvidersFromEnv();
const tripStore = openTripStore();
const server = createServer(createHandler({ tripStore, providers })).listen(port, host, () => console.log(`Listening on ${host}:${port} (version ${version})`));
// docker stop sends SIGTERM: finish open requests, then close the database.
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => server.close(() => {
  tripStore.close();
  process.exit(0);
}));

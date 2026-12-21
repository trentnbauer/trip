import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ENV_ONLY } from './env-export.ts';

const read = (f: string) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');

test('the bundled OSRM service is wired into every compose file, .env.example and the env export', () => {
  const base = read('compose.yaml');
  assert.match(base, /OSRM_BASE_URL: \$\{OSRM_BASE_URL:-http:\/\/osrm:5000\}/, 'the app uses the bundled service unless told otherwise');
  const osrm = base.slice(base.indexOf('\n  osrm:'), base.indexOf('\n  backup-replication:'));
  assert.match(osrm, /healthcheck:/, 'every service has a health check');
  assert.match(osrm, /OSRM_REGION: \$\{OSRM_REGION:-australia-oceania\/australia\}/);
  assert.doesNotMatch(osrm, /ports:/, 'routing is reachable inside the stack only');
  for (const f of ['compose-crowdsec.yaml', 'compose-fail2ban.yaml']) assert.match(read(f), /  osrm:\n    extends:\n      file: compose.yaml\n      service: osrm/, f);
  assert.match(read('.env.example'), /^OSRM_REGION=australia-oceania\/australia$/m);
  assert.ok(ENV_ONLY.some(v => v.key === 'OSRM_REGION'));
});

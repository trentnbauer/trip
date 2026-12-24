import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ENV_ONLY } from './env-export.ts';

const read = (f: string) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');

test('the bundled OSRM service is wired into every compose file, .env.example and the env export', () => {
  const base = read('compose.yaml');
  assert.match(base, /OSRM_BASE_URL: http:\/\/osrm:5000\n/, 'the app uses the bundled service unless told otherwise');
  const osrm = base.slice(base.indexOf('\n  osrm:'), base.indexOf('\nvolumes:'));
  assert.match(osrm, /healthcheck:/, 'every service has a health check');
  assert.match(osrm, /OSRM_REGION: \$\{OSRM_REGION:-australia-oceania\/australia\}/);
  assert.doesNotMatch(base.slice(base.indexOf('\n  osrm-fetch:')), /env_file:/, 'Trip’s secrets in .env are not handed to the routing containers');
  assert.match(base, /--retry-all-errors/, 'the download is tried again after any failed connection, not only a refused one');
  assert.doesNotMatch(osrm, /ports:/, 'routing is reachable inside the stack only');
  assert.match(read('.env.example'), /^OSRM_REGION=australia-oceania\/australia$/m);
  assert.ok(ENV_ONLY.some(v => v.key === 'OSRM_REGION'));
});

// Each compose file stands alone (users download only one), so the shared services must not drift apart.
test('the CrowdSec and Fail2Ban compose files repeat compose.yaml exactly, adding only their own parts', () => {
  const base = read('compose.yaml');
  const block = (text: string, name: string) => { const start = text.indexOf(`\n  ${name}:\n`); return text.slice(start, text.indexOf('\n\n', start)); };
  for (const f of ['compose-crowdsec.yaml', 'compose-fail2ban.yaml']) {
    const text = read(f);
    assert.doesNotMatch(text, /extends:/, f);
    for (const name of ['osrm-fetch', 'osrm']) assert.ok(text.includes(block(base, name)), `${f}: ${name} matches compose.yaml`);
    const app = block(text, 'app');
    for (const line of block(base, 'app').split('\n')) assert.ok(app.includes(line), `${f}: app keeps "${line.trim()}"`);
    for (const volume of ['data', 'backups', 'osrm']) assert.match(text, new RegExp(`^  ${volume}:$`, 'm'), `${f}: volume ${volume}`);
  }
  assert.match(base, /image: ghcr\.io\/trentnbauer\/trip:\$\{TRIP_VER:-latest\}/);
  // Backups are made by the app itself: one Trip container per stack.
  assert.equal(base.match(/image: ghcr\.io\/trentnbauer\/trip:/g)?.length, 1);
});

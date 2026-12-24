import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { accessPolicy, applyTunnel, hostOf, runner, TunnelManager } from './tunnel.ts';

function fakeCloudflare({ records = [], tunnels = [] }: { records?: any[]; tunnels?: any[] } = {}) {
  const calls: string[] = [], account = { records, tunnels, policies: [] as any[], apps: [] as any[], config: null as any };
  const ok = (result: unknown) => new Response(JSON.stringify({ success: true, result }), { status: 200 });
  const request: typeof fetch = async (url, init = {}) => {
    const u = new URL(String(url)), path = u.pathname.replace('/client/v4', ''), method = init.method || 'GET';
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push(`${method} ${path}`);
    if (init.headers && new Headers(init.headers).get('authorization') !== 'Bearer api-token') return new Response(JSON.stringify({ success: false, errors: [{ message: 'Authentication error' }] }), { status: 403 });
    if (path.endsWith('/cfd_tunnel') && method === 'GET') return ok(account.tunnels);
    if (path.endsWith('/cfd_tunnel') && method === 'POST') { const t = { id: 'tunnel-1', name: body.name }; account.tunnels.push(t); return ok(t); }
    if (path.endsWith('/configurations')) { account.config = body.config; return ok({}); }
    if (path === '/zones') return ok(u.searchParams.get('name') === 'example.com' ? [{ id: 'zone-1' }] : []);
    if (path === '/zones/zone-1/dns_records' && method === 'GET') return ok(account.records.filter(x => x.name === u.searchParams.get('name')));
    if (path === '/zones/zone-1/dns_records' && method === 'POST') { account.records.push({ id: 'dns-1', ...body }); return ok({}); }
    if (path.startsWith('/zones/zone-1/dns_records/') && method === 'PUT') return ok({});
    if (path.startsWith('/zones/zone-1/dns_records/') && method === 'DELETE') { account.records.splice(0, account.records.length, ...account.records.filter(x => !path.endsWith('/' + x.id))); return ok({}); }
    if (path.endsWith('/access/policies') && method === 'GET') return ok(account.policies);
    if (path.endsWith('/access/policies') && method === 'POST') { const p = { id: 'policy-' + (account.policies.length + 1), ...body }; account.policies.push(p); return ok(p); }
    if (path.endsWith('/access/apps') && method === 'GET') return ok(account.apps);
    if (path.endsWith('/access/apps') && method === 'POST') { const a = { id: 'app-' + (account.apps.length + 1), aud: 'aud-1', ...body }; account.apps.push(a); return ok(a); }
    if (path.endsWith('/token')) return ok('run-token');
    if (path === '/accounts/account-1') return ok({ id: 'account-1' });
    throw new Error(`Unexpected Cloudflare request: ${method} ${path}`);
  };
  return { request, calls, account };
}
const config = { accountId: 'account-1', appUrl: 'trip.example.com', allow: 'trent@example.com\n@family.example', service: 'http://127.0.0.1:3000' };

test('normalises and validates public hostnames', () => {
  assert.equal(hostOf('https://Trip.Example.com/path'), 'trip.example.com');
  assert.throws(() => hostOf('http://localhost:3000'), /valid public hostname/);
  assert.throws(() => hostOf('https://example.com:8080'), /valid public hostname/);
});

test('Access policies allow listed email addresses and domains, or bypass when blank', () => {
  assert.deepEqual(accessPolicy(config.allow).include, [
    { email: { email: 'trent@example.com' } }, { email_domain: { domain: 'family.example' } },
  ]);
  assert.deepEqual(accessPolicy('').include, [{ everyone: {} }]);
  assert.throws(() => accessPolicy('not-an-email'), /valid email addresses/);
});

test('creates a managed tunnel, Access policy, proxied DNS and ingress route', async () => {
  const cf = fakeCloudflare();
  const result = await applyTunnel(config, 'api-token', cf.request);
  assert.equal(result.runToken, 'run-token');
  assert.equal(result.aud, 'aud-1', 'sign-in checks tokens against the application Trip made');
  assert.deepEqual(cf.account.config.ingress, [
    { hostname: 'trip.example.com', service: 'http://127.0.0.1:3000' }, { service: 'http_status:404' },
  ]);
  assert.deepEqual(cf.account.records.map(x => [x.name, x.type, x.content, x.proxied, x.comment]), [
    ['trip.example.com', 'CNAME', 'tunnel-1.cfargotunnel.com', true, 'Managed by Trip'],
  ]);
  assert.equal(cf.account.apps[0].domain, 'trip.example.com');
  assert.equal(cf.account.apps[0].policies[0].id, 'policy-1');
  assert.deepEqual([cf.account.apps[1].domain, cf.account.policies[1].decision, cf.account.apps[1].policies[0].id], ['trip.example.com/shared', 'bypass', 'policy-2'], 'read-only trip links get through Access');
  assert.ok(cf.calls.indexOf('POST /accounts/account-1/access/apps') < cf.calls.indexOf('POST /zones/zone-1/dns_records'), 'Access must exist before the DNS record is made live');
  assert.ok(result.log.some(x => x.includes('DNS: proxied CNAME')));
});

test('refuses to overwrite unrelated DNS records and reports invalid API tokens', async () => {
  const occupied = fakeCloudflare({ records: [{ id: 'existing', name: 'trip.example.com', type: 'A', content: '203.0.113.5' }] });
  await assert.rejects(applyTunnel(config, 'api-token', occupied.request), /DNS record Trip did not create/);
  const invalid = fakeCloudflare({ records: [{ id: 'manual', name: 'trip.example.com', type: 'CNAME', content: 'someone-else.cfargotunnel.com' }] });
  await assert.rejects(applyTunnel(config, 'api-token', invalid.request), /DNS record Trip did not create/);
  const badToken = fakeCloudflare();
  await assert.rejects(applyTunnel(config, 'wrong-token', badToken.request), /refused the API token/);
});

test('reuses the named tunnel and updates its Access policy and DNS target', async () => {
  const cf = fakeCloudflare({ tunnels: [{ id: 'existing-tunnel', name: 'Trip' }] });
  const result = await applyTunnel({ ...config, allow: '' }, 'api-token', cf.request);
  assert.equal(cf.account.tunnels.length, 1);
  assert.equal(cf.account.apps[0].domain, 'trip.example.com');
  assert.equal(cf.account.policies[0].decision, 'bypass');
  assert.equal(cf.account.records[0].content, 'existing-tunnel.cfargotunnel.com');
  assert.ok(result.log[0].includes('Found tunnel'));
});

test('disabled manager does not start a tunnel and reports token-only mode without exposing the token', async () => {
  const values = { TUNNEL_ENABLED: 'false', TUNNEL_TOKEN: 'private-run-token' };
  const manager = new TunnelManager(() => values);
  await manager.sync();
  assert.equal(manager.status().status, 'stopped');
  assert.equal(manager.status().mode, 'token');
  assert.equal(manager.status().hasRunToken, true);
  assert.equal(JSON.stringify(manager.status()).includes('private-run-token'), false);
});

test('cloudflared runner tracks connections, stops cleanly and reports a missing binary', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-cloudflared-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const binary = join(dir, 'cloudflared');
  writeFileSync(binary, '#!/bin/sh\necho "2026-12-21T10:00:00Z INF Registered tunnel connection connIndex=0" >&2\nexec sleep 30\n');
  chmodSync(binary, 0o755);
  const client = runner(binary);
  client.start('test-token');
  for (let i = 0; i < 100 && client.state().status !== 'connected'; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(client.state().status, 'connected');
  assert.match(client.state().logs[0], /Registered tunnel connection/);
  client.stop();
  assert.equal(client.state().status, 'stopped');
  const missing = runner(join(dir, 'missing'));
  missing.start('test-token');
  for (let i = 0; i < 100 && missing.state().status !== 'error'; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.match(missing.state().error || '', /missing from this image/);
  missing.stop();
});

test('cloudflared is started with its token and the proxy settings, and none of Trip\'s other secrets', t => {
  const keys = ['APP_SECRET_KEY', 'SMTP_PASSWORD', 'CLOUDFLARE_API_TOKEN', 'BOUNCER_KEY_trip'], before = { ...process.env };
  t.after(() => { for (const key of [...keys, 'HTTPS_PROXY']) if (before[key] === undefined) delete process.env[key]; else process.env[key] = before[key]; });
  for (const key of keys) process.env[key] = 'private';
  process.env.HTTPS_PROXY = 'http://proxy:3128';
  let env: NodeJS.ProcessEnv = {};
  const client = runner('cloudflared', { spawnProcess: ((_bin: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => { env = options.env; return Object.assign(new EventEmitter(), { kill() {} }); }) as never });
  client.start('run-token');
  client.stop();
  assert.equal(env.TUNNEL_TOKEN, 'run-token');
  assert.equal(env.HTTPS_PROXY, 'http://proxy:3128');
  assert.deepEqual(keys.filter(key => key in env), []);
});

test('removes only the previous Trip-managed DNS record after the new hostname is live', async () => {
  const cf = fakeCloudflare({ records: [{ id: 'old-dns', name: 'old.example.com', type: 'CNAME', content: 'old-tunnel.cfargotunnel.com', comment: 'Managed by Trip' }] });
  const result = await applyTunnel({ ...config, prevUrl: 'old.example.com' }, 'api-token', cf.request);
  assert.deepEqual(cf.account.records.map(x => x.name), ['trip.example.com']);
  assert.ok(result.log.some(x => x.includes('removed previous Trip-managed hostname')));
});

test('a tunnel that could not be set up for want of a connection is tried again, and one that is refused is not', async t => {
  const real = globalThis.fetch;
  let calls = 0, answer = async (): Promise<Response> => { throw new TypeError('fetch failed'); };
  globalThis.fetch = (async () => { calls++; return answer(); }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const manager = new TunnelManager(() => ({ TUNNEL_ENABLED: 'true', CLOUDFLARE_API_TOKEN: 'x', CLOUDFLARE_ACCOUNT_ID: 'account-1', APP_HOSTNAME: 'trip.example.com' }));
  t.after(() => manager.stop());
  const later = async () => { t.mock.timers.tick(60_000); for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
  await manager.sync();
  assert.match(manager.status().setupError ?? '', /Could not reach/);
  await later();
  assert.equal(calls, 2);
  answer = async () => new Response(JSON.stringify({ success: false, errors: [{ message: 'Authentication error' }] }), { status: 403 });
  await later();
  assert.equal(calls, 3);
  assert.match(manager.status().setupError ?? '', /refused/);
  await later();
  assert.equal(calls, 3, 'the same settings would only be refused again');
});

import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isIP } from 'node:net';

const normal = (ip: string) => ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
const UA = 'trip/' + (/^v?(\d+\.\d+\.\d+)/.exec(process.env.APP_VERSION || '')?.[1] || '0.0.0');
export const proxyList = (value = ''): string[] => value.split(/[\s,]+/).map(x => normal(x.trim())).filter(x => isIP(x));

/** Copy the app-shipped acquisition/parser/scenario/start files into the shared volume before the engine starts. */
export function shareConfig(from: string, to: string): void {
  if (!existsSync(from)) return;
  try {
    mkdirSync(to, { recursive: true });
    for (const file of readdirSync(from).filter(name => name.endsWith('.yaml') || name === 'start.sh')) copyFileSync(join(from, file), join(to, file));
  } catch (error) { console.warn('Trip CrowdSec config:', (error as Error).message); }
}

export interface CrowdSecConfig {
  enabled: boolean; lapiUrl: string; key: string; machineId: string; machinePass: string; tunnel?: boolean;
  trustedProxies: string; logFile: string; failureAction: 'pass' | 'ban';
}
export interface SecurityDecision { type: 'ban' | 'captcha' }

export function crowdsec(config: () => CrowdSecConfig, request: typeof fetch = fetch) {
  const cache = new Map<string, { ban: boolean; until: number }>();
  let proxySource = '', proxies = new Set<string>();
  const trusted = () => {
    const value = config().trustedProxies;
    if (value !== proxySource) { proxySource = value; proxies = new Set(proxyList(value)); }
    return proxies;
  };
  function ipOf(req: { socket: { remoteAddress?: string }; headers: Record<string, string | string[] | undefined> }): string {
    const peer = normal(req.socket.remoteAddress || '');
    if (!isIP(peer)) return '';
    if (config().tunnel && (peer === '127.0.0.1' || peer === '::1')) {
      const visitor = normal(String(req.headers['cf-connecting-ip'] || '').trim());
      if (isIP(visitor)) return visitor;
    }
    if (!trusted().has(peer)) return peer;
    const raw = req.headers['x-forwarded-for'];
    const chain = String(raw || '').split(',').map(x => normal(x.trim()));
    if (!chain.length || chain.some(x => !isIP(x))) return peer;
    let ip = peer;
    while (chain.length && trusted().has(ip)) ip = chain.pop()!;
    return ip;
  }
  const call = async (path: string, init: RequestInit = {}) => {
    const c = config();
    if (!c.lapiUrl) throw new Error('CrowdSec LAPI URL is not configured.');
    try {
      return await request(new URL(path, c.lapiUrl), { ...init, redirect: 'error', signal: AbortSignal.timeout(5000), headers: { 'User-Agent': UA, ...init.headers } });
    } catch (error) {
      const e = error as Error;
      throw new Error(e.name === 'TimeoutError' ? 'CrowdSec did not answer in time.' : `Could not reach CrowdSec: ${e.message}`);
    }
  };
  async function decision(ip: string): Promise<boolean> {
    const c = config();
    if (!c.enabled || !c.lapiUrl || !c.key || !isIP(ip)) return false;
    const hit = cache.get(ip);
    if (hit && hit.until > Date.now()) return hit.ban;
    try {
      const url = new URL('/v1/decisions', c.lapiUrl); url.searchParams.set('ip', ip);
      const response = await request(url, { headers: { 'X-Api-Key': c.key, 'User-Agent': UA }, redirect: 'error', signal: AbortSignal.timeout(1000) });
      if (!response.ok) throw new Error(`CrowdSec answered ${response.status}.`);
      const rows = await response.json() as SecurityDecision[];
      const ban = Array.isArray(rows) && rows.some(x => x.type === 'ban');
      if (cache.size >= 10_000) cache.delete(cache.keys().next().value!);
      cache.set(ip, { ban, until: Date.now() + 1000 });
      return ban;
    } catch (error) {
      if (c.failureAction === 'ban') return true;
      console.warn('Trip CrowdSec check:', (error as Error).message);
      return false;
    }
  }
  function event(ip: string, type: string) {
    const c = config();
    if (!c.enabled || !c.logFile || !isIP(ip)) return;
    const line = JSON.stringify({ type, source_ip: ip, timestamp: new Date().toISOString() });
    try {
      mkdirSync(dirname(c.logFile), { recursive: true });
      if (statSync(c.logFile, { throwIfNoEntry: false })?.size >= 4 * 1024 * 1024) renameSync(c.logFile, c.logFile + '.1');
      appendFileSync(c.logFile, line + String.fromCharCode(10), { mode: 0o644 });
    } catch (error) { console.warn('Trip CrowdSec event log:', (error as Error).message); }
  }
  /** Recent locally generated auth events, newest first. Invalid or partial log lines are ignored. */
  function activity(): Array<{ type: string; ip: string; at: string }> {
    const file = config().logFile;
    if (!file) return [];
    const lines = [file + '.1', file].flatMap(path => {
      try { return readFileSync(path, 'utf8').split(String.fromCharCode(10)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Trip CrowdSec activity:', (error as Error).message); return []; }
    });
    return lines.slice(-2000).flatMap(line => {
      if (!line || line.length > 4096) return [];
      try {
        const event = JSON.parse(line) as { type?: unknown; source_ip?: unknown; timestamp?: unknown };
        if (typeof event.type !== 'string' || !/^[a-z0-9_:-]{1,80}$/i.test(event.type)
          || typeof event.source_ip !== 'string' || !isIP(event.source_ip)
          || typeof event.timestamp !== 'string' || !Number.isFinite(Date.parse(event.timestamp))) return [];
        return [{ type: event.type, ip: event.source_ip, at: new Date(event.timestamp).toISOString() }];
      } catch { return []; }
    }).slice(-200).reverse();
  }
  let jwt = { source: '', token: '', expires: 0 };
  async function machineToken(): Promise<string> {
    const c = config(), source = [c.lapiUrl, c.machineId, c.machinePass].join('|');
    if (!c.machineId || !c.machinePass) throw new Error('CrowdSec machine credentials are not configured.');
    if (jwt.source === source && jwt.expires > Date.now()) return jwt.token;
    const response = await call('/v1/watchers/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ machine_id: c.machineId, password: c.machinePass, scenarios: [] }) });
    if (!response.ok) throw new Error(`CrowdSec machine login failed (${response.status}).`);
    const data = await response.json() as { token: string; expire: string };
    jwt = { source, token: data.token, expires: (Date.parse(data.expire) || Date.now() + 600_000) - 60_000 };
    return data.token;
  }
  async function list() {
    const c = config();
    if (!c.key) throw new Error('CrowdSec bouncer key is not configured.');
    const response = await call('/v1/decisions', { headers: { 'X-Api-Key': c.key } });
    if (!response.ok) throw new Error(`CrowdSec answered ${response.status}.`);
    return ((await response.json()) as Array<Record<string, unknown>> || []).filter(x => !['CAPI', 'lists'].includes(String(x.origin)));
  }
  async function add(ip: string, duration = '24h', reason = 'Blocked in Trip') {
    if (!isIP(ip)) throw new Error('Enter a valid IP address.');
    const now = new Date().toISOString(), token = await machineToken();
    const response = await call('/v1/alerts', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify([{
      scenario: reason, scenario_hash: '', scenario_version: '', message: `${ip} blocked from Trip`, events_count: 1, events: [], start_at: now, stop_at: now,
      capacity: 0, leakspeed: '0', simulated: false, source: { scope: 'Ip', value: ip, ip },
      decisions: [{ duration, origin: 'cscli', scenario: reason, scope: 'Ip', type: 'ban', value: ip }],
    }]) });
    if (!response.ok) throw new Error(`CrowdSec refused the machine login (${response.status}).`);
    cache.delete(ip);
  }
  async function remove(id: string | number) {
    const token = await machineToken();
    const response = await call('/v1/decisions/' + encodeURIComponent(String(id)), { method: 'DELETE', headers: { Authorization: 'Bearer ' + token } });
    if (!response.ok) throw new Error(`CrowdSec refused the machine login (${response.status}).`);
    cache.clear();
  }
  async function machineCheck(): Promise<string> {
    try { await machineToken(); return ''; }
    catch (error) { return (error as Error).message; }
  }
  async function lastAlert(scenario = 'trip/auth-bf'): Promise<{ at: string; ip: string } | null> {
    const token = await machineToken();
    const query = new URLSearchParams({ scenario, limit: '1', include_capi: 'false' });
    const response = await call('/v1/alerts?' + query.toString(), { headers: { Authorization: 'Bearer ' + token } });
    if (!response.ok) throw new Error(`CrowdSec answered ${response.status}.`);
    const alerts = await response.json() as Array<{ created_at?: string; source?: { value?: string } }>;
    const alert = alerts?.[0];
    return alert ? { at: alert.created_at || '', ip: alert.source?.value || '' } : null;
  }
  async function check() {
    const c = config();
    if (!c.lapiUrl || !c.key) return 'Add the LAPI URL and bouncer key first.';
    try {
      const url = new URL('/v1/decisions', c.lapiUrl); url.searchParams.set('ip', '127.0.0.1');
      const response = await request(url, { headers: { 'X-Api-Key': c.key, 'User-Agent': UA }, signal: AbortSignal.timeout(2000), redirect: 'error' });
      return response.ok ? '' : `CrowdSec answered ${response.status}; check the bouncer key.`;
    } catch (error) { return (error as Error).message; }
  }
  return { ipOf, decision, event, activity, list, add, remove, check, machineCheck, lastAlert };
}

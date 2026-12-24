import { spawn } from 'node:child_process';
import { ENV_ONLY } from './env-export.ts';
import { SECRET_SETTING_KEYS } from './settings.ts';
import { SHARE_LINK_PREFIX } from './trips/share-link.ts';
import type { ChildProcess } from 'node:child_process';

const API = 'https://api.cloudflare.com/client/v4';
export const TUNNEL_NAME = 'Trip';
export const DNS_MARKER = 'Managed by Trip';

export function hostOf(value: string): string {
  const raw = String(value || '').trim().replace(/^https?:\/\//i, '').split('/')[0].toLowerCase();
  if (!raw || raw.length > 253 || !raw.includes('.') || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(raw)) {
    throw new Error('Enter a valid public hostname, such as trip.example.com.');
  }
  return raw;
}

export function accessPolicy(allow: string) {
  const entries = String(allow || '').split(/[\s,]+/).filter(Boolean);
  for (const entry of entries) {
    if (entry.startsWith('@')) {
      if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(entry.slice(1))) throw new Error('Enter valid email addresses or @domains in the Access allow list.');
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(entry)) {
      throw new Error('Enter valid email addresses or @domains in the Access allow list.');
    }
  }
  return {
    name: 'Trip — allowed users',
    decision: entries.length ? 'allow' : 'bypass',
    include: entries.length
      ? entries.map(x => x.startsWith('@') ? { email_domain: { domain: x.slice(1) } } : { email: { email: x } })
      : [{ everyone: {} }],
  };
}

/** Who Cloudflare Access lets through: ACCESS_ALLOW=users means everyone with a Trip account and an email;
 * anything else means public (bypass). */
export function accessList(mode: string | undefined, emails: (string | undefined)[]): string {
  return mode === 'users' ? [...new Set(emails.filter(Boolean).map(e => e!.toLowerCase()))].join('\n') : '';
}

/** Cloudflare can't be reached or isn't working just now, so the same request may succeed later. */
class CloudflareUnavailable extends Error {}

export function cf(token: string, doFetch: typeof fetch = fetch) {
  return async (method: string, path: string, body?: unknown) => {
    let response: Response, data: any;
    try {
      response = await doFetch(API + path, {
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      data = await response.json();
    } catch (error) {
      throw new CloudflareUnavailable(error instanceof Error && error.name === 'TimeoutError'
        ? 'Cloudflare did not answer within 10 seconds.'
        : 'Could not reach the Cloudflare API. Check this server’s internet connection.');
    }
    if (!response.ok || !data?.success) {
      const message = data?.errors?.[0]?.message || `HTTP ${response.status}`;
      if (response.status === 401 || response.status === 403) {
        throw new Error(`Cloudflare refused the API token (${message}). Check the account ID and token permissions.`);
      }
      throw new (response.status >= 500 || response.status === 429 ? CloudflareUnavailable : Error)(`Cloudflare said: ${message}`);
    }
    return data.result;
  };
}

async function zoneFor(api: ReturnType<typeof cf>, host: string) {
  const labels = host.split('.');
  for (let i = 0; i < labels.length - 1; i++) {
    const zone = (await api('GET', `/zones?name=${encodeURIComponent(labels.slice(i).join('.'))}`) as any[])[0];
    if (zone) return zone;
  }
  throw new Error(`No Cloudflare zone found for ${host}. Add the domain to this account or check the token’s zone access.`);
}

/** Create/update Trip's named tunnel, Access policy and proxied DNS. Access is installed before DNS is made live. */
export async function applyTunnel(
  config: { accountId: string; appUrl: string; prevUrl?: string; allow: string; service: string; name?: string },
  token: string,
  doFetch: typeof fetch = fetch,
) {
  const api = cf(token, doFetch), account = `/accounts/${encodeURIComponent(config.accountId)}`;
  const name = (config.name || TUNNEL_NAME).trim().slice(0, 64) || TUNNEL_NAME;
  const host = hostOf(config.appUrl), previousHost = config.prevUrl ? hostOf(config.prevUrl) : '', log: string[] = [];
  let tunnel = (await api('GET', `${account}/cfd_tunnel?name=${encodeURIComponent(name)}&is_deleted=false`) as any[])[0];
  if (tunnel) log.push(`Found tunnel "${name}"`);
  else { tunnel = await api('POST', `${account}/cfd_tunnel`, { name, config_src: 'cloudflare' }); log.push(`Created tunnel "${name}"`); }

  // Apply Access before creating the DNS record, so the hostname is never briefly public by accident.
  const policy = accessPolicy(config.allow);
  const policies = await api('GET', `${account}/access/policies`) as any[];
  const oldPolicy = policies.find(x => x.name === policy.name);
  const savedPolicy = await api(oldPolicy ? 'PUT' : 'POST', `${account}/access/policies${oldPolicy ? '/' + oldPolicy.id : ''}`, policy) as any;
  const apps = await api('GET', `${account}/access/apps`) as any[];
  const oldApp = apps.find(x => x.name === name) || apps.find(x => x.domain === host);
  const accessApp = await api(oldApp ? 'PUT' : 'POST', `${account}/access/apps${oldApp ? '/' + oldApp.id : ''}`, {
    name, domain: host, type: 'self_hosted', session_duration: '24h',
    policies: [{ id: savedPolicy.id, precedence: 1 }],
  }) as any;
  // Read-only trip links are for people without an account, so Access lets that one path through; Trip still checks each link itself.
  const linkPolicy = { name: 'Trip — read-only trip links', decision: 'bypass', include: [{ everyone: {} }] };
  const oldLinkPolicy = policies.find(x => x.name === linkPolicy.name);
  const savedLinkPolicy = await api(oldLinkPolicy ? 'PUT' : 'POST', `${account}/access/policies${oldLinkPolicy ? '/' + oldLinkPolicy.id : ''}`, linkPolicy) as any;
  const linkName = (name + ' — trip links').slice(0, 64), linkDomain = host + SHARE_LINK_PREFIX.replace(/\/$/, '');
  const oldLinkApp = apps.find(x => x.name === linkName);
  await api(oldLinkApp ? 'PUT' : 'POST', `${account}/access/apps${oldLinkApp ? '/' + oldLinkApp.id : ''}`, {
    name: linkName, domain: linkDomain, type: 'self_hosted', session_duration: '24h', policies: [{ id: savedLinkPolicy.id, precedence: 1 }],
  });
  log.push(`Cloudflare Access lets ${linkDomain} through for read-only trip links`);
  log.push(`Cloudflare Access ${policy.decision === 'allow' ? 'allows ' + policy.include.length + ' configured entr' + (policy.include.length === 1 ? 'y' : 'ies') : 'is public (bypass)'} for ${host}`);

  const zone = await zoneFor(api, host), target = `${tunnel.id}.cfargotunnel.com`;
  const records = await api('GET', `/zones/${zone.id}/dns_records?name=${encodeURIComponent(host)}`) as any[];
  const ours = records.find(x => x.type === 'CNAME' && x.comment === DNS_MARKER);
  if (!ours && records.length) throw new Error(`${host} already has a DNS record Trip did not create. Remove it in Cloudflare or choose another hostname.`);
  const record = { type: 'CNAME', name: host, content: target, proxied: true, comment: DNS_MARKER };
  await api(ours ? 'PUT' : 'POST', `/zones/${zone.id}/dns_records${ours ? '/' + ours.id : ''}`, record);
  log.push(`DNS: proxied CNAME ${host} → ${target}`);

  await api('PUT', `${account}/cfd_tunnel/${tunnel.id}/configurations`, {
    config: { ingress: [{ hostname: host, service: config.service }, { service: 'http_status:404' }] },
  });
  log.push(`Route ${host} → ${config.service}`);
  if (previousHost && previousHost !== host) {
    const previousZone = await zoneFor(api, previousHost).catch(() => null);
    const oldRecords = previousZone ? await api('GET', `/zones/${previousZone.id}/dns_records?name=${encodeURIComponent(previousHost)}`) as any[] : [];
    for (const old of oldRecords.filter(x => x.comment === DNS_MARKER)) {
      await api('DELETE', `/zones/${previousZone.id}/dns_records/${old.id}`);
      log.push(`DNS: removed previous Trip-managed hostname ${previousHost}`);
    }
  }
  const runToken = await api('GET', `${account}/cfd_tunnel/${tunnel.id}/token`) as string;
  return { id: tunnel.id, runToken, log, aud: typeof accessApp?.aud === 'string' ? accessApp.aud : null };
}

/** cloudflared needs the proxy settings and its own TUNNEL_* options, not Trip's passwords and keys. */
function withoutSecrets(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const secrets = new Set(['APP_SECRET_KEY', ...SECRET_SETTING_KEYS, ...ENV_ONLY.filter(v => v.secret).map(v => v.key)]);
  return Object.fromEntries(Object.entries(env).filter(([key]) => !secrets.has(key)));
}

/** Keeps cloudflared alive and retains a bounded diagnostic log. */
export function runner(
  bin = process.env.CLOUDFLARED || 'cloudflared',
  options: { restartMs?: number; spawnProcess?: typeof spawn } = {},
) {
  const restartMs = options.restartMs ?? 10_000, spawnProcess = options.spawnProcess ?? spawn;
  let proc: ChildProcess | null = null, wanted: string | null = null, timer: ReturnType<typeof setTimeout> | null = null;
  const state = { status: 'stopped' as 'stopped' | 'starting' | 'connected' | 'error', since: null as string | null, error: null as string | null, logs: [] as string[] };
  const add = (line: string) => { state.logs.push(new Date().toISOString().slice(0, 19).replace('T', ' ') + ' ' + line); if (state.logs.length > 200) state.logs.shift(); };
  const start = (token: string) => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (proc && wanted === token) return;
    if (proc) { const old = proc; proc = null; old.kill('SIGTERM'); }
    wanted = token;
    Object.assign(state, { status: 'starting', since: null, error: null });
    const child = proc = spawnProcess(bin, ['tunnel', '--no-autoupdate', 'run'], {
      env: { ...withoutSecrets(process.env), TUNNEL_TOKEN: token }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let buffer = '';
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n'); buffer = lines.pop() || '';
      for (const raw of lines) {
        const line = raw.replace(/^\S+Z\s+/, '').trim();
        if (!line) continue;
        add(line);
        if (proc === child && /Registered tunnel connection/.test(line) && state.status !== 'connected') {
          Object.assign(state, { status: 'connected', since: new Date().toISOString(), error: null });
        }
      }
    };
    child.stdout?.on('data', onData); child.stderr?.on('data', onData);
    child.on('error', error => {
      if (proc !== child) return;
      proc = null; wanted = null;
      Object.assign(state, { status: 'error', error: error.message.includes('ENOENT') ? 'cloudflared is missing from this image. Rebuild Trip with the Cloudflare tunnel image.' : error.message });
      add('ERR ' + state.error);
    });
    child.on('exit', code => {
      if (proc !== child) return;
      proc = null;
      const tokenToRetry = wanted;
      Object.assign(state, { status: 'error', error: `cloudflared stopped (exit code ${code}). Retrying shortly; see the tunnel log.` });
      add('ERR ' + state.error);
      if (tokenToRetry) {
        wanted = tokenToRetry;
        timer = setTimeout(() => { if (wanted === tokenToRetry && state.status === 'error') start(tokenToRetry); }, restartMs);
        timer.unref?.();
      }
    });
  };
  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = null; wanted = null;
    if (proc) { const child = proc; proc = null; child.kill('SIGTERM'); add('INF Tunnel stopped'); }
    Object.assign(state, { status: 'stopped', since: null, error: null });
  };
  return { start, stop, state: () => ({ ...state, logs: [...state.logs] }) };
}

export interface TunnelSettings {
  TUNNEL_ENABLED?: string; TUNNEL_TOKEN?: string; TUNNEL_NAME?: string; APP_HOSTNAME_PREVIOUS?: string;
  CLOUDFLARE_API_TOKEN?: string; CLOUDFLARE_ACCOUNT_ID?: string; APP_HOSTNAME?: string; ACCESS_EMAILS?: string; ACCESS_ALLOW?: string;
}
export class TunnelManager {
  private read: () => TunnelSettings;
  private run = runner();
  /** The audience tag of the Access application Trip made, which its sign-in tokens carry (server/access.ts). */
  accessAud: string | null = null;
  private appliedAt: string | null = null;
  private error: string | null = null;
  private lastConfigLog: string[] = [];
  private writePrevious?: (host: string) => void;
  private busy: Promise<void> | null = null;
  private retry?: ReturnType<typeof setTimeout>;
  constructor(read: () => TunnelSettings, writePrevious?: (host: string) => void) { this.read = read; this.writePrevious = writePrevious; }
  enabled() { return /^(1|true|yes|on)$/i.test(this.read().TUNNEL_ENABLED || ''); }
  running() { return this.run.state().status === 'connected' || this.run.state().status === 'starting'; }
  async sync(): Promise<void> {
    const apply = async () => {
      clearTimeout(this.retry);
      const c = this.read();
      if (!/^(1|true|yes|on)$/i.test(c.TUNNEL_ENABLED || '')) { this.run.stop(); this.error = null; this.accessAud = null; return; }
      try {
        let token = c.TUNNEL_TOKEN?.trim() || '';
        const apiToken = c.CLOUDFLARE_API_TOKEN?.trim() || '', accountId = c.CLOUDFLARE_ACCOUNT_ID?.trim() || '';
        if (apiToken || accountId) {
          if (!apiToken || !accountId || !c.APP_HOSTNAME?.trim()) throw new Error('API mode needs CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID and APP_HOSTNAME.');
          // Users mode with nobody listed would leave the app public, the opposite of what the admin chose.
          if (c.ACCESS_ALLOW === 'users' && !c.ACCESS_EMAILS?.trim()) throw new Error('No Trip account has an email yet, so Cloudflare Access would have nobody to let in.');
          const applied = await applyTunnel({
            accountId, appUrl: c.APP_HOSTNAME, prevUrl: c.APP_HOSTNAME_PREVIOUS || '', allow: c.ACCESS_EMAILS || '',
            service: `http://127.0.0.1:${process.env.PORT || 3000}`, name: c.TUNNEL_NAME,
          }, apiToken);
          token = applied.runToken;
          this.accessAud = applied.aud;
          this.lastConfigLog = applied.log;
          this.appliedAt = new Date().toISOString();
          this.writePrevious?.(c.APP_HOSTNAME);
        }
        if (!token) throw new Error('Set TUNNEL_TOKEN for token-only mode, or configure Cloudflare API mode with its API token, account ID and hostname.');
        this.run.start(token);
        this.error = null;
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error);
        this.run.stop();
        // Such as a server that starts before its internet connection is up.
        if (error instanceof CloudflareUnavailable) this.retry = setTimeout(() => void this.sync(), 60_000).unref();
      }
    };
    const previous = this.busy || Promise.resolve();
    const current = previous.then(apply, apply);
    this.busy = current;
    try { await current; } finally { if (this.busy === current) this.busy = null; }
  }
  async test(): Promise<{ ok: boolean; error?: string }> {
    const c = this.read(), token = c.CLOUDFLARE_API_TOKEN?.trim() || '', account = c.CLOUDFLARE_ACCOUNT_ID?.trim() || '';
    if (!token || !account) return { ok: false, error: 'Cloudflare API mode needs an API token and account ID.' };
    // Lists tunnels: Cloudflare Tunnel Edit is enough, so the token needs nothing beyond what setup uses.
    try { await cf(token)('GET', `/accounts/${encodeURIComponent(account)}/cfd_tunnel?per_page=1`); return { ok: true }; }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
  }
  status() {
    const c = this.read(), r = this.run.state();
    const apiMode = !!(c.CLOUDFLARE_API_TOKEN || c.CLOUDFLARE_ACCOUNT_ID);
    return {
      enabled: this.enabled(), mode: apiMode ? 'api' : c.TUNNEL_TOKEN ? 'token' : 'off',
      accountId: c.CLOUDFLARE_ACCOUNT_ID || '', hostname: c.APP_HOSTNAME || '', allow: c.ACCESS_EMAILS || '', allowMode: c.ACCESS_ALLOW === 'users' ? 'users' : 'public',
      name: c.TUNNEL_NAME || TUNNEL_NAME, hasApiToken: !!c.CLOUDFLARE_API_TOKEN, hasRunToken: !!c.TUNNEL_TOKEN,
      appliedAt: this.appliedAt, applyLog: [...this.lastConfigLog], setupError: this.error,
      status: r.status, since: r.since, runError: r.error, logs: r.logs,
    };
  }
  stop() { clearTimeout(this.retry); this.run.stop(); }
}

import { appendFileSync, mkdirSync, readdirSync, renameSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { join } from 'node:path';

const clientAddress = (value: string) => {
  const ip = value.split('%', 1)[0];
  if (isIP(ip) === 4 && !ip.startsWith('127.')) return ip;
  if (isIP(ip) === 6) {
    const canonical = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
    if (canonical !== '::1') return canonical;
  }
  return '';
};

export function fail2ban(directory: string) {
  const log = directory ? join(directory, 'log', 'auth.log') : '';
  return {
    healthy(): boolean {
      if (!directory) return false;
      try { const marker = statSync(join(directory, 'healthcheck')); return Date.now() - marker.mtimeMs < 30_000; }
      catch { return false; }
    },
    async list() {
      if (!directory) return [];
      let names: string[];
      try { names = readdirSync(join(directory, 'bans')); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
      const rows = [];
      for (const ip of names.filter(name => isIP(name))) {
        try {
          const [expiry, source] = (await readFile(join(directory, 'bans', ip), 'utf8')).trim().split(' ');
          const expires = Number(expiry);
          if (Number.isFinite(expires) && expires * 1000 > Date.now()) rows.push({ ip, expires: new Date(expires * 1000).toISOString(), source: source || 'unknown' });
        } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Trip Fail2Ban list:', (error as Error).message); }
      }
      return rows.sort((a, b) => a.expires.localeCompare(b.expires));
    },
    async lastEvent(): Promise<{ at: string; ip: string } | null> {
      if (!log) return null;
      try {
        const line = (await readFile(log, 'utf8')).trim().split(String.fromCharCode(10)).at(-1) || '';
        const match = /^(\d+) trip_auth_failed (.+)$/.exec(line);
        if (!match || !isIP(match[2])) return null;
        return { at: new Date(Number(match[1]) * 1000).toISOString(), ip: match[2] };
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Trip Fail2Ban last event:', (error as Error).message); return null; }
    },
    async activity() {
      if (!directory) return [];
      const files = ['activity.jsonl.1', 'activity.jsonl'];
      const logs = await Promise.all(files.map(async name => {
        try { return await readFile(join(directory, 'bans', name), 'utf8'); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Trip Fail2Ban activity:', (error as Error).message); return ''; }
      }));
      return logs.flatMap(log => log.split(String.fromCharCode(10))).slice(-2000).flatMap(line => {
        let event: { id?: string; at?: string; action?: string; ip?: string; reason?: string };
        try { event = JSON.parse(line); } catch { return []; }
        if (!event || typeof event !== 'object' || !/^[a-f0-9]{32}$/.test(event.id || '') || !isIP(event.ip || '') ||
            !['ban', 'unban'].includes(event.action || '') || !Number.isFinite(Date.parse(event.at || ''))) return [];
        return [{ id: event.id, at: new Date(event.at!).toISOString(), action: event.action, ip: event.ip, reason: event.reason || '' }];
      }).slice(-200).reverse();
    },
    async blocked(ip: string): Promise<boolean> {
      const client = clientAddress(ip);
      if (!client || !directory) return false;
      try {
        const [expiry] = (await readFile(join(directory, 'bans', client), 'utf8')).trim().split(' ');
        return Number.isFinite(Number(expiry)) && Number(expiry) * 1000 > Date.now();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Trip Fail2Ban read:', (error as Error).message);
        return false;
      }
    },
    failure(ip: string) {
      const client = clientAddress(ip);
      if (!client || !log) return;
      try {
        mkdirSync(join(directory, 'log'), { recursive: true });
        if (statSync(log, { throwIfNoEntry: false })?.size >= 4 * 1024 * 1024) renameSync(log, log + '.1');
        appendFileSync(log, `${Math.floor(Date.now() / 1000)} trip_auth_failed ${client}${String.fromCharCode(10)}`, { mode: 0o644 });
      } catch (error) { console.warn('Trip Fail2Ban log:', (error as Error).message); }
    },
  };
}
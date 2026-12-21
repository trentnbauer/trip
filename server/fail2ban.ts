import { appendFileSync, renameSync, statSync } from 'node:fs';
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
        const { mkdirSync } = requireFs();
        mkdirSync(join(directory, 'log'), { recursive: true });
        if (statSync(log, { throwIfNoEntry: false })?.size >= 4 * 1024 * 1024) renameSync(log, log + '.1');
        appendFileSync(log, `${Math.floor(Date.now() / 1000)} trip_auth_failed ${client}\\n`, { mode: 0o644 });
      } catch (error) { console.warn('Trip Fail2Ban log:', (error as Error).message); }
    },
  };
}
function requireFs() {
  // Kept as a tiny wrapper so tests can exercise the failure writer without side effects at module load.
  return { mkdirSync: (globalThis as unknown as { __tripMkdirSync?: typeof import('node:fs').mkdirSync }).__tripMkdirSync };
}

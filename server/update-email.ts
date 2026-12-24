// Tells admins by email when a newer Trip is out: once per version, and at most once a day, because Trip can release several times a day.
import { updateEmail } from './emails.ts';
import type { Mailer } from './mailer.ts';
import type { ReleasesInfo } from './releases.ts';
import type { AppUser } from './trips/store.ts';
import type { SettingsStore } from './settings.ts';

/** Stored next to the settings: the version last emailed and when. */
const SENT = 'UPDATE_EMAIL_SENT';
// A little under a day, so an hourly check doesn't slip an hour later each day.
const DAY_MS = 23.5 * 60 * 60 * 1000;

const parts = (version: string) => /(\d+)\.(\d+)\.(\d+)/.exec(version)?.slice(1).map(Number);
export function isNewer(a: string, b: string): boolean {
  const x = parts(a), y = parts(b);
  if (!x || !y) return false;
  const at = x.findIndex((n, i) => n !== y[i]);
  return at >= 0 && x[at] > y[at];
}

/** Run from a timer, so it never throws. A failed send is tried again at the next check. */
export async function emailUpdate(o: { version: string; releases: (current: string) => Promise<ReleasesInfo>; mailer: Pick<Mailer, 'enabled' | 'send'>; store: SettingsStore & { listUsers(): AppUser[] }; on: () => boolean }, now = Date.now()): Promise<void> {
  try {
    if (!o.on() || !o.mailer.enabled()) return;
    const [sent, at] = (o.store.listAppSettings()[SENT] ?? '').split(' ');
    if (at && now - Date.parse(at) < DAY_MS) return;
    const newer = (await o.releases(o.version)).releases.filter(r => isNewer(r.name, o.version));
    const latest = newer[0]?.name.replace(/\s+/g, ''); // as it is saved
    if (!latest || latest === sent) return;
    const email = updateEmail({ version: newer[0].name.replace(/^v/, ''), current: o.version, changes: newer.flatMap(r => r.items), url: newer[0].url });
    const admins = o.store.listUsers().filter(u => u.role === 'admin' && u.email);
    const results = await Promise.allSettled(admins.map(u => o.mailer.send(u.email!, email)));
    if (results.some(r => r.status === 'fulfilled')) o.store.saveAppSettings({ [SENT]: `${latest} ${new Date(now).toISOString()}` });
  } catch (error) { console.warn('Trip update email:', error); }
}

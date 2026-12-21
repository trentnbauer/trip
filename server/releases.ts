// What's new: Trip's GitHub releases, ported from Garage. The server asks GitHub, so a browser behind a firewall still
// works and GitHub's rate limit is shared; the last good answer is kept to fall back on.
const URL = 'https://api.github.com/repos/trentnbauer/trip/releases?per_page=10';

export interface Release { name: string; date: string; url: string; items: string[] }
export interface ReleasesInfo { current: string; releases: Release[]; all: Release[]; source: 'github' | 'none' }
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** One line of GitHub's markdown as plain text: no "by @user in <link>", bare addresses, link syntax, backticks or bold marks. */
const plain = (line: string) => line
  .replace(/\s+by\s+@[\w-]+(\[bot\])?(\s+in\s+\S+)?/gi, '')
  .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  .replace(/https?:\/\/\S+/g, '')
  .replace(/`|\*\*/g, '') // not _ : names such as TRIP_VER keep theirs
  .replace(/\s+/g, ' ').trim();

/** Release notes as short bullets: the lines that start with - or *, else the first few lines. */
export function releaseItems(body: unknown): string[] {
  const lines = String(body || '').split(/\r?\n/).map(l => l.trim()).filter(l => l && !/^\**full changelog/i.test(l) && !/new contributors/i.test(l));
  const bullets = lines.filter(l => /^[-*]\s+/.test(l) && !/made their first contribution/i.test(l)).map(l => l.replace(/^[-*]\s+/, ''));
  return (bullets.length ? bullets : lines.filter(l => !l.startsWith('#'))).map(plain).filter(Boolean).slice(0, 12).map(l => l.slice(0, 200));
}

/** → (current version) → newer releases than the running one, and all recent ones. Never throws. */
export function createReleases(version: string, get: Fetch = fetch) {
  let cache: { at: number; list: Array<Release & { tag: string }> } | null = null;
  return async (current: string): Promise<ReleasesInfo> => {
    if (!cache || Date.now() - cache.at > 3_600_000) {
      try {
        const response = await get(URL, { headers: { accept: 'application/vnd.github+json', 'user-agent': `Trip/${version}` }, signal: AbortSignal.timeout(8000) });
        if (!response.ok) throw new Error(String(response.status));
        const body = await response.json();
        if (!Array.isArray(body)) throw new Error('not a list');
        const list = body.filter(d => d && !d.draft && !d.prerelease && /^https:\/\//.test(String(d.html_url)))
          .map(d => ({ name: String(d.name || d.tag_name).slice(0, 100), tag: String(d.tag_name), date: String(d.published_at || '').slice(0, 10), url: String(d.html_url), items: releaseItems(d.body) }));
        cache = { at: Date.now(), list };
      } catch {
        // shortcut: the last good answer is kept in memory only, so a restart while GitHub is down shows none.
        cache = { at: Date.now() - 3_000_000, list: cache?.list || [] }; // try again in about 10 minutes
      }
    }
    const strip = ({ tag: _tag, ...release }: Release & { tag: string }): Release => release;
    const now = current.replace(/^v/, ''), index = cache.list.findIndex(r => r.tag.replace(/^v/, '') === now);
    const newer = current === 'dev' ? [] : index >= 0 ? cache.list.slice(0, index) : cache.list.slice(0, 3); // a version GitHub doesn't list: the latest few
    return { current, releases: newer.map(strip), all: cache.list.map(strip), source: cache.list.length ? 'github' : 'none' };
  };
}

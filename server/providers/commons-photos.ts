import type { Coordinates } from '../trips/model.ts';
import type { PhotosProvider, PlacePhoto, ProviderResponse } from './contracts.ts';
import { requestProvider, type ProviderRequestOptions } from './request.ts';
import { ProviderResponseCache, type ProviderResponseCacheOptions } from './response-cache.ts';
import type { SavedChecks } from './saved-checks.ts';

const ENDPOINT = 'https://commons.wikimedia.org/w/api.php';
const MAX_PHOTOS = 3;
// Wikimedia allows 200 requests a minute to an app that says what it is and where to reach its makers, and 10 to any other.
// An admin may type only a name, so Trip's own name and address go in front of it.
const APP = `Trip/${process.env.APP_VERSION || 'dev'} (https://github.com/trentnbauer/trip; `;
const defaultSleep = (milliseconds: number) => new Promise<void>(resolve => setTimeout(resolve, milliseconds));
const record = (value: unknown): Record<string, any> => value && typeof value === 'object' ? value as Record<string, any> : {};

/** Commons gives credits as HTML; only their words are kept. */
function plainText(value: unknown): string {
  const named: Record<string, string> = { amp: '&', quot: '"', lt: '<', gt: '>', nbsp: ' ' };
  return typeof value !== 'string' ? '' : value.replace(/<[^>]*>/g, ' ')
    .replace(/&(?:#(\d{1,6})|(amp|quot|lt|gt|nbsp));/g, (_, code, name) => name ? named[name] : String.fromCodePoint(Number(code)))
    .replace(/\s+/g, ' ').trim().slice(0, 120);
}
/** The address when it is a Wikimedia one over https, since the page loads and links to it. */
function wikimediaUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  return url.protocol === 'https:' && url.hostname.endsWith('.wikimedia.org') ? url.href : undefined;
}

/** Photos in a Commons answer, best first. A photo without a licence to show is left out. */
export function parseCommonsPhotos(payload: unknown, name: string): PlacePhoto[] {
  const pages = record(record(payload).query).pages;
  const wanted = name.toLocaleLowerCase();
  const found = (Array.isArray(pages) ? pages : []).map(record).sort((a, b) => a.index - b.index).flatMap((page): PlacePhoto[] => {
    const info = record(Array.isArray(page.imageinfo) ? page.imageinfo[0] : undefined), meta = record(info.extmetadata);
    const thumbUrl = wikimediaUrl(info.thumburl), pageUrl = wikimediaUrl(info.descriptionurl);
    const license = plainText(record(meta.LicenseShortName).value), author = plainText(record(meta.Artist).value);
    if (!thumbUrl || !pageUrl || !license) return [];
    return [{ thumbUrl, pageUrl, title: String(page.title).replace(/^File:|\.\w+$/g, ''), ...(author ? { author } : {}), license }];
  });
  // Descriptions mention places that aren't in the picture (a car show at Hanging Rock), so photos titled after the place win,
  // those whose title starts with it first.
  const titled = found.filter(photo => photo.title.toLocaleLowerCase().includes(wanted));
  const first = (photo: PlacePhoto) => Number(photo.title.toLocaleLowerCase().startsWith(wanted));
  return (titled.length ? titled.sort((a, b) => first(b) - first(a)) : found).slice(0, MAX_PHOTOS);
}

/** Free photos of a place from Wikimedia Commons. Needs no key, only a User-Agent that says who is asking. */
export class CommonsPhotosProvider implements PhotosProvider {
  private readonly userAgent: string;
  private readonly requestOptions: ProviderRequestOptions;
  private readonly cache: ProviderResponseCache<PlacePhoto[]>;
  /** saved: where answers are kept across restarts. In memory without it. */
  constructor(options: { userAgent: string; request?: ProviderRequestOptions; saved?: SavedChecks }) {
    this.cache = new ProviderResponseCache({ ttlMs: 30 * 24 * 60 * 60_000, cache: options.saved as ProviderResponseCacheOptions<PlacePhoto[]>['cache'] });
    this.userAgent = APP + options.userAgent + ')';
    // Asked to slow down, wait as long as it says, or 5 seconds when it doesn't. Asking again sooner keeps it refusing.
    this.requestOptions = { baseDelayMs: 5000, maxDelayMs: 20_000, ...options.request };
  }
  async photos(name: string, at: Coordinates): Promise<ProviderResponse<PlacePhoto[]>> {
    // Quotes and backslashes would end the phrase early and turn the rest of the name into search commands.
    const phrase = name.replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim();
    const near = at.latitude.toFixed(3) + ',' + at.longitude.toFixed(3);
    return this.cache.getOrLoad('commons', 'photos', { phrase, near }, async () => {
      const url = new URL(ENDPOINT);
      url.search = new URLSearchParams({
        action: 'query', format: 'json', formatversion: '2',
        generator: 'search', gsrnamespace: '6', gsrlimit: '20', gsrsearch: `"${phrase}" filetype:bitmap nearcoord:5km,${near}`,
        // Commons only serves a few widths; 330 is one of them.
        prop: 'imageinfo', iiprop: 'url|extmetadata', iiurlwidth: '330', iiextmetadatafilter: 'Artist|LicenseShortName',
      }).toString();
      for (let attempt = 1; ; attempt++) {
        const response = await requestProvider(url, { headers: { 'user-agent': this.userAgent, accept: 'application/json' } }, this.requestOptions);
        if (!response.ok) throw new Error(`Wikimedia Commons request failed (HTTP ${response.status}).`);
        let payload: unknown;
        try { payload = await response.json(); } catch { throw new Error('Wikimedia Commons returned invalid JSON.'); }
        // Commons answers HTTP 200 with an error inside, most often "Search is currently too busy".
        const code = record(record(payload).error).code;
        if (!code) return { data: parseCommonsPhotos(payload, phrase), metadata: { provider: 'wikimedia-commons', retrievedAt: new Date().toISOString(), attribution: 'Photos from Wikimedia Commons' } };
        if (attempt === 3) throw new Error(`Wikimedia Commons answered with an error (${String(code).slice(0, 100)}).`);
        await (this.requestOptions.sleep ?? defaultSleep)(attempt * 1000);
      }
    });
  }
}

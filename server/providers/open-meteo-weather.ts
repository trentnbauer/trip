import type { Coordinates } from '../trips/model.ts';
import type { DayWeather, ProviderResponse, WeatherProvider } from './contracts.ts';
import { requestProvider, type ProviderRequestOptions } from './request.ts';
import { createProviderEndpointScope, ProviderResponseCache } from './response-cache.ts';

export interface OpenMeteoWeatherProviderOptions {
  /** Base URL of an Open-Meteo-compatible service, such as https://api.open-meteo.com. */
  baseUrl: string;
  request?: ProviderRequestOptions;
  now?: () => Date;
  responseCache?: ProviderResponseCache<DayWeather | null>;
}
/** Open-Meteo forecasts about 16 days ahead and keeps a few months behind. */
const DAYS_AHEAD = 15, DAYS_BEHIND = 60, DAY_MS = 86_400_000;
const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : undefined;

/** Reads one day out of an Open-Meteo `daily` block. Anything missing or odd is left out rather than guessed. */
export function parseDaily(payload: unknown, date: string): DayWeather | null {
  const daily = payload && typeof payload === 'object' ? (payload as { daily?: Record<string, unknown> }).daily : undefined;
  if (!daily || !Array.isArray(daily.time)) return null;
  const i = daily.time.indexOf(date);
  if (i < 0) return null;
  const at = (key: string) => Array.isArray(daily[key]) ? num((daily[key] as unknown[])[i]) : undefined;
  const code = at('weather_code'), maxC = at('temperature_2m_max'), minC = at('temperature_2m_min');
  if (code === undefined || !Number.isInteger(code) || code < 0 || code > 99) return null;
  const rainChance = at('precipitation_probability_max'), rainMm = at('precipitation_sum'), windKmh = at('wind_speed_10m_max');
  return {
    date, code,
    ...(maxC !== undefined ? { maxC } : {}), ...(minC !== undefined ? { minC } : {}),
    ...(rainChance !== undefined && rainChance >= 0 && rainChance <= 100 ? { rainChance } : {}),
    ...(rainMm !== undefined && rainMm >= 0 ? { rainMm } : {}),
    ...(windKmh !== undefined && windKmh >= 0 ? { windKmh } : {}),
  };
}

export class OpenMeteoWeatherProvider implements WeatherProvider {
  private readonly baseUrl: URL;
  private readonly requestOptions: ProviderRequestOptions;
  private readonly now: () => Date;
  private readonly cache: ProviderResponseCache<DayWeather | null>;
  constructor(options: OpenMeteoWeatherProviderOptions) {
    if (!options || typeof options.baseUrl !== 'string' || !options.baseUrl.trim()) throw new TypeError('A weather base URL is required.');
    this.baseUrl = new URL(options.baseUrl);
    if (this.baseUrl.protocol !== 'http:' && this.baseUrl.protocol !== 'https:') throw new TypeError('Weather base URLs must use HTTP or HTTPS.');
    this.baseUrl.pathname = this.baseUrl.pathname.replace(/\/+$/, '') + '/';
    this.requestOptions = options.request ?? {};
    this.now = options.now ?? (() => new Date());
    // Forecasts change through the day: an hour is fresh enough for planning.
    this.cache = options.responseCache ?? new ProviderResponseCache({ ttlMs: 60 * 60_000 });
  }
  async forecast(at: Coordinates, date: string): Promise<ProviderResponse<DayWeather | null>> {
    const retrievedAt = this.now().toISOString();
    const meta = { provider: 'open-meteo', retrievedAt, attribution: 'Weather data by Open-Meteo.com' };
    const offset = Math.round((Date.parse(date + 'T00:00:00Z') - Date.parse(retrievedAt.slice(0, 10) + 'T00:00:00Z')) / DAY_MS);
    if (!(offset <= DAYS_AHEAD && offset >= -DAYS_BEHIND)) return { data: null, metadata: meta };
    // Rounded to about 1 km so nearby stops share a cached answer.
    const latitude = Math.round(at.latitude * 100) / 100, longitude = Math.round(at.longitude * 100) / 100;
    return this.cache.getOrLoad('open-meteo:' + createProviderEndpointScope(this.baseUrl), 'forecast', { latitude, longitude, date }, async () => {
      const url = new URL('v1/forecast', this.baseUrl);
      url.searchParams.set('latitude', String(latitude));
      url.searchParams.set('longitude', String(longitude));
      url.searchParams.set('daily', 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max');
      url.searchParams.set('timezone', 'auto');
      url.searchParams.set('start_date', date);
      url.searchParams.set('end_date', date);
      const response = await requestProvider(url, {}, this.requestOptions);
      if (!response.ok) throw new Error(`Weather request failed (HTTP ${response.status}).`);
      let payload: unknown;
      try { payload = await response.json(); } catch { throw new Error('The weather service returned invalid JSON.'); }
      return { data: parseDaily(payload, date), metadata: meta };
    });
  }
}

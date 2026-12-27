import { NominatimGeocodingProvider } from './nominatim-geocoding.ts';
import { OverpassPlacesProvider, ROUTE_CHECK_TTL_MS } from './overpass-places.ts';
import { OsrmRoutingProvider } from './osrm-routing.ts';
import { ValhallaRoutingProvider } from './valhalla-routing.ts';
import { OpenAICompatibleItineraryProvider } from './openai-compatible.ts';
import { aiLogFetch, aiLogFile, writeAiLog } from './ai-log.ts';
import { envBool } from '../env.ts';
import { OpenMeteoWeatherProvider } from './open-meteo-weather.ts';
import type { ProviderApiOptions } from './api.ts';
import { ProviderResponseCache, type ProviderResponseCacheOptions } from './response-cache.ts';
import type { SavedChecks } from './saved-checks.ts';
import type { RoutingProvider } from './contracts.ts';

export type ProviderEnvironment = Record<string, string | undefined>;

/** What the variables of the AI services after the first begin with, in the order they are asked. */
export const OTHER_AIS = ['AI_BACKUP', 'AI_3', 'AI_4', 'AI_5'] as const;

/** Map servers can be listed several to a setting, separated by commas or new lines, and are tried in that order. */
export const splitServers = (value: string | undefined): string[] => (value ?? '').split(/[\s,]+/).filter(Boolean);

/**
 * One provider that asks each server in turn and answers with the first that works, so a busy or
 * unreachable server doesn't turn the feature off. Only the last server's error reaches the caller.
 */
export function firstThatAnswers<T extends object>(providers: T[]): T {
  if (providers.length === 1) return providers[0];
  return new Proxy(providers[0], {
    get(target, prop) {
      if (typeof (target as any)[prop] !== 'function') return (target as any)[prop];
      return async (...args: unknown[]) => {
        let last: unknown;
        for (const provider of providers) {
          try { return await (provider as any)[prop](...args); } catch (error) { last = error; }
        }
        throw last;
      };
    },
  });
}

function value(env: ProviderEnvironment, key: string): string | undefined {
  const result = env[key]?.trim();
  return result || undefined;
}

/**
 * Builds only the providers explicitly configured by environment variables.
 * No public service endpoint is selected automatically.
 */
export function createProvidersFromEnv(env: ProviderEnvironment = process.env, saved?: SavedChecks): ProviderApiOptions {
  const nominatim = splitServers(env.NOMINATIM_BASE_URL), overpass = splitServers(env.OVERPASS_ENDPOINT), osrm = splitServers(env.OSRM_BASE_URL), valhalla = splitServers(env.VALHALLA_BASE_URL), weather = splitServers(env.WEATHER_BASE_URL);
  const aiBaseUrl = value(env, 'AI_BASE_URL');
  const aiModel = value(env, 'AI_MODEL');
  const aiApiKey = value(env, 'AI_API_KEY');
  const aiProviderName = value(env, 'AI_PROVIDER_NAME');
  // Each is left out until it has both, so that one being filled in never turns the others off.
  const otherAis = OTHER_AIS.flatMap(name => {
    const baseUrl = value(env, name + '_BASE_URL'), model = value(env, name + '_MODEL'), apiKey = value(env, name + '_API_KEY');
    return baseUrl && model ? [{ baseUrl, model, ...(apiKey ? { apiKey } : {}), always: value(env, name + '_MODE')?.toLowerCase() === 'always' }] : [];
  });
  const userAgent = value(env, 'PROVIDER_USER_AGENT');

  if ((nominatim.length || overpass.length) && !userAgent) {
    throw new Error('PROVIDER_USER_AGENT is required when Nominatim or Overpass is configured.');
  }
  if (!!aiBaseUrl !== !!aiModel) {
    throw new Error('AI_BASE_URL and AI_MODEL must be configured together.');
  }
  if (aiApiKey && !aiBaseUrl) {
    throw new Error('AI_API_KEY cannot be configured without AI_BASE_URL and AI_MODEL.');
  }

  // Other routes keeps its answer as long as the unsealed road checks on it, so opening it again asks no server.
  const alternatives = saved && { alternativesResponseCache: new ProviderResponseCache<any>({ ttlMs: ROUTE_CHECK_TTL_MS, cache: saved as ProviderResponseCacheOptions<any>['cache'] }) };

  return {
    ...(nominatim.length ? { geocoding: firstThatAnswers(nominatim.map(baseUrl => new NominatimGeocodingProvider({ baseUrl, userAgent: userAgent! }))) } : {}),
    ...(overpass.length ? { places: firstThatAnswers(overpass.map((endpoint, i) => new OverpassPlacesProvider({ endpoint, userAgent: userAgent!, hasFallback: i < overpass.length - 1, saved }))) } : {}),
    // Valhalla first: it can leave out unpaved roads, which OSRM can't. OSRM servers are next if it doesn't answer.
    ...(valhalla.length || osrm.length ? { routing: firstThatAnswers<RoutingProvider>([
      ...valhalla.map(baseUrl => new ValhallaRoutingProvider({ baseUrl, ...alternatives })), ...osrm.map(baseUrl => new OsrmRoutingProvider({ baseUrl, ...alternatives }))]) } : {}),
    ...(weather.length ? { weather: firstThatAnswers(weather.map(baseUrl => new OpenMeteoWeatherProvider({ baseUrl }))) } : {}),
    ...(aiBaseUrl && aiModel ? {
      itinerary: new OpenAICompatibleItineraryProvider({
        baseUrl: aiBaseUrl,
        model: aiModel,
        ...(aiApiKey ? { apiKey: aiApiKey } : {}),
        others: otherAis,
        ...(aiProviderName ? { providerName: aiProviderName } : {}),
        ...(envBool(env.AI_LOG) ? { fetchImpl: aiLogFetch(aiLogFile(env)) } : {}),
      }),
      ...(envBool(env.AI_LOG) ? { aiLog: entry => writeAiLog(aiLogFile(env), entry) } : {}),
    } : {}),
  };
}

import { NominatimGeocodingProvider } from './nominatim-geocoding.ts';
import { OverpassPlacesProvider } from './overpass-places.ts';
import { OsrmRoutingProvider } from './osrm-routing.ts';
import { OpenAICompatibleItineraryProvider } from './openai-compatible.ts';
import type { ProviderApiOptions } from './api.ts';

export type ProviderEnvironment = Record<string, string | undefined>;

function value(env: ProviderEnvironment, key: string): string | undefined {
  const result = env[key]?.trim();
  return result || undefined;
}

/**
 * Builds only the providers explicitly configured by environment variables.
 * No public service endpoint is selected automatically.
 */
export function createProvidersFromEnv(env: ProviderEnvironment = process.env): ProviderApiOptions {
  const nominatimBaseUrl = value(env, 'NOMINATIM_BASE_URL');
  const overpassEndpoint = value(env, 'OVERPASS_ENDPOINT');
  const osrmBaseUrl = value(env, 'OSRM_BASE_URL');
  const aiBaseUrl = value(env, 'AI_BASE_URL');
  const aiModel = value(env, 'AI_MODEL');
  const aiApiKey = value(env, 'AI_API_KEY');
  const aiProviderName = value(env, 'AI_PROVIDER_NAME');
  const userAgent = value(env, 'PROVIDER_USER_AGENT');

  if ((nominatimBaseUrl || overpassEndpoint) && !userAgent) {
    throw new Error('PROVIDER_USER_AGENT is required when Nominatim or Overpass is configured.');
  }
  if (!!aiBaseUrl !== !!aiModel) {
    throw new Error('AI_BASE_URL and AI_MODEL must be configured together.');
  }
  if (aiApiKey && !aiBaseUrl) {
    throw new Error('AI_API_KEY cannot be configured without AI_BASE_URL and AI_MODEL.');
  }

  return {
    ...(nominatimBaseUrl ? { geocoding: new NominatimGeocodingProvider({ baseUrl: nominatimBaseUrl, userAgent: userAgent! }) } : {}),
    ...(overpassEndpoint ? { places: new OverpassPlacesProvider({ endpoint: overpassEndpoint, userAgent: userAgent! }) } : {}),
    ...(osrmBaseUrl ? { routing: new OsrmRoutingProvider({ baseUrl: osrmBaseUrl }) } : {}),
    ...(aiBaseUrl && aiModel ? {
      itinerary: new OpenAICompatibleItineraryProvider({
        baseUrl: aiBaseUrl,
        model: aiModel,
        ...(aiApiKey ? { apiKey: aiApiKey } : {}),
        ...(aiProviderName ? { providerName: aiProviderName } : {}),
      }),
    } : {}),
  };
}

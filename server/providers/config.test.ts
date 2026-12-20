import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createProvidersFromEnv } from './config.ts';
import { NominatimGeocodingProvider } from './nominatim-geocoding.ts';
import { OverpassPlacesProvider } from './overpass-places.ts';
import { OsrmRoutingProvider } from './osrm-routing.ts';
import { OpenAICompatibleItineraryProvider } from './openai-compatible.ts';

test('does not select any external provider when no provider environment is configured', () => {
  assert.deepEqual(createProvidersFromEnv({}), {});
});

test('constructs only the explicitly configured provider adapters', () => {
  const providers = createProvidersFromEnv({
    PROVIDER_USER_AGENT: 'trip-test/1.0 (ops@example.invalid)',
    NOMINATIM_BASE_URL: 'https://geo.example.invalid/',
    OVERPASS_ENDPOINT: 'https://places.example.invalid/api/interpreter',
    OSRM_BASE_URL: 'https://routes.example.invalid/',
    AI_BASE_URL: 'http://llm.example.invalid/v1',
    AI_MODEL: 'local-model',
    AI_API_KEY: 'test-secret',
    AI_PROVIDER_NAME: 'test-llm',
  });
  assert.ok(providers.geocoding instanceof NominatimGeocodingProvider);
  assert.ok(providers.places instanceof OverpassPlacesProvider);
  assert.ok(providers.routing instanceof OsrmRoutingProvider);
  assert.ok(providers.itinerary instanceof OpenAICompatibleItineraryProvider);
});

test('requires a descriptive User-Agent for Nominatim and Overpass', () => {
  assert.throws(() => createProvidersFromEnv({ NOMINATIM_BASE_URL: 'https://geo.example.invalid/' }), /PROVIDER_USER_AGENT is required/);
  assert.throws(() => createProvidersFromEnv({ OVERPASS_ENDPOINT: 'https://places.example.invalid/api/interpreter' }), /PROVIDER_USER_AGENT is required/);
});

test('requires AI base URL and model together and does not accept an orphan API key', () => {
  assert.throws(() => createProvidersFromEnv({ AI_BASE_URL: 'https://llm.example.invalid/v1' }), /AI_BASE_URL and AI_MODEL/);
  assert.throws(() => createProvidersFromEnv({ AI_MODEL: 'model' }), /AI_BASE_URL and AI_MODEL/);
  assert.throws(() => createProvidersFromEnv({ AI_API_KEY: 'secret' }), /AI_API_KEY cannot be configured/);
});

test('rejects malformed provider endpoint URLs during startup configuration', () => {
  assert.throws(() => createProvidersFromEnv({ OSRM_BASE_URL: 'file:///etc/passwd' }), /HTTP or HTTPS/);
});

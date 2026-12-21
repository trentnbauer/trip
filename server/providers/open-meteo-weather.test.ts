import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OpenMeteoWeatherProvider, parseDaily } from './open-meteo-weather.ts';

const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
const now = () => new Date('2026-12-21T03:00:00.000Z');
const daily = {
  time: ['2026-12-23'], weather_code: [61], temperature_2m_max: [24.5], temperature_2m_min: [13.1],
  precipitation_probability_max: [70], precipitation_sum: [4.2], wind_speed_10m_max: [31],
};

test('asks Open-Meteo for one day at the place and reads it', async () => {
  let requested: URL | undefined;
  const provider = new OpenMeteoWeatherProvider({ baseUrl: 'https://weather.example/', now, request: { maxRetries: 0, fetchImpl: async input => { requested = new URL(String(input)); return json({ daily }); } } });
  const result = await provider.forecast({ latitude: -38.123456, longitude: 144.654321 }, '2026-12-23');
  assert.equal(requested?.pathname, '/v1/forecast');
  assert.equal(requested?.searchParams.get('latitude'), '-38.12');
  assert.equal(requested?.searchParams.get('start_date'), '2026-12-23');
  assert.equal(requested?.searchParams.get('end_date'), '2026-12-23');
  assert.equal(requested?.searchParams.get('timezone'), 'auto');
  assert.deepEqual(result.data, { date: '2026-12-23', code: 61, maxC: 24.5, minC: 13.1, rainChance: 70, rainMm: 4.2, windKmh: 31 });
  assert.equal(result.metadata.attribution, 'Weather data by Open-Meteo.com');
});

test('days outside the forecast range answer null without a request', async () => {
  let calls = 0;
  const provider = new OpenMeteoWeatherProvider({ baseUrl: 'https://weather.example', now, request: { maxRetries: 0, fetchImpl: async () => { calls++; return json({ daily }); } } });
  assert.equal((await provider.forecast({ latitude: 0, longitude: 0 }, '2027-02-01')).data, null);
  assert.equal((await provider.forecast({ latitude: 0, longitude: 0 }, '2026-01-01')).data, null);
  assert.equal(calls, 0);
});

test('a failing service is an error, not an empty forecast', async () => {
  const provider = new OpenMeteoWeatherProvider({ baseUrl: 'https://weather.example', now, request: { maxRetries: 0, fetchImpl: async () => json({ error: true }, 400) } });
  await assert.rejects(provider.forecast({ latitude: 0, longitude: 0 }, '2026-12-22'), /HTTP 400/);
});

test('odd or missing values are left out', () => {
  assert.equal(parseDaily({}, '2026-12-23'), null);
  assert.equal(parseDaily({ daily: { ...daily, weather_code: ['rain'] } }, '2026-12-23'), null);
  assert.equal(parseDaily({ daily }, '2026-12-24'), null);
  assert.deepEqual(parseDaily({ daily: { time: ['2026-12-23'], weather_code: [0], precipitation_probability_max: [180] } }, '2026-12-23'), { date: '2026-12-23', code: 0 });
});

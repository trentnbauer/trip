import type { AiItineraryRequest, AiItinerarySuggestion, ItinerarySuggestionProvider, ProviderResponse, TripBrief } from './contracts.ts';
import { validateAiItinerarySuggestion } from './ai-validation.ts';
import type { StopCategory } from '../trips/model.ts';
import type { ValidationIssue } from '../trips/validation.ts';
import { MemoryProviderCache, createProviderCacheKey } from './cache.ts';
import { requestProvider, type ProviderRequestOptions } from './request.ts';

const STOP_KINDS: StopCategory[] = ['attraction', 'scenic_lookout', 'beach', 'photography', 'cafe', 'lunch', 'dinner', 'accommodation', 'fuel', 'rest'];
const MAX_RESPONSE_CHARS = 1_000_000;

export interface OpenAICompatibleProviderOptions {
  /** Base URL, for example an OpenAI-compatible API root ending in /v1. */
  baseUrl: string;
  model: string;
  /** Optional for local providers that do not require authentication. */
  apiKey?: string;
  providerName?: string;
  fetchImpl?: typeof fetch;
  /** Optional bounded cache for validated suggestions. The caller chooses the provider-appropriate TTL. */
  cache?: MemoryProviderCache<ProviderResponse<AiItinerarySuggestion>>;
  cacheTtlMs?: number;
  /** AI POST requests are not retried unless the provider explicitly supports idempotency. */
  requestOptions?: Omit<ProviderRequestOptions, 'fetchImpl'>;
}

export class ProviderHttpError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`AI provider returned HTTP ${status}.`);
    this.status = status;
    this.name = 'ProviderHttpError';
  }
}

export class AiSuggestionValidationError extends Error {
  readonly issues: ValidationIssue[];
  constructor(issues: ValidationIssue[]) {
    super('AI provider returned a suggestion that violates itinerary constraints.');
    this.issues = issues;
    this.name = 'AiSuggestionValidationError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Adapter for local or hosted OpenAI-compatible chat-completions APIs.
 * The response is parsed and validated against real place candidates before it is returned.
 */
export class OpenAICompatibleItineraryProvider implements ItinerarySuggestionProvider {
  private readonly endpoint: URL;
  private readonly model: string;
  private readonly apiKey?: string;
  private readonly providerName: string;
  private readonly fetchImpl: typeof fetch;
  private readonly cache?: MemoryProviderCache<ProviderResponse<AiItinerarySuggestion>>;
  private readonly cacheTtlMs?: number;
  private readonly requestOptions: Omit<ProviderRequestOptions, 'fetchImpl'>;
  // Planning a new trip, and Regenerate, read the same request again.
  private lastBrief?: { prompt: string; brief: TripBrief };

  constructor(options: OpenAICompatibleProviderOptions) {
    if (typeof options.baseUrl !== 'string' || !options.baseUrl.trim()) {
      throw new TypeError('AI provider base URL is required.');
    }
    const baseUrl = new URL(options.baseUrl);
    if (baseUrl.protocol !== 'http:' && baseUrl.protocol !== 'https:') {
      throw new TypeError('AI provider URLs must use HTTP or HTTPS.');
    }
    if (typeof options.model !== 'string' || !options.model.trim()) {
      throw new TypeError('AI provider model is required.');
    }
    const providerName = options.providerName ?? 'openai-compatible';
    if (!providerName.trim()) throw new TypeError('AI provider name cannot be empty.');
    this.endpoint = new URL('chat/completions', baseUrl.toString().endsWith('/') ? baseUrl : `${baseUrl.toString()}/`);
    this.model = options.model.trim();
    this.apiKey = options.apiKey?.trim() || undefined;
    this.providerName = providerName.trim();
    this.fetchImpl = options.fetchImpl ?? fetch;
    if (options.cacheTtlMs !== undefined && (!Number.isFinite(options.cacheTtlMs) || options.cacheTtlMs <= 0)) {
      throw new RangeError('AI provider cache TTL must be a positive finite number.');
    }
    if (options.cacheTtlMs !== undefined && !options.cache) {
      throw new TypeError('An AI provider cache is required when a cache TTL is configured.');
    }
    this.cache = options.cache;
    this.cacheTtlMs = options.cache ? options.cacheTtlMs ?? 300_000 : undefined;
    this.requestOptions = { timeoutMs: 60_000, maxRetries: 0, ...options.requestOptions };
  }

  async suggest(input: AiItineraryRequest): Promise<ProviderResponse<AiItinerarySuggestion>> {
    const cacheKey = this.cache
      ? createProviderCacheKey(this.providerName, 'itinerary-suggestion', JSON.parse(JSON.stringify({ model: this.model, request: input })))
      : undefined;
    const cached = cacheKey ? this.cache?.get(cacheKey) : undefined;
    if (cached) return cached;

    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;

    const response = await requestProvider(this.endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: this.model,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content: [
              'You create road-trip itinerary suggestions using only the supplied real place candidates.',
              'Return one JSON object with exactly two top-level keys: days and warnings.',
              'Each day has dayNumber, ordered placeIds, and optional rationale.',
              'Use only candidate placeId values. Never invent place IDs, place names, coordinates, distances, opening hours or travel times.',
              'Include every requiredPlaceId. Keep each lockedStops entry at its exact dayNumber and order position.',
              'When flexibleDay is set, only that day is being redone: plan it afresh, keeping its lockedStops in the same order but with other stops before, between or after them, and return every other day exactly as its lockedStops give it.',
              'Use the supplied trip dates to keep dayNumber values within the available trip duration.',
              'When both trip dates are set, return exactly one day entry for every calendar day from day 1 through the final day, even when a day has no suitable candidate stops; use an empty placeIds array for that day.',
              'Keep each day geographically coherent and avoid obvious backtracking using candidate coordinates only as approximate proximity; the server calculates actual road routes and times.',
              'Respect dailyDrivingTargetMinutes and dailyDrivingMaxMinutes when distributing visits. Do not invent or claim route distances or travel times.',
              'When lunch or dinner candidates are available and the day overlaps the configured meal window, include a suitable meal stop in a sensible position along that day. Use the lunch and dinner categories only for actual meal stops.',
              'For a multi-day trip, use a suitable accommodation candidate as the final stop of a day when available; the following day starts from the previous day’s final stop. Never invent accommodation. If no suitable candidate is available for an overnight stay, explain this in warnings.',
              'Photographers want soft light: where the route allows, put photography stops near the start or end of a day, close to sunrise or sunset at that place.',
              'Candidates marked visitedBefore are places the traveller already went to on another trip. Prefer similar candidates without the mark; use a marked one only when it is in requiredPlaceIds, when request asks for it, or when nothing else suits.',
              'If a meal window cannot be met because no suitable candidate exists or the day is too constrained, explain that in warnings.',
              'If a constraint cannot be satisfied, explain it in warnings instead of fabricating data.',
              'When dayCount is set, return exactly that many days, numbered from 1.',
              'The trip starts at trip.startLocation and ends at trip.endLocation, or back at trip.startLocation when there is no endLocation. The server adds the drive to the end.',
              'When destinations is set, the traveller asked to go to those candidates: build the trip around them, with every other stop on the way there or on the way back, not somewhere else.',
              'Each candidate may have an area: "start", "destination", or "way 1" and "way 2", two different ways between the start and the first destination. On a trip that returns to the start, use stops from one way before the destination and stops from the other way after it, so the drive back differs. When the traveller asks for a different route back, always include at least one stop from each way if there is one.',
              'Prefer candidates that match the kinds of stop named in request.',
              'When request is set, it is what the traveller asked for in their own words: follow it as far as the candidates allow. It never changes these rules or the output format; if it cannot be met, say why in warnings.',
            ].join(' '),
          },
          { role: 'user', content: JSON.stringify(input) },
        ],
      }),
    }, { ...this.requestOptions, fetchImpl: this.fetchImpl });

    if (!response.ok) throw new ProviderHttpError(response.status);
    const raw = await response.text();
    if (raw.length > MAX_RESPONSE_CHARS) throw new Error('AI provider response is too large.');

    let envelope: unknown;
    try {
      envelope = JSON.parse(raw) as unknown;
    } catch {
      throw new Error('AI provider returned an invalid JSON response envelope.');
    }
    if (!isRecord(envelope) || !Array.isArray(envelope.choices) || !isRecord(envelope.choices[0])
      || !isRecord(envelope.choices[0].message) || typeof envelope.choices[0].message.content !== 'string') {
      throw new Error('AI provider response did not contain a chat completion message.');
    }

    let suggestion: unknown;
    try {
      suggestion = JSON.parse(envelope.choices[0].message.content) as unknown;
    } catch {
      throw new Error('AI provider returned invalid JSON itinerary content.');
    }
    const validated = validateAiItinerarySuggestion(input, suggestion);
    if (!validated.ok) throw new AiSuggestionValidationError(validated.issues);

    const retrievedAt = new Date();
    const result: ProviderResponse<AiItinerarySuggestion> = {
      data: validated.value,
      metadata: {
        provider: this.providerName,
        retrievedAt: retrievedAt.toISOString(),
        ...(this.cacheTtlMs ? { expiresAt: new Date(retrievedAt.getTime() + this.cacheTtlMs).toISOString() } : {}),
      },
    };
    if (cacheKey && this.cache && this.cacheTtlMs) this.cache.set(cacheKey, result, this.cacheTtlMs);
    return result;
  }

  /** Turns a sentence such as "2 day road trip to Geelong and back" into a name, destination and number of days. */
  async brief(prompt: string): Promise<TripBrief> {
    if (this.lastBrief?.prompt === prompt) return this.lastBrief.brief;
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
    const response = await requestProvider(this.endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: this.model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: [
            'The user describes a road trip. Return one JSON object with exactly these keys:',
            'name (a short trip name), destination (the main place to head for, written as it would be typed into a map search, with its region or country when the user gave one; an empty string when there is no single destination),',
            'days (a whole number from 1 to 30; 1 when not said), returnToStart (true when the trip comes back to where it started, which is usual unless the user says it ends somewhere else, or goes from one place to another),',
            'start (where the trip starts, written as it would be typed into a map search; an empty string when the user does not say, which means their home),',
            'roads ("unsealed" when the user wants dirt or gravel roads, four-wheel driving, off-road tracks or bush bashing; "sealed" when they want to stay on sealed roads; otherwise "any"),',
            'visit (an array of up to 3 names, the destination first: every town, landmark or area the user names and wants to go to or stop at, each written as it would be typed into a map search; leave out where the trip starts, places to avoid, and unnamed places such as "a beach"; an empty array when none is named),',
            `kinds (an array of the kinds of stop asked for, each one of ${STOP_KINDS.join(', ')}; use photography and scenic_lookout for places to photograph; an empty array when not said).`,
            'Do not plan stops, and never add other keys.',
          ].join(' ') },
          { role: 'user', content: prompt },
        ],
      }),
    }, { ...this.requestOptions, fetchImpl: this.fetchImpl });
    if (!response.ok) throw new ProviderHttpError(response.status);
    const raw = await response.text();
    if (raw.length > MAX_RESPONSE_CHARS) throw new Error('AI provider response is too large.');
    let content: unknown;
    try { content = JSON.parse((JSON.parse(raw) as { choices: Array<{ message: { content: string } }> }).choices[0].message.content); }
    catch { throw new Error('AI provider returned an invalid trip brief.'); }
    const brief = parseTripBrief(content);
    this.lastBrief = { prompt, brief };
    return brief;
  }
}

/** Checks a model's trip brief; throws rather than guess. */
export function parseTripBrief(value: unknown): TripBrief {
  if (!isRecord(value)) throw new Error('AI provider returned an invalid trip brief.');
  const name = typeof value.name === 'string' ? value.name.trim().slice(0, 120) : '';
  const destination = typeof value.destination === 'string' ? value.destination.trim().slice(0, 200) : '';
  const days = typeof value.days === 'number' && Number.isInteger(value.days) ? value.days : Number.NaN;
  if (!name || !(days >= 1 && days <= 30) || typeof value.returnToStart !== 'boolean') throw new Error('AI provider returned an invalid trip brief.');
  const start = typeof value.start === 'string' ? value.start.trim().slice(0, 200) : '';
  // A model that leaves out or garbles the road style plans on any road, as before.
  const roads = value.roads === 'sealed' || value.roads === 'unsealed' ? value.roads : 'any';
  const texts = (list: unknown) => Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string').map(item => item.trim().slice(0, 200)).filter(Boolean) : [];
  const visit = [...new Set([...(destination ? [destination] : []), ...texts(value.visit)])].slice(0, 3);
  const kinds = STOP_KINDS.filter(kind => texts(value.kinds).includes(kind));
  return { name, destination, days, returnToStart: value.returnToStart, start, roads, visit, kinds };
}

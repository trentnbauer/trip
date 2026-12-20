import type { AiItineraryRequest, AiItinerarySuggestion, ItinerarySuggestionProvider, ProviderResponse } from './contracts.ts';
import { validateAiItinerarySuggestion } from './ai-validation.ts';
import type { ValidationIssue } from '../trips/validation.ts';

const MAX_RESPONSE_CHARS = 1_000_000;

export interface OpenAICompatibleProviderOptions {
  /** Base URL, for example an OpenAI-compatible API root ending in /v1. */
  baseUrl: string;
  model: string;
  /** Optional for local providers that do not require authentication. */
  apiKey?: string;
  providerName?: string;
  fetchImpl?: typeof fetch;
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
  }

  async suggest(input: AiItineraryRequest): Promise<ProviderResponse<AiItinerarySuggestion>> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;

    const response = await this.fetchImpl(this.endpoint, {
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
              'If a constraint cannot be satisfied, explain it in warnings instead of fabricating data.',
            ].join(' '),
          },
          { role: 'user', content: JSON.stringify(input) },
        ],
      }),
    });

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

    return {
      data: validated.value,
      metadata: {
        provider: this.providerName,
        retrievedAt: new Date().toISOString(),
      },
    };
  }
}

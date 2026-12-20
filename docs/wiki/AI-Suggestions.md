# AI itinerary suggestions

AI itinerary generation is constrained to places returned by the places provider. The model is not allowed to invent place IDs or treat generated place names as verified places.

## Request contract

An AI suggestion request includes:

- Trip dates, locations and planning preferences.
- Real place candidates returned by the places provider.
- `requiredPlaceIds` that must appear in the suggestion.
- `lockedStops` with each user-edited stop's `placeId`, `dayNumber` and `order`.

Locked stops must remain at the same day and position. This gives the validator enough information to check placement rather than merely checking that a locked ID appears somewhere.

## Response validation

`validateAiItinerarySuggestion()` checks untrusted model output before it is used:

- Every suggested place ID must match a supplied candidate.
- A place can appear only once across the itinerary.
- Day numbers must be unique and within the trip's date range.
- Every required place must be included.
- Every locked stop must remain at its specified day and position.
- Rationale and warning fields are bounded and unknown fields are rejected.

This validation does not prove route feasibility, opening hours or provider freshness. Those checks remain the responsibility of the routing and places layers. AI output is a suggestion, not a source of factual place or route data.

## OpenAI-compatible adapter

`OpenAICompatibleItineraryProvider` accepts a configured base URL, model name and optional API key. It can target hosted services or a local OpenAI-compatible endpoint; the application does not hard-code a provider URL or model.

The adapter requests JSON output, parses the completion and runs `validateAiItinerarySuggestion()` before returning it. HTTP errors, malformed response envelopes, invalid JSON and constraint violations are surfaced as errors rather than accepted as itinerary data.

The adapter uses the shared provider request executor with a 60-second default timeout. AI chat-completion requests use POST and are not retried unless the configured provider explicitly supports idempotent retries.

An optional bounded in-memory provider cache can retain validated suggestions for a caller-selected TTL (five minutes when a cache is supplied and no TTL is specified). Only successfully validated suggestions are cached. Cache keys include the model and request parameters, not API credentials.

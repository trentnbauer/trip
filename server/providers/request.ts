import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';

// Node gives each of a server's addresses only 250 ms to connect, then gives up with ETIMEDOUT. A server on the other
// side of the world takes longer than that. This holds for every request the app makes, not only those sent here.
setDefaultAutoSelectFamilyAttemptTimeout(2000);

/** Why a request failed, for the log, with the network's own code when there is one. */
export function failureReason(error: unknown): string {
  const cause = error instanceof Error && error.cause instanceof Error ? ` (${(error.cause as NodeJS.ErrnoException).code ?? error.cause.name})` : '';
  return (error instanceof Error ? error.message.slice(0, 300) : 'failed') + cause;
}

/** The start of a reply that should have been JSON, as one line of plain text: an error page says what went wrong. */
export function replyExcerpt(text: string): string {
  const plain = text.replace(/<head[\s\S]*?<\/head>|<[^>]*>/gi, ' ').replace(/\s+/g, ' ').trim();
  return plain.slice(Math.max(0, plain.search(/\berror\b/i))).slice(0, 160) || 'an empty reply';
}

/** Nothing is being sent to a server for now. The pause was logged when it began, so requests skipped because of it are not. */
export class ProviderPausedError extends Error {}

export interface ProviderRequestOptions {
  /** Maximum number of retries after the first attempt. Defaults to two. */
  maxRetries?: number;
  /** Per-attempt timeout. Defaults to 10 seconds. */
  timeoutMs?: number;
  /** Exponential backoff base. Defaults to 250 ms. */
  baseDelayMs?: number;
  /** Maximum retry delay, including Retry-After. Defaults to 3 seconds. */
  maxDelayMs?: number;
  /** Allow retries for methods other than GET, HEAD and OPTIONS. Defaults to false. */
  allowUnsafeMethodRetries?: boolean;
  /** Injectable fetch implementation for adapters and tests. */
  fetchImpl?: typeof fetch;
  /** Injectable delay function for deterministic tests. */
  sleep?: (milliseconds: number) => Promise<void>;
  /** Injectable clock used to parse HTTP-date Retry-After values. */
  now?: () => number;
}

const defaultSleep = (milliseconds: number) => new Promise<void>(resolve => setTimeout(resolve, milliseconds));
const RETRYABLE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function validateOptions(options: ProviderRequestOptions): Required<Pick<
  ProviderRequestOptions,
  'maxRetries' | 'timeoutMs' | 'baseDelayMs' | 'maxDelayMs' | 'allowUnsafeMethodRetries'
>> {
  const result = {
    maxRetries: options.maxRetries ?? 2,
    timeoutMs: options.timeoutMs ?? 10_000,
    baseDelayMs: options.baseDelayMs ?? 250,
    maxDelayMs: options.maxDelayMs ?? 3_000,
    allowUnsafeMethodRetries: options.allowUnsafeMethodRetries ?? false,
  };
  if (!Number.isInteger(result.maxRetries) || result.maxRetries < 0
    || !Number.isFinite(result.timeoutMs) || result.timeoutMs <= 0
    || !Number.isFinite(result.baseDelayMs) || result.baseDelayMs < 0
    || !Number.isFinite(result.maxDelayMs) || result.maxDelayMs < 0
    || result.maxDelayMs < result.baseDelayMs) {
    throw new RangeError('Provider request retry and timeout settings are invalid.');
  }
  return result;
}

function retryAfterMilliseconds(value: string | null, now: number, maximum: number): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  const delay = Number.isFinite(seconds) && value.trim() !== ''
    ? seconds * 1000
    : Date.parse(value) - now;
  if (!Number.isFinite(delay)) return undefined;
  return Math.min(maximum, Math.max(0, delay));
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

/**
 * Executes a provider HTTP request with a per-attempt timeout and bounded retries.
 * Only idempotent methods are retried unless explicitly opted in by the adapter.
 */
export async function requestProvider(
  input: string | URL,
  init: RequestInit = {},
  options: ProviderRequestOptions = {},
): Promise<Response> {
  const url = input instanceof URL ? input : new URL(input);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new TypeError('Provider request URLs must use HTTP or HTTPS.');
  }

  const settings = validateOptions(options);
  const method = (init.method ?? 'GET').toUpperCase();
  const retryAllowed = RETRYABLE_METHODS.has(method) || settings.allowUnsafeMethodRetries;
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;

  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const externalSignal = init.signal;
    const onExternalAbort = () => controller.abort(externalSignal?.reason);
    if (externalSignal?.aborted) onExternalAbort();
    else externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

    const timeout = setTimeout(() => {
      controller.abort(new DOMException('Provider request timed out.', 'TimeoutError'));
    }, settings.timeoutMs);

    let response: Response;
    try {
      response = await fetchImpl(url, { ...init, signal: controller.signal });
    } catch (error) {
      if (externalSignal?.aborted) throw error;
      if (!retryAllowed || attempt >= settings.maxRetries) throw error;
      const delay = Math.min(settings.maxDelayMs, settings.baseDelayMs * (2 ** attempt));
      await sleep(delay);
      continue;
    } finally {
      clearTimeout(timeout);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }

    if (!retryAllowed || !isRetryableStatus(response.status) || attempt >= settings.maxRetries) {
      return response;
    }

    const retryAfter = retryAfterMilliseconds(response.headers.get('retry-after'), now(), settings.maxDelayMs);
    await response.body?.cancel().catch(() => undefined);
    const backoff = Math.min(settings.maxDelayMs, settings.baseDelayMs * (2 ** attempt));
    await sleep(retryAfter ?? backoff);
  }
}

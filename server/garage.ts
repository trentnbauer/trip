export interface GarageConfig { baseUrl?: string; apiKey?: string }
/** A fill-up in Garage's own units: km and litres, or miles and gallons. */
export interface GarageFuelInput { odometer: number; date: string; volume: number; cost: number; fill: 'full' | 'partial'; notes?: string }
export class GarageError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) { super(message); this.name = 'GarageError'; this.status = status; }
}

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
/** Reads an answer without ever holding more than the limit, however much is sent. */
async function readText(response: Response): Promise<string> {
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    for await (const chunk of response.body ?? []) {
      size += chunk.length;
      if (size > MAX_RESPONSE_BYTES) throw new GarageError('Garage returned a response that is too large.');
      chunks.push(chunk);
    }
  } catch (error) { throw error instanceof GarageError ? error : new GarageError('Garage stopped answering part-way.'); }
  return Buffer.concat(chunks).toString('utf8');
}
/** A car's API path. '.' and '..' would survive encoding and climb to another route. */
function carPath(id: string, action = ''): string {
  if (!id || id === '.' || id === '..') throw new GarageError('Garage car ID is invalid.', 404);
  return `/api/v1/cars/${encodeURIComponent(id)}${action}`;
}

/** Garage API client. It never exposes or logs the bearer key. Its only writes are a fill-up and an odometer reading, each sent once and never retried here. */
export class GarageClient {
  private readonly config: () => GarageConfig;
  private readonly request: typeof fetch;
  /** When Garage last answered, and the last error, so Admin can show whether data is flowing. In memory only. */
  lastOkAt: string | null = null;
  lastError: { at: string; message: string } | null = null;
  constructor(config: () => GarageConfig, request: typeof fetch = fetch) {
    this.config = config;
    this.request = request;
  }

  private endpoint(path: string): { url: string; key: string } {
    const { baseUrl, apiKey } = this.config();
    if (!baseUrl?.trim() || !apiKey?.trim()) throw new GarageError('Garage is not configured.');
    let base: URL;
    try { base = new URL(baseUrl); } catch { throw new GarageError('Garage address is invalid.'); }
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
      throw new GarageError('Garage address must be an http or https base address without credentials, query or fragment.');
    }
    base.pathname = base.pathname.replace(/\/+$/, '') + path;
    return { url: base.toString(), key: apiKey };
  }

  private async call(path: string, body?: unknown): Promise<Record<string, unknown>> {
    try {
      const value = await this.fetchJson(path, body);
      this.lastOkAt = new Date().toISOString();
      return value;
    } catch (error) {
      this.lastError = { at: new Date().toISOString(), message: error instanceof Error ? error.message : 'Garage request failed.' };
      throw error;
    }
  }

  private async fetchJson(path: string, body?: unknown): Promise<Record<string, unknown>> {
    const { url, key } = this.endpoint(path);
    let response: Response;
    try {
      response = await this.request(url, {
        method: body === undefined ? 'GET' : 'POST', redirect: 'manual', signal: AbortSignal.timeout(8000),
        headers: { authorization: `Bearer ${key}`, accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (error) {
      throw new GarageError(error instanceof Error && error.name === 'TimeoutError' ? 'Garage did not respond within 8 seconds.' : 'Could not connect to Garage.');
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new GarageError('Garage redirected the API request; redirects are not followed.', response.status);
    }
    if (!response.ok) {
      // A refused write says why (such as an odometer lower than Garage's), which the person needs to see.
      if (body !== undefined && response.status === 400) {
        let reason: unknown;
        try { reason = (JSON.parse(await readText(response)) as { error?: unknown } | null)?.error; } catch { /* not JSON: the status says enough */ }
        if (typeof reason === 'string' && reason) throw new GarageError(`Garage said: ${reason.slice(0, 300)}`, 400);
        throw new GarageError('Garage returned HTTP 400.', 400);
      }
      await response.body?.cancel();
      throw new GarageError(response.status === 401 || response.status === 403
        ? 'Garage rejected the API key.' : `Garage returned HTTP ${response.status}.`, response.status);
    }
    const text = await readText(response);
    let value: unknown;
    try { value = JSON.parse(text); } catch { throw new GarageError('Garage returned invalid JSON.'); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new GarageError('Garage returned an unexpected response.');
    return value as Record<string, unknown>;
  }

  async cars(): Promise<unknown[]> {
    const result = await this.call('/api/v1/cars');
    if (!Array.isArray(result.cars)) throw new GarageError('Garage did not return a cars list.');
    return result.cars;
  }

  async car(id: string): Promise<Record<string, unknown>> {
    if (!id || id.length > 200 || /[\u0000-\u001f]/.test(id)) throw new GarageError('Garage car ID is invalid.');
    return this.call(carPath(id));
  }

  async addFuel(id: string, fill: GarageFuelInput): Promise<Record<string, unknown>> {
    return this.call(carPath(id, '/fuel'), fill);
  }

  /** Garage's odometer only goes up: a reading at or below its own answers updated: false. */
  async addOdometer(id: string, odometer: number): Promise<Record<string, unknown>> {
    return this.call(carPath(id, '/odometer'), { odometer });
  }

  async test(): Promise<{ ok: boolean; cars: number; ms: number; error?: string }> {
    const started = Date.now();
    try { const cars = await this.cars(); return { ok: true, cars: cars.length, ms: Date.now() - started }; }
    catch (error) { return { ok: false, cars: 0, ms: Date.now() - started, error: error instanceof Error ? error.message : 'Could not connect to Garage.' }; }
  }
}

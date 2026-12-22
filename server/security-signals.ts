import { isIP } from 'node:net';

export type SecuritySignalType = 'trip_http_flood' | 'trip_http_probe';
export interface SecuritySignalInput {
  ip: string;
  method: string;
  path: string;
  statusCode: number;
  /** Someone with an account: many requests are normal use (a page of photos), so only probes count. */
  signedIn?: boolean;
}
export interface SecuritySignalObserver {
  observe(input: SecuritySignalInput, now?: number): SecuritySignalType[];
}
export interface SecuritySignalOptions {
  windowMs?: number;
  floodLimit?: number;
  probeWindowMs?: number;
  probeLimit?: number;
  cooldownMs?: number;
  maxTrackedIps?: number;
}
interface IpState {
  requests: number[];
  probes: number[];
  lastFloodAt: number;
  lastProbeAt: number;
}
const PROBE_PATHS = [
  /(?:^|\/)\.env(?:$|\/)/i,
  /(?:^|\/)\.git(?:\/|$)/i,
  /(?:^|\/)wp-(?:admin|login)(?:\.php|\/|$)/i,
  /(?:^|\/)xmlrpc\.php(?:$|\/)/i,
  /(?:^|\/)(?:phpmyadmin|pma)(?:\/|$)/i,
  /(?:^|\/)cgi-bin(?:\/|$)/i,
  /(?:^|\/)actuator(?:\/|$)/i,
  /(?:^|\/)vendor\/phpunit(?:\/|$)/i,
  /(?:^|\/)server-status(?:$|\/)/i,
];

/** Conservative in-memory HTTP anomaly signals; emits only event types, never request paths or bodies. */
export class SecuritySignals implements SecuritySignalObserver {
  private readonly states = new Map<string, IpState>();
  private readonly windowMs: number;
  private readonly floodLimit: number;
  private readonly probeWindowMs: number;
  private readonly probeLimit: number;
  private readonly cooldownMs: number;
  private readonly maxTrackedIps: number;

  constructor(options: SecuritySignalOptions = {}) {
    this.windowMs = options.windowMs ?? 60_000;
    this.floodLimit = options.floodLimit ?? 180;
    this.probeWindowMs = options.probeWindowMs ?? 5 * 60_000;
    this.probeLimit = options.probeLimit ?? 2;
    this.cooldownMs = options.cooldownMs ?? 5 * 60_000;
    this.maxTrackedIps = options.maxTrackedIps ?? 10_000;
    if (![this.windowMs, this.floodLimit, this.probeWindowMs, this.probeLimit, this.cooldownMs, this.maxTrackedIps].every(value => Number.isSafeInteger(value) && value > 0)) {
      throw new RangeError('Security signal limits must be positive safe integers.');
    }
  }

  get trackedEventCount(): number {
    return [...this.states.values()].reduce((total, state) => total + state.requests.length + state.probes.length, 0);
  }

  get trackedIpCount(): number { return this.states.size; }

  observe(input: SecuritySignalInput, now = Date.now()): SecuritySignalType[] {
    if (!isIP(input.ip) || !Number.isFinite(now)) return [];
    let path = input.path.split('?')[0];
    try { path = decodeURIComponent(path); } catch { /* use the original encoded path */ }
    let state = this.states.get(input.ip);
    if (!state) {
      if (this.states.size >= this.maxTrackedIps) {
        const oldest = this.states.keys().next().value;
        if (oldest) this.states.delete(oldest);
      }
      state = { requests: [], probes: [], lastFloodAt: -Infinity, lastProbeAt: -Infinity };
      this.states.set(input.ip, state);
    }
    state.requests = state.requests.filter(at => now - at < this.windowMs);
    if (!input.signedIn && state.requests.length < this.floodLimit) state.requests.push(now);
    state.probes = state.probes.filter(at => now - at < this.probeWindowMs);
    const events: SecuritySignalType[] = [];
    if (!input.signedIn && state.requests.length >= this.floodLimit && now - state.lastFloodAt >= this.cooldownMs) {
      events.push('trip_http_flood');
      state.lastFloodAt = now;
    }
    const suspicious = input.statusCode >= 400 && PROBE_PATHS.some(pattern => pattern.test(path));
    if (suspicious) {
      state.probes.push(now);
      if (state.probes.length > this.probeLimit) state.probes.splice(0, state.probes.length - this.probeLimit);
    }
    if (state.probes.length >= this.probeLimit && now - state.lastProbeAt >= this.cooldownMs) {
      events.push('trip_http_probe');
      state.lastProbeAt = now;
    }
    if (!state.requests.length && !state.probes.length && now - Math.max(state.lastFloodAt, state.lastProbeAt) > this.cooldownMs) {
      this.states.delete(input.ip);
    }
    return events;
  }
}

export interface SecurityHealthInput {
  provider?: unknown; enabled?: unknown; engineError?: unknown; machineError?: unknown;
  engineHealthy?: unknown; logExists?: unknown;
  lastEvent?: { timestamp?: unknown; at?: unknown } | null;
  decisions?: unknown[]; bans?: unknown[];
}

/** Convert provider-specific diagnostics into a stable, read-only health summary. */
export function securityHealth(input: SecurityHealthInput, now = Date.now()): Record<string, unknown> {
  const provider = typeof input.provider === 'string' ? input.provider : 'off';
  const enabled = input.enabled === true;
  const engineReachable = provider === 'crowdsec' ? enabled && !input.engineError
    : provider === 'fail2ban' ? enabled && input.engineHealthy === true : false;
  const machineAuthenticated = provider === 'crowdsec' ? enabled && !input.machineError : null;
  const logConfigured = input.logExists === true;
  const rawTimestamp = input.lastEvent?.timestamp ?? input.lastEvent?.at;
  const parsedTimestamp = typeof rawTimestamp === 'string' ? Date.parse(rawTimestamp) : NaN;
  const lastEventAt = Number.isFinite(parsedTimestamp) ? new Date(parsedTimestamp).toISOString() : null;
  const ingestion = !logConfigured ? 'not_configured' : !lastEventAt ? 'no_events'
    : now - parsedTimestamp <= 24 * 60 * 60 * 1000 && parsedTimestamp <= now ? 'fresh' : 'stale';
  const activeBans = provider === 'crowdsec'
    ? (Array.isArray(input.decisions) ? input.decisions.length : 0)
    : (Array.isArray(input.bans) ? input.bans.length : 0);
  const degradedReasons: string[] = [];
  if (!enabled) degradedReasons.push('security_provider_disabled');
  if (enabled && !engineReachable) degradedReasons.push(provider === 'fail2ban' ? 'fail2ban_engine_unhealthy' : 'crowdsec_lapi_unreachable');
  if (provider === 'crowdsec' && enabled && !machineAuthenticated) degradedReasons.push('crowdsec_machine_authentication_failed');
  if (logConfigured && ingestion === 'stale') degradedReasons.push('auth_event_ingestion_stale');
  return { provider, enabled, healthy: enabled && engineReachable && (provider !== 'crowdsec' || machineAuthenticated),
    engineReachable, machineAuthenticated, logConfigured, ingestion, lastEventAt, activeBans, degradedReasons };
}

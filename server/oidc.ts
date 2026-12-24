// Sign-in through an identity provider (OpenID Connect): discovery from the issuer, authorization code with PKCE, then the
// account's verified email from userinfo, as in Garage. Point both apps at the same provider and one sign-in covers both.
// Trip decides who that email is (server/auth.ts); a provider never creates an account.
import { isPage } from './pages.ts';
import { createHash, randomBytes } from 'node:crypto';
import { envBool } from './env.ts';

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export interface OidcConfig { issuer: string; clientId: string; clientSecret: string; name: string; /** Accept an email the provider doesn't say it checked. */ trustEmail: boolean }
/** Why a sign-in failed; web/app.js has the words for each. */
export type OidcFailure = 'off' | 'expired' | 'refused' | 'failed' | 'no-email' | 'unverified' | 'unknown';
export class OidcError extends Error {
  readonly code: OidcFailure; readonly to: string;
  constructor(code: OidcFailure, message: string, to = '/') { super(message); this.name = 'OidcError'; this.code = code; this.to = to; }
}

const STATE_MS = 10 * 60_000, DISCOVERY_MS = 60 * 60_000, MAX_STATES = 1000;
/** https everywhere, except a provider on this machine (as the tests use). */
export const safeIssuer = (address: string) => /^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)(:|\/|$))/.test(address);
/** Where to land afterwards: only pages of Trip's own, never another site. */
export function landing(to: unknown): string {
  try {
    const url = new URL(String(to), 'http://trip.invalid');
    if (url.origin === 'http://trip.invalid' && isPage(url.pathname)) return url.pathname + url.search;
  } catch { /* the home page */ }
  return '/';
}

/** The provider from the settings, or null until the address, client ID and secret are all there. */
export function oidcConfig(settings: Record<string, string | undefined>): OidcConfig | null {
  const { OAUTH_ISSUER: issuer, OAUTH_CLIENT_ID: clientId, OAUTH_CLIENT_SECRET: clientSecret } = settings;
  if (!issuer || !clientId || !clientSecret) return null;
  return { issuer: issuer.replace(/\/+$/, ''), clientId, clientSecret, name: settings.OAUTH_NAME || 'SSO', trustEmail: envBool(settings.OAUTH_TRUST_EMAIL) };
}

export class Oidc {
  private config: () => OidcConfig | null; private request: typeof fetch;
  private states = new Map<string, { verifier: string; redirect: string; to: string; at: number; provider: string }>();
  private found?: { issuer: string; at: number; endpoints: { authorize: string; token: string; userinfo: string } };
  /** For Admin: whether sign-ins are getting through. In memory only. */
  lastOkAt: string | null = null;
  lastError: { at: string; message: string } | null = null;
  constructor(config: () => OidcConfig | null, request: typeof fetch = fetch) { this.config = config; this.request = request; }

  /** The button's name, or null while it's off. */
  name(): string | null { return this.config()?.name ?? null; }
  problem(message: string): void { this.lastError = { at: new Date().toISOString(), message }; console.warn('Trip sign-in provider: ' + message); }

  private async json(url: string, step: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
    let response: Response, body: unknown;
    try {
      response = await this.request(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(10_000) });
      body = await response.json();
    } catch { throw new OidcError('failed', `could not be reached, or gave no JSON (${step}).`); }
    if (!response.ok || !isRecord(body)) throw new OidcError('failed', `answered HTTP ${response.status} (${step})${isRecord(body) && typeof body.error === 'string' ? ': ' + body.error.slice(0, 100) : ''}.`);
    return body;
  }

  private async endpoints(config: OidcConfig) {
    if (this.found?.issuer === config.issuer && Date.now() - this.found.at < DISCOVERY_MS) return this.found.endpoints;
    if (!safeIssuer(config.issuer)) throw new OidcError('failed', 'needs an https address.');
    const d = await this.json(config.issuer + '/.well-known/openid-configuration', 'discovery');
    if (typeof d.issuer !== 'string' || d.issuer.replace(/\/+$/, '') !== config.issuer) throw new OidcError('failed', 'names a different issuer than the address saved in Admin.');
    const [authorize, token, userinfo] = [d.authorization_endpoint, d.token_endpoint, d.userinfo_endpoint];
    for (const one of [authorize, token, userinfo]) if (typeof one !== 'string' || !safeIssuer(one)) throw new OidcError('failed', 'does not list the https addresses Trip needs (discovery).');
    const endpoints = { authorize, token, userinfo } as { authorize: string; token: string; userinfo: string };
    this.found = { issuer: config.issuer, at: Date.now(), endpoints };
    return endpoints;
  }

  /** Where to send the browser, and the state its cookie must bring back. */
  async start(origin: string, to: unknown): Promise<{ url: string; state: string }> {
    const config = this.config();
    if (!config) throw new OidcError('off', 'is not set up.');
    const { authorize } = await this.endpoints(config);
    const state = randomBytes(24).toString('base64url'), verifier = randomBytes(32).toString('base64url'), now = Date.now();
    for (const [key, value] of this.states) if (now - value.at > STATE_MS || this.states.size >= MAX_STATES) this.states.delete(key);
    const redirect = origin + '/api/auth/sso/callback';
    this.states.set(state, { verifier, redirect, to: landing(to), at: now, provider: config.issuer + ' ' + config.clientId });
    const url = new URL(authorize);
    for (const [key, value] of Object.entries({
      response_type: 'code', client_id: config.clientId, redirect_uri: redirect, scope: 'openid email profile', state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    })) url.searchParams.set(key, value);
    return { url: url.href, state };
  }

  /** After the provider sends the browser back: the verified email, and where the person was going. */
  async finish(query: URLSearchParams, cookieState: string | undefined): Promise<{ email: string; to: string; secure: boolean }> {
    const state = query.get('state') ?? '', pending = this.states.get(state), config = this.config();
    // The cookie ties the answer to the browser that asked, so nobody can be signed in as someone else by a link.
    if (!state || state !== cookieState || !pending) throw new OidcError('expired', 'answered a sign-in that expired or began in another browser.');
    this.states.delete(state);
    const { to } = pending;
    if (!config || pending.provider !== config.issuer + ' ' + config.clientId || Date.now() - pending.at > STATE_MS) throw new OidcError('expired', 'answered a sign-in that expired.', to);
    if (query.get('error')) throw new OidcError('refused', `refused the sign-in: ${query.get('error')!.replace(/[^\w .-]/g, '').slice(0, 100)}.`, to);
    try {
      const { token, userinfo } = await this.endpoints(config);
      const tokens = await this.json(token, 'token', { method: 'POST', headers: { accept: 'application/json' }, body: new URLSearchParams({
        grant_type: 'authorization_code', code: query.get('code') ?? '', redirect_uri: pending.redirect,
        client_id: config.clientId, client_secret: config.clientSecret, code_verifier: pending.verifier,
      }) });
      if (typeof tokens.access_token !== 'string' || !tokens.access_token) throw new OidcError('failed', 'gave no access token.');
      const account = await this.json(userinfo, 'userinfo', { headers: { accept: 'application/json', authorization: 'Bearer ' + tokens.access_token } });
      if (typeof account.email !== 'string' || !account.email.trim()) throw new OidcError('no-email', 'did not share an email address. Allow the "email" scope.');
      // An address nobody checked could be anyone's, so it can't open that person's account.
      const verified = account.email_verified === true || account.email_verified === 'true';
      if (!verified && !(config.trustEmail && account.email_verified === undefined)) throw new OidcError('unverified', 'does not say the email address is verified.');
      return { email: account.email.trim().toLowerCase(), to, secure: pending.redirect.startsWith('https:') };
    } catch (error) {
      if (error instanceof OidcError) throw new OidcError(error.code, error.message, to);
      throw error;
    }
  }
}

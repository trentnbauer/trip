// Sign-in through Cloudflare Access. Access asks people who they are before they reach Trip, and adds a signed token to
// each request it lets through. A header alone proves nothing, as anyone who reaches Trip another way could send one, so
// the token's signature, team, application and dates are all checked here:
// https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/
// Trip decides who that email is (server/auth.ts); Access never creates an account.
import { createPublicKey, verify, type JsonWebKey, type KeyObject } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { tx } from '../lib/i18n.ts';
import { envBool } from './env.ts';

export interface AccessConfig { /** Such as team.cloudflareaccess.com */ team: string; /** The Access application's audience tag. */ aud: string }
/** What is missing before it can work; web/app.js has the words for each. */
export type AccessProblem = 'team' | 'aud' | 'public' | 'tunnel';
export interface AccessSetup { off: boolean; config?: AccessConfig; problem?: AccessProblem }

const HEADER = 'cf-access-jwt-assertion';
const KEYS_MS = 60 * 60_000, RETRY_MS = 60_000, SKEW_S = 60;

/** The team's address from what an admin typed: "team", "team.cloudflareaccess.com" or its full address. */
export function teamDomain(value: string | undefined): string | undefined {
  const name = (value ?? '').trim().toLowerCase().replace(/^https:\/\//, '').replace(/\/.*$/, '').replace(/\.cloudflareaccess\.com$/, '');
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name) ? name + '.cloudflareaccess.com' : undefined;
}
export const audienceTag = (value: string | undefined): string | undefined => /^[0-9a-f]{64}$/i.test(value?.trim() ?? '') ? value!.trim().toLowerCase() : undefined;

/** Ready, or what is missing. When Trip makes the Access application itself, it knows the audience tag (tunnelAud). */
export function accessSetup(settings: Record<string, string | undefined>, tunnelAud: string | null): AccessSetup {
  const off = envBool(settings.ACCESS_SIGNIN_DISABLE), team = teamDomain(settings.ACCESS_TEAM_DOMAIN);
  const managed = envBool(settings.TUNNEL_ENABLED) && !!(settings.CLOUDFLARE_API_TOKEN || settings.CLOUDFLARE_ACCOUNT_ID);
  if (managed && settings.ACCESS_ALLOW !== 'users') return { off, problem: 'public' }; // Access asks nobody who they are
  if (managed && !tunnelAud) return { off, problem: 'tunnel' };
  if (!team) return { off, problem: 'team' };
  const aud = managed ? tunnelAud! : audienceTag(settings.ACCESS_AUD);
  return aud ? { off, config: { team, aud } } : { off, problem: 'aud' };
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const decode = (part: string): Record<string, unknown> => {
  const value: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  if (!isRecord(value)) throw new Error('not an object');
  return value;
};

export class Access {
  readonly setup: () => AccessSetup; private request: typeof fetch;
  private keys?: { team: string; at: number; found: Promise<Map<string, KeyObject> | null> };
  /** For Admin: whether sign-ins are getting through. In memory only. */
  lastOkAt: string | null = null;
  lastError: { at: string; message: string } | null = null;
  constructor(setup: () => AccessSetup, request: typeof fetch = fetch) { this.setup = setup; this.request = request; }

  enabled(): boolean { const { off, config } = this.setup(); return !off && !!config; }
  problem(message: string): null {
    if (this.lastError?.message !== message) console.warn('Trip Cloudflare Access sign-in: ' + message); // once, as every page load can repeat it
    this.lastError = { at: new Date().toISOString(), message };
    return null;
  }

  /** The verified email of the person Access let through, or null. Never throws. */
  async email(req: IncomingMessage): Promise<string | null> {
    const { off, config } = this.setup(), token = req.headers[HEADER];
    if (off || !config || typeof token !== 'string') return null;
    let header: Record<string, unknown>, claims: Record<string, unknown>;
    const parts = token.split('.');
    try {
      if (parts.length !== 3) throw new Error('not a token');
      header = decode(parts[0]); claims = decode(parts[1]);
    } catch { return this.problem(tx('A request carried something that is not a Cloudflare Access token.')); }
    if (claims.iss !== 'https://' + config.team) return this.problem(tx('A token came from a different team than the one saved here.'));
    if (!(Array.isArray(claims.aud) ? claims.aud : [claims.aud]).includes(config.aud)) return this.problem(tx('A token was for a different Access application than Trip’s.'));
    const now = Date.now() / 1000;
    if (typeof claims.exp !== 'number' || claims.exp <= now || (claims.nbf !== undefined && !(typeof claims.nbf === 'number' && claims.nbf <= now + SKEW_S))) return this.problem(tx('A token had expired or was not valid yet. Check this server’s clock.'));
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') return this.problem(tx('A token was not signed the way Cloudflare signs them.'));
    const keys = await this.keysOf(config.team, header.kid);
    if (!keys) return this.problem(tx('Cloudflare’s signing keys could not be fetched. Check the team domain and this server’s internet connection.'));
    const key = keys.get(header.kid);
    if (!key || !verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), key, Buffer.from(parts[2], 'base64url'))) return this.problem(tx('A token was not signed by your Cloudflare team.'));
    // A service token is an app, not a person, and has no email.
    return typeof claims.email === 'string' && claims.email.trim() ? claims.email.trim().toLowerCase() : null;
  }

  /** The team's public keys. Cloudflare changes them every few weeks, so an unknown one is looked up again, at most once a minute. */
  private async keysOf(team: string, kid: string): Promise<Map<string, KeyObject> | null> {
    const age = this.keys?.team === team ? Date.now() - this.keys.at : Infinity;
    if (age <= RETRY_MS) return this.keys!.found;
    if (age < KEYS_MS) { const found = await this.keys!.found; if (found?.has(kid)) return found; }
    if (this.keys?.team !== team || Date.now() - this.keys.at > RETRY_MS) this.keys = { team, at: Date.now(), found: this.fetchKeys(team) };
    return this.keys.found;
  }
  private async fetchKeys(team: string): Promise<Map<string, KeyObject> | null> {
    try {
      const response = await this.request(`https://${team}/cdn-cgi/access/certs`, { redirect: 'error', signal: AbortSignal.timeout(5_000) });
      const body: unknown = await response.json();
      if (!response.ok || !isRecord(body) || !Array.isArray(body.keys)) return null;
      return new Map(body.keys.filter(k => isRecord(k) && k.kty === 'RSA' && typeof k.kid === 'string').map(k => [k.kid as string, createPublicKey({ key: k as JsonWebKey, format: 'jwk' })]));
    } catch { return null; }
  }
}

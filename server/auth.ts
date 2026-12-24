import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl, tlog, tx } from '../lib/i18n.ts';
import type { ApiKey, ApiKeyScope, AppUser, TripStore, UserRole } from './trips/store.ts';
import { codeEmail, testEmail } from './emails.ts';
import { codeLink, MailError, type Mailer } from './mailer.ts';
import { addressKey, rateLimiter } from './rate-limit.ts';
import type { Access } from './access.ts';
import { landing, OidcError, type Oidc } from './oidc.ts';
import { TURNSTILE_UNAVAILABLE, verifyTurnstile } from './turnstile.ts';

type UserStore = Pick<TripStore, 'listUsers' | 'getUser' | 'getUserSecrets' | 'createUser' | 'updateUser' | 'deleteUser' | 'createSession' | 'getSessionUser' | 'deleteSession' | 'deleteUserSessions' | 'createApiKey' | 'listApiKeys' | 'getApiKeyUser' | 'touchApiKey' | 'deleteApiKey'>;

/** Requests one API key may make a minute. */
const API_KEY_RATE_LIMIT = 120;
/** What an API key can reach: trips and everything under them. */
const API_PATHS = /^\/api\/trips(?:\/|$)/;

const COOKIE = 'trip_session', SSO_COOKIE = 'trip_sso';
const SESSION_DAYS = 30;
const SETUP_DAYS = 7;
const RESET_MINUTES = 60;
const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const ROLES = new Set<UserRole>(['admin', 'member']);

/** scrypt with a random salt; stored as scrypt$salt$hash. */
export function hashSecret(secret: string): string {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${scryptSync(secret, salt, 32).toString('base64')}`;
}
export function verifySecret(secret: string, stored: string | undefined): boolean {
  const [scheme, salt, hash] = (stored ?? '').split('$');
  if (scheme !== 'scrypt' || !salt || !hash) { scryptSync(secret, 'x', 32); return false; } // same work either way
  const expected = Buffer.from(hash, 'base64');
  return timingSafeEqual(scryptSync(secret, Buffer.from(salt, 'base64'), expected.length), expected);
}
const sha = (token: string) => createHash('sha256').update(token).digest('hex');
/** 8 letters and digits without look-alikes (0/O, 1/I), shown as XXXX-XXXX. */
export function newSetupCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const code = Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('');
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}
const normaliseCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');
const newCode = () => { const code = newSetupCode(); return { code, setupHash: hashSecret(normaliseCode(code)) }; };

export interface AuthOptions { store: UserStore; /** Sign-in through an identity provider. */ oidc?: Oidc; /** Sign-in through Cloudflare Access. */ access?: Access; /** Emails setup codes and password resets. */ mailer?: Mailer; disabled?: boolean; trustProxy?: boolean; clientAddress?: (req: IncomingMessage) => string; onFailure?: (ip: string) => void; onAuthenticated?: (user: AppUser, ip: string, event: 'sign_in' | 'account_created' | 'account_claimed' | 'password_reset') => void; /** An admin gave someone an email (add), changed it or removed them (drop). Never throws. */ onEmailChange?: (add: string, drop: string) => void; turnstile?: { siteKey: string; secret: string; required: () => Promise<boolean>; verify?: typeof verifyTurnstile; /** Block sign-in when Cloudflare can't be reached (TURNSTILE_FAILURE_ACTION=block). */ blockWhenUnavailable?: boolean } }

/** Sign-in for the whole app. Everything under /api needs a session except /api/auth/*. */
export class Auth {
  readonly store: UserStore; readonly disabled: boolean; readonly trustProxy: boolean;
  private resolveAddress?: (req: IncomingMessage) => string;
  private onFailure?: (ip: string) => void;
  private onAuthenticated?: AuthOptions['onAuthenticated'];
  private onEmailChange?: AuthOptions['onEmailChange'];
  private turnstile?: AuthOptions['turnstile'];
  private oidc?: Oidc;
  private access?: Access;
  private mailer?: Mailer;
  /** Printed to the log at start while no account exists; whoever creates the first admin must give it. */
  /** No account exists yet: the first person to open trip creates the admin account. */
  needsFirstAdmin = false;
  private failures = new Map<string, number[]>();
  /** The key a request to /api/v1 was made with; only those requests act as the key's owner. */
  private keyed = new WeakMap<IncomingMessage, { user: AppUser; key: ApiKey }>();
  private keyLimit = rateLimiter(API_KEY_RATE_LIMIT);
  /** Called after a key is used to change something, so the activity log can show it. */
  onApiKeyWrite?: (req: IncomingMessage, key: ApiKey) => void;
  constructor(options: AuthOptions) {
    this.store = options.store; this.disabled = !!options.disabled; this.trustProxy = !!options.trustProxy;
    this.resolveAddress = options.clientAddress; this.onFailure = options.onFailure; this.onAuthenticated = options.onAuthenticated; this.onEmailChange = options.onEmailChange; this.turnstile = options.turnstile; this.oidc = options.oidc; this.access = options.access; this.mailer = options.mailer;
    if (this.disabled) console.warn('AUTH_DISABLE=true: sign-in is off and everyone who can reach trip is an admin.');
    else if (this.store.listUsers().length === 0) {
      this.needsFirstAdmin = true;
      console.log('No account yet. The first person to open trip creates the admin account.');
    }
  }

  clientAddress(req: IncomingMessage): string {
    if (this.resolveAddress) return this.resolveAddress(req) || req.socket.remoteAddress || 'unknown';
    const forwarded = this.trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() : '';
    return forwarded || req.socket.remoteAddress || 'unknown';
  }

  /** The signed-in person, or undefined. With sign-in off, everyone is a built-in admin. */
  userFor(req: IncomingMessage): AppUser | undefined {
    if (this.disabled) return { id: 'auth-disabled', name: 'Everyone', role: 'admin', hasPassword: false, setupPending: false, createdAt: '' };
    const keyed = this.keyed.get(req);
    if (keyed) return keyed.user;
    const token = this.token(req);
    return token ? this.store.getSessionUser(sha(token), new Date().toISOString()) : undefined;
  }

  private token(req: IncomingMessage, cookie = COOKIE): string | undefined {
    for (const part of String(req.headers.cookie ?? '').split(';')) {
      const [name, ...value] = part.trim().split('=');
      if (name === cookie) return value.join('=') || undefined;
    }
    return undefined;
  }

  private secure(req: IncomingMessage): boolean {
    // Trip's own Cloudflare tunnel arrives from this machine and names the visitor.
    const tunnel = /^(::1|(::ffff:)?127\.0\.0\.1)$/.test(req.socket.remoteAddress ?? '') && !!req.headers['cf-connecting-ip'];
    return 'encrypted' in req.socket || ((this.trustProxy || tunnel) && req.headers['x-forwarded-proto'] === 'https')
      // Behind another HTTPS proxy only the browser knows; a false claim costs only the visitor who makes it.
      || String(req.headers.origin ?? '').startsWith('https://');
  }

  private startSession(req: IncomingMessage, res: ServerResponse, user: AppUser, secure = this.secure(req)): void {
    const token = randomBytes(32).toString('base64url');
    this.store.createSession(sha(token), user.id, new Date(Date.now() + SESSION_DAYS * 864e5).toISOString());
    res.setHeader('set-cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure ? '; Secure' : ''}`);
  }

  /** Too many failures from this address or for this name in 15 minutes. Code run later never throws. */
  private limited(keys: string[]): boolean {
    const now = Date.now();
    return keys.some(key => (this.failures.get(key) ?? []).filter(t => now - t < FAILURE_WINDOW_MS).length >= MAX_FAILURES);
  }
  private fail(keys: string[]): void {
    const now = Date.now();
    for (const key of keys) this.failures.set(key, [...(this.failures.get(key) ?? []).filter(t => now - t < FAILURE_WINDOW_MS), now]);
    if (this.failures.size > 10_000) this.failures.clear(); // shortcut: a flood resets the counters; a real limiter (CrowdSec) is TEMPLATE.md §5.
  }

  private adminCount(): number { return this.store.listUsers().filter(u => u.role === 'admin').length; }

  /**
   * /api/v1/... is the same API as /api/..., signed in with `Authorization: Bearer <key>` instead of a session cookie.
   * Answers (and returns true) when the key is missing, wrong, over its limit or can't do this; otherwise rewrites the URL to /api/... and returns false.
   */
  apiKeyRequest(req: IncomingMessage, res: ServerResponse): boolean {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname.replace(/^\/api\/v1(?=\/|$)/, '/api');
    if (!API_PATHS.test(path)) { send(res, 404, { error: tl('Not found') }); return true; }
    if (!this.disabled) {
      const [scheme, token] = String(req.headers.authorization ?? '').split(' ');
      const found = scheme === 'Bearer' && token?.startsWith('trip_') ? this.store.getApiKeyUser(sha(token)) : undefined;
      if (!found) { this.onFailure?.(this.clientAddress(req)); send(res, 401, { error: tl('This needs a valid API key.') }); return true; }
      if (this.keyLimit.over(found.key.id)) { res.setHeader('retry-after', '60'); send(res, 429, { error: tl('Too many requests. Try again shortly.') }); return true; }
      const reading = req.method === 'GET' || req.method === 'HEAD';
      if (!reading && found.key.scope !== 'write') { send(res, 403, { error: tl('This API key can only read.') }); return true; }
      const now = new Date().toISOString();
      if (!found.key.lastUsedAt || Date.parse(now) - Date.parse(found.key.lastUsedAt) > 60_000) this.store.touchApiKey(found.key.id, now);
      this.keyed.set(req, found);
      if (!reading) res.once('finish', () => { if (res.statusCode < 400) this.onApiKeyWrite?.(req, found.key); });
    }
    req.url = path + url.search;
    return false;
  }

  /** Handles /api/auth/* and /api/admin/users*, and refuses other /api requests without a session. Returns true when it answered. */
  async handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '');
    if (!path.startsWith('/api/')) return false;
    try {
      if (path.startsWith('/api/auth/')) { await this.authRoute(req, res, path); return true; }
      const user = this.userFor(req);
      if (!user) { send(res, 401, { error: tl('Sign in first.'), signIn: true }); return true; }
      if (path.startsWith('/api/admin/') && user.role !== 'admin') { send(res, 403, { error: tl('Only admins can do this.') }); return true; }
      if (path === '/api/admin/sso' && req.method === 'GET') { send(res, 200, { enabled: !!this.oidc?.name(), lastOkAt: this.oidc?.lastOkAt ?? null, lastError: this.oidc?.lastError ?? null, access: await this.accessStatus(req) }); return true; }
      if (path === '/api/admin/email' && req.method === 'GET') {
        const last = this.mailer?.lastError;
        send(res, 200, { enabled: !!this.mailer?.enabled(), address: this.mailer?.address() ?? null, lastOkAt: this.mailer?.lastOkAt ?? null, lastError: last ? { ...last, message: tlog(last.message) } : null });
        return true;
      }
      if (path === '/api/admin/email/test' && req.method === 'POST') {
        if (!user.email) throw new HttpError(400, tx('Your account has no email address to send a test to.'));
        send(res, 200, await this.mail(user.email, testEmail()));
        return true;
      }
      if (path === '/api/admin/users' || path.startsWith('/api/admin/users/')) { await this.usersRoute(req, res, path, user); return true; }
      if (path === '/api/me/api-keys' || path.startsWith('/api/me/api-keys/')) { await this.apiKeysRoute(req, res, path, user); return true; }
      if (path === '/api/me/profile' && req.method === 'PATCH') {
        // Everyone sets their own display name; only admins set emails, as an email can let someone through Cloudflare Access.
        const body = await readBody(req), patch = profile(body);
        if (Object.keys(body).length === 0 || Object.keys(body).some(k => k !== 'displayName' && k !== 'email')) throw new HttpError(400, tx('Validation failed'));
        if (patch.email !== undefined && user.role !== 'admin') throw new HttpError(403, tx('Ask an admin to change your email.'));
        send(res, 200, { user: this.saveProfile(user, patch) });
        return true;
      }
      return false;
    } catch (error) {
      if (error instanceof HttpError) { send(res, error.status, { error: tlog(error.message) }); return true; }
      throw error;
    }
  }

  /** A person's own API keys: list, make (the key is in this one answer only) and remove. */
  private async apiKeysRoute(req: IncomingMessage, res: ServerResponse, path: string, user: AppUser): Promise<void> {
    if (this.disabled) throw new HttpError(409, tx('API keys need sign-in to be on.'));
    if (path === '/api/me/api-keys' && req.method === 'GET') { send(res, 200, { keys: this.store.listApiKeys(user.id) }); return; }
    if (path === '/api/me/api-keys' && req.method === 'POST') {
      const body = await readBody(req);
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name || name.length > 60) throw new HttpError(400, tx('Give the key a name of up to 60 characters.'));
      if (body.scope !== 'read' && body.scope !== 'write') throw new HttpError(400, tx('Choose whether the key can only read or can also make changes.'));
      if (this.store.listApiKeys(user.id).length >= 20) throw new HttpError(409, tx('You already have 20 API keys. Remove one first.'));
      const secret = 'trip_' + randomBytes(32).toString('hex');
      const key = this.store.createApiKey({ userId: user.id, name, scope: body.scope as ApiKeyScope, keyHash: sha(secret) });
      this.onApiKeyChange?.(req, 'api_key_created', key);
      send(res, 201, { key, secret });
      return;
    }
    const id = decodeURIComponent(path.slice('/api/me/api-keys/'.length));
    if (id && req.method === 'DELETE') {
      const key = this.store.listApiKeys(user.id).find(k => k.id === id);
      if (!key || !this.store.deleteApiKey(user.id, id)) throw new HttpError(404, tx('That API key no longer exists.'));
      this.onApiKeyChange?.(req, 'api_key_removed', key);
      send(res, 200, { ok: true });
      return;
    }
    throw new HttpError(405, tx('Method not allowed'));
  }
  /** Called when someone makes or removes a key, for the activity log. */
  onApiKeyChange?: (req: IncomingMessage, type: 'api_key_created' | 'api_key_removed', key: ApiKey) => void;

  private async authRoute(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    if (path === '/api/auth/me' && req.method === 'GET') {
      send(res, 200, { user: this.userFor(req) ?? null, needsSetup: this.needsFirstAdmin, authDisabled: this.disabled, turnstileSiteKey: this.turnstile?.siteKey || '', sso: this.ssoName(), access: await this.accessEmail(req), mail: !this.disabled && !!this.mailer?.enabled() });
      return;
    }
    if (path === '/api/auth/sso/callback' && req.method === 'GET') { await this.ssoCallback(req, res); return; }
    if (req.method !== 'POST') throw new HttpError(405, tx('Method not allowed'));
    if (path === '/api/auth/logout') {
      const token = this.token(req);
      if (token) this.store.deleteSession(sha(token));
      res.setHeader('set-cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
      send(res, 200, { ok: true });
      return;
    }
    if (this.disabled) throw new HttpError(400, tx('Sign-in is turned off on this server (AUTH_DISABLE).'));
    const body = await readBody(req);
    if (path === '/api/auth/sso') { await this.ssoStart(req, res, body); return; }
    if (path === '/api/auth/access') { await this.accessSignIn(req, res); return; }
    // The challenge guards signing in. Someone signed in needs none, and the change-password form can't show another.
    const me = path === '/api/auth/password' ? this.userFor(req) : undefined;
    const name = me?.name ?? field(body, 'name', 254), address = this.clientAddress(req);
    // Counted apart, so someone who forgot their password can still ask for a code, and use it, after wrong guesses.
    const kind = path === '/api/auth/claim' ? 'claim:' : path === '/api/auth/forgot' ? 'forgot:' : '', keys = [`${kind}a:${addressKey(address)}`, `${kind}n:${name.toLowerCase()}`];
    if (!me && this.turnstile?.siteKey && this.turnstile.secret && await this.turnstile.required()) {
      const error = await (this.turnstile.verify || verifyTurnstile)(fetch, this.turnstile.secret, address, body.turnstileToken);
      if (error === TURNSTILE_UNAVAILABLE && !this.turnstile.blockWhenUnavailable) console.warn('Trip: Cloudflare Turnstile could not be reached; letting sign-in through (TURNSTILE_FAILURE_ACTION=pass).');
      else if (error) {
        send(res, error === TURNSTILE_UNAVAILABLE ? 503 : 403, { error, challenge: this.turnstile.siteKey });
        return;
      }
    }
    if (this.limited(keys)) throw new HttpError(429, tx('Too many tries. Wait 15 minutes and try again.'));

    if (path === '/api/auth/setup') {
      if (!this.needsFirstAdmin) throw new HttpError(409, tx('This server already has an admin. Sign in instead.'));
      const account = withEmail({ ...body, email: name });
      const user = this.store.createUser({ name: account.email, ...account, role: 'admin', passwordHash: hashSecret(password(body)) });
      this.needsFirstAdmin = false;
      console.log(`${user.name} created the admin account.`);
      this.startSession(req, res, user);
      this.onAuthenticated?.(user, address, 'account_created');
      send(res, 201, { user });
      return;
    }
    if (path === '/api/auth/login') {
      const secret = field(body, 'password', 200);
      const found = this.store.getUserSecrets(name);
      // Checked before asking whether the account exists: skipping the slow hash would tell a stranger who has one.
      if (!verifySecret(secret, found?.passwordHash) || !found) { this.fail(keys); this.onFailure?.(address); throw new HttpError(401, tx('That email address and password don’t match.')); }
      this.startSession(req, res, found);
      this.onAuthenticated?.(found, address, 'sign_in');
      send(res, 200, { user: this.store.getUser(found.id) });
      return;
    }
    if (path === '/api/auth/forgot') {
      if (!this.mailer?.enabled()) throw new HttpError(409, tx('Trip can’t send email here. Ask an admin for a new setup code.'));
      this.fail(keys); // every request counts, whether or not the account exists
      // The answer and its timing are the same either way, so this never says who has an account.
      const { code, setupHash } = newCode(), found = this.store.getUserSecrets(name);
      // Someone who never had a password still has the code an admin gave them; replacing it would let a stranger cancel it.
      if (found?.email && found.passwordHash) {
        this.store.updateUser(found.id, { setupHash, setupExpiresAt: new Date(Date.now() + RESET_MINUTES * 60_000).toISOString() });
        const base = this.mailer.address();
        void this.mail(found.email, codeEmail('reset', { code, link: base && codeLink(base, found.email, code, true) }));
      }
      send(res, 200, { ok: true });
      return;
    }
    if (path === '/api/auth/claim') {
      const found = this.store.getUserSecrets(name);
      const fresh = found?.setupExpiresAt && found.setupExpiresAt > new Date().toISOString();
      if (!verifySecret(normaliseCode(field(body, 'setupCode', 20)), fresh ? found.setupHash : undefined) || !found) { this.fail(keys); this.onFailure?.(address); throw new HttpError(401, tx('That setup code doesn’t match or has expired. Ask an admin for a new one.')); }
      const user = this.store.updateUser(found.id, { passwordHash: hashSecret(password(body)), setupHash: null, setupExpiresAt: null })!;
      this.store.deleteUserSessions(user.id);
      this.startSession(req, res, user);
      this.onAuthenticated?.(user, address, found.passwordHash ? 'password_reset' : 'account_claimed');
      send(res, 200, { user });
      return;
    }
    if (path === '/api/auth/password') {
      if (!me) throw new HttpError(401, tx('Sign in first.'));
      const found = this.store.getUserSecrets(me.email ?? me.name);
      if (!found || !verifySecret(field(body, 'currentPassword', 200), found.passwordHash)) { this.fail(keys); throw new HttpError(401, tx('Your current password doesn’t match.')); }
      this.store.updateUser(me.id, { passwordHash: hashSecret(password(body)) });
      const token = this.token(req);
      this.store.deleteUserSessions(me.id, token ? sha(token) : undefined); // signs out every other device
      send(res, 200, { ok: true });
      return;
    }
    throw new HttpError(404, tx('Not found'));
  }

  /** Sends, and says how it went. Never throws for a mail server's refusal, which Admin shows too. */
  private async mail(to: string, email: Parameters<Mailer['send']>[1]): Promise<{ ok: boolean; to: string; error?: string }> {
    try { await this.mailer!.send(to, email); return { ok: true, to }; }
    catch (error) { if (!(error instanceof MailError)) console.warn('Trip email:', error); return { ok: false, to, error: error instanceof MailError ? tlog(error.message) : tl('Internal server error') }; }
  }

  /** Emails a setup code an admin just made. undefined when email is off, so the admin passes the code on. */
  private async mailCode(req: IncomingMessage, kind: 'invite' | 'code', user: AppUser, me: AppUser, code: string) {
    if (!this.mailer?.enabled() || !user.email) return undefined;
    // With no address set, the one this admin is using. Only signed-in admins get here, so a visitor can't choose it.
    const origin = String(req.headers.origin ?? ''), base = this.mailer.address() ?? (/^https?:\/\/[^/\s]+$/.test(origin) ? origin : undefined);
    return this.mail(user.email, codeEmail(kind, { code, inviter: me.displayName || me.name, link: base && codeLink(base, user.email, code) }));
  }

  /** Who Cloudflare Access says is visiting. Off until the first admin exists, as for the provider below. */
  private async accessEmail(req: IncomingMessage): Promise<string | null> { return this.disabled || this.needsFirstAdmin ? null : await this.access?.email(req) ?? null; }

  /** Only people an admin has added get in, matched by email. */
  private async accessSignIn(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (this.needsFirstAdmin || !this.access?.enabled()) throw new HttpError(409, tx('That way of signing in is off.'));
    const email = await this.accessEmail(req);
    if (!email) throw new HttpError(401, tx('Cloudflare didn’t say who you are. Reload the page, or sign in with your password.'));
    const user = this.store.listUsers().find(u => u.email?.toLowerCase() === email);
    if (!user) {
      this.access.problem(tx('Cloudflare let in someone no Trip account has the email of.'));
      throw new HttpError(403, tx('Nobody in Trip has that email address. Ask an admin to add you.'));
    }
    this.startSession(req, res, user);
    this.access.lastOkAt = new Date().toISOString();
    this.onAuthenticated?.(user, this.clientAddress(req), 'sign_in');
    send(res, 200, { user });
  }

  /** For Admin: ready or what is missing, and who Cloudflare says this very visit is. */
  private async accessStatus(req: IncomingMessage) {
    const setup = this.access?.setup(), visitor = await this.accessEmail(req), last = this.access?.lastError;
    return { enabled: !!this.access?.enabled(), problem: setup?.problem ?? null, visitor, lastOkAt: this.access?.lastOkAt ?? null, lastError: last ? { ...last, message: tlog(last.message) } : null };
  }

  /** The provider's name for the button. Off until the first admin exists, who always has a password to get back in with. */
  private ssoName(): string | null { return this.disabled || this.needsFirstAdmin ? null : this.oidc?.name() ?? null; }

  private async ssoStart(req: IncomingMessage, res: ServerResponse, body: Record<string, unknown>): Promise<void> {
    if (!this.ssoName()) throw new HttpError(409, tx('That way of signing in is off.'));
    // The browser says which address it opened Trip at; behind a proxy the server can't tell. The provider only accepts addresses registered with it.
    const origin = String(req.headers.origin ?? '');
    if (!/^https?:\/\/[^/\s]+$/.test(origin)) throw new HttpError(400, tx('Validation failed'));
    try {
      const { url, state } = await this.oidc!.start(origin, body.to);
      res.setHeader('set-cookie', `${SSO_COOKIE}=${state}; Path=/api/auth/sso; HttpOnly; SameSite=Lax; Max-Age=600${origin.startsWith('https:') ? '; Secure' : ''}`);
      send(res, 200, { url });
    } catch (error) {
      if (!(error instanceof OidcError)) throw error;
      this.oidc!.problem(error.message);
      throw new HttpError(503, tx('The sign-in provider can’t be used right now. Sign in with your password, or ask an admin to check it.'));
    }
  }

  /** The provider sends the browser back here. Only people an admin has added get in, matched by email. */
  private async ssoCallback(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const go = (to: string) => {
      res.appendHeader('set-cookie', `${SSO_COOKIE}=; Path=/api/auth/sso; HttpOnly; SameSite=Lax; Max-Age=0`);
      res.writeHead(302, { location: to, 'cache-control': 'no-store' }).end();
    };
    let to = '/';
    try {
      if (!this.ssoName()) throw new OidcError('off', 'is off.');
      const account = await this.oidc!.finish(new URL(req.url ?? '/', 'http://localhost').searchParams, this.token(req, SSO_COOKIE));
      to = account.to;
      const user = this.store.listUsers().find(u => u.email?.toLowerCase() === account.email);
      if (!user) throw new OidcError('unknown', 'signed in someone no Trip account has the email of.', to);
      this.startSession(req, res, user, account.secure || undefined);
      this.oidc!.lastOkAt = new Date().toISOString();
      this.onAuthenticated?.(user, this.clientAddress(req), 'sign_in');
      go(to);
    } catch (error) {
      if (!(error instanceof OidcError)) throw error;
      this.oidc?.problem(error.message);
      const back = new URL(landing(error.to), 'http://localhost');
      back.searchParams.set('sso', error.code);
      go(back.pathname + back.search);
    }
  }

  private saveProfile(user: AppUser, patch: { email?: string | null; displayName?: string | null }): AppUser { return saveProfileFor(this.store, this.onEmailChange, user, patch); }

  private async usersRoute(req: IncomingMessage, res: ServerResponse, path: string, me: AppUser): Promise<void> {
    const setup = () => { return { ...newCode(), setupExpiresAt: new Date(Date.now() + SETUP_DAYS * 864e5).toISOString() }; };
    if (path === '/api/admin/users') {
      if (req.method === 'GET') { send(res, 200, { users: this.store.listUsers(), me: me.id }); return; }
      if (req.method !== 'POST') throw new HttpError(405, tx('Method not allowed'));
      const body = await readBody(req);
      const role = body.role === undefined ? 'member' : body.role;
      if (!ROLES.has(role as UserRole)) throw new HttpError(400, tx('Choose admin or member.'));
      const { code, ...hashes } = setup();
      let user: AppUser;
      const account = withEmail({ ...body, email: body.email ?? body.name });
      try { user = this.store.createUser({ name: account.email, ...account, role: role as UserRole, ...hashes }); }
      catch (error) { if (error instanceof RangeError) throw new HttpError(409, /email/.test(error.message) ? tx('Someone else already has this email.') : tx('A person with this name already exists.')); throw error; }
      if (user.email) this.onEmailChange?.(user.email, '');
      send(res, 201, { user, setupCode: code, email: await this.mailCode(req, 'invite', user, me, code) });
      return;
    }
    const id = decodeURIComponent(path.slice('/api/admin/users/'.length));
    const user = this.store.getUser(id);
    if (!user) throw new HttpError(404, tx('Not found'));
    if (req.method === 'DELETE') {
      // An admin can never lock themselves out.
      if (user.id === me.id) throw new HttpError(400, tx('You can’t remove yourself.'));
      if (user.role === 'admin' && this.adminCount() <= 1) throw new HttpError(400, tx('Keep at least one admin.'));
      this.store.deleteUser(user.id);
      if (user.email) this.onEmailChange?.('', user.email);
      res.writeHead(204, { 'cache-control': 'no-store' }).end();
      return;
    }
    if (req.method !== 'PATCH') throw new HttpError(405, tx('Method not allowed'));
    const body = await readBody(req);
    if (Object.keys(body).length === 0 || Object.keys(body).some(k => !['role', 'newSetupCode', 'email', 'displayName'].includes(k))) throw new HttpError(400, tx('Validation failed'));
    const details = profile(body);
    if (body.role !== undefined) {
      if (!ROLES.has(body.role as UserRole)) throw new HttpError(400, tx('Choose admin or member.'));
      if (body.role !== 'admin' && user.id === me.id) throw new HttpError(400, tx('You can’t take away your own admin role.'));
      if (body.role !== 'admin' && user.role === 'admin' && this.adminCount() <= 1) throw new HttpError(400, tx('Keep at least one admin.'));
    }
    let code: string | undefined;
    if (body.newSetupCode === true) {
      if (user.id === me.id) throw new HttpError(400, tx('Change your own password in Settings.'));
      const { code: fresh, ...hashes } = setup();
      code = fresh;
      this.store.updateUser(user.id, { ...hashes, passwordHash: null });
      this.store.deleteUserSessions(user.id);
      for (const key of this.store.listApiKeys(user.id)) this.store.deleteApiKey(user.id, key.id);
    } else if (body.newSetupCode !== undefined) throw new HttpError(400, tx('Validation failed'));
    this.saveProfile(user, details);
    const updated = this.store.updateUser(user.id, body.role ? { role: body.role as UserRole } : {});
    send(res, 200, { user: updated, ...(code ? { setupCode: code, email: await this.mailCode(req, user.hasPassword ? 'code' : 'invite', updated!, me, code) } : {}) });
  }
}

/** Saves a new email or display name; an email change is passed on so Cloudflare Access can follow it. */
function saveProfileFor(store: UserStore, onEmailChange: AuthOptions['onEmailChange'], user: AppUser, patch: { email?: string | null; displayName?: string | null }): AppUser {
  if (patch.email === undefined && patch.displayName === undefined) return user;
  let updated: AppUser;
  try { updated = store.updateUser(user.id, patch)!; }
  catch (error) { if (error instanceof RangeError) throw new HttpError(409, tx('Someone else already has this email.')); throw error; }
  if (patch.email !== undefined && (patch.email || '') !== (user.email || '')) onEmailChange?.(patch.email || '', user.email || '');
  return updated;
}

/** New accounts sign in with their email address, so it is required. */
function withEmail(body: Record<string, unknown>): { email: string; displayName?: string | null } {
  const { email, displayName } = profile(body);
  if (!email) throw new HttpError(400, tx('Enter a valid email address.'));
  return { email, displayName };
}

/** Optional email and display name: missing leaves them, blank or null clears them. */
function profile(body: Record<string, unknown>): { email?: string | null; displayName?: string | null } {
  const out: { email?: string | null; displayName?: string | null } = {};
  for (const [key, max] of [['email', 254], ['displayName', 60]] as const) {
    const value = body[key];
    if (value === undefined) continue;
    if (value !== null && typeof value !== 'string') throw new HttpError(400, tx('Validation failed'));
    const text = (value ?? '').trim();
    if (text.length > max) throw new HttpError(400, tx('Validation failed'));
    if (key === 'email' && text && !/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(text)) throw new HttpError(400, tx('Enter a valid email address.'));
    out[key] = text ? (key === 'email' ? text.toLowerCase() : text) : null;
  }
  return out;
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') throw new HttpError(415, tx('Content-Type must be application/json'));
  let size = 0; const chunks: Buffer[] = [];
  for await (const chunk of req) { size += chunk.length; if (size > 16 * 1024) throw new HttpError(413, tx('Request body is too large')); chunks.push(Buffer.from(chunk)); }
  let body: unknown;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, tx('Invalid JSON request body')); }
  if (!body || typeof body !== 'object' || Array.isArray(body) || ![Object.prototype, null].includes(Object.getPrototypeOf(body))) throw new HttpError(400, tx('Validation failed'));
  return body as Record<string, unknown>;
}

function field(body: Record<string, unknown>, key: string, max: number): string {
  const value = body[key];
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new HttpError(400, tx('Fill in {field}.', { field: key }));
  return value.trim();
}

function password(body: Record<string, unknown>): string {
  const value = body.newPassword;
  if (typeof value !== 'string' || value.length < 10 || value.length > 200) throw new HttpError(400, tx('Use a password of at least 10 characters.'));
  return value;
}

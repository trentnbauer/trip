import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from './app.ts';
import { Auth } from './auth.ts';
import { codeEmail, updateEmail, type Email } from './emails.ts';
import { appAddress, codeLink, mailConfig, MailError, Mailer } from './mailer.ts';
import type { ReleasesInfo } from './releases.ts';
import { createSecretBox, SettingsService } from './settings.ts';
import { openTripStore } from './trips/store.ts';
import { emailUpdate, isNewer } from './update-email.ts';

const pw = (tag: string) => [tag, 'words', 'for', 'testing'].join('-');
const base = { SMTP_HOST: 'smtp.example.com', SMTP_FROM: 'trip@example.com' };

/** Records instead of sending; the real sending is tested against a real mail server in docker/smtp/test.sh. */
class FakeMailer extends Mailer {
  sent: Array<Email & { to: string }> = []; on = true; refuse = false; base?: string = 'https://trip.example.com';
  constructor() { super(() => ({})); }
  enabled() { return this.on; }
  address() { return this.base; }
  async send(to: string, email: Email) { if (this.refuse) throw new MailError('The mail server is full.'); this.sent.push({ to, ...email }); }
}

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'trip-mail-')), store = openTripStore(join(dir, 'trips.sqlite')), mailer = new FakeMailer(), events: string[] = [];
  const auth = new Auth({ store, mailer, onAuthenticated: (_u, _ip, event) => events.push(event) });
  const server = createServer(createHandler({ tripStore: store, auth })).listen(0);
  await new Promise(r => server.once('listening', r));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = async (path: string, body?: unknown, cookie = '', method = body === undefined ? 'GET' : 'POST') => {
    const res = await fetch(origin + path, { method, headers: { 'content-type': 'application/json', origin, cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() as any, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
  };
  const admin = (await call('/api/auth/setup', { name: 'ada@example.com', displayName: 'Ada', newPassword: pw('a') })).cookie;
  return { store, mailer, events, origin, call, admin, done: () => { server.close(); store.close(); rmSync(dir, { recursive: true, force: true }); } };
}
const linkIn = (text: string) => { const m = /(https?:\/\/\S+)\/#(\S+)/.exec(text)!; return { base: m[1], ...Object.fromEntries(new URLSearchParams(m[2])) } as Record<string, string>; };

test('email is on once it has a server, a sender and, with a username, a password', () => {
  assert.equal(mailConfig({}), undefined);
  assert.equal(mailConfig({ SMTP_HOST: 'smtp.example.com' }), undefined);
  assert.equal(mailConfig({ ...base, SMTP_USER: 'me' }), undefined);
  assert.deepEqual([mailConfig(base)!.security, mailConfig(base)!.port], ['starttls', 587]);
  assert.equal(mailConfig({ ...base, SMTP_SECURITY: 'ssl' })!.port, 465);
  assert.equal(mailConfig({ ...base, SMTP_SECURITY: 'tpyo' })!.security, 'starttls', 'a misspelt value never turns encryption off');
});

test('links use the saved address, else the tunnel hostname, and keep the code out of server logs', () => {
  assert.equal(appAddress({ APP_URL: 'https://a.example.com/', APP_HOSTNAME: 'b.example.com' }), 'https://a.example.com');
  assert.equal(appAddress({ APP_HOSTNAME: 'b.example.com' }), 'https://b.example.com');
  assert.equal(appAddress({}), undefined);
  assert.equal(appAddress({ APP_URL: 'javascript:alert(1)' }), undefined);
  const url = new URL(codeLink('https://a.example.com', 'o+x@example.com', 'ABCD-EFGH'));
  assert.equal(url.pathname + url.search, '/');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(url.hash.slice(1))), { setup: 'ABCD-EFGH', email: 'o+x@example.com' });
});

test('a mail server that can’t be reached is reported, and kept for Admin', async () => {
  const mailer = new Mailer(() => ({ ...base, SMTP_HOST: '127.0.0.1', SMTP_PORT: '1' })), warn = console.warn;
  console.warn = () => {};
  try { await assert.rejects(mailer.send('a@example.com', codeEmail('invite', { code: 'X', inviter: 'Ada' })), /Couldn’t send through 127\.0\.0\.1:1/); }
  finally { console.warn = warn; }
  assert.match(mailer.lastError!.message, /Couldn’t send/);
  await assert.rejects(new Mailer(() => ({})).send('a@example.com', codeEmail('reset', { code: 'X' })), MailError);
});

test('text from people and GitHub can’t add HTML to an email', () => {
  const invite = codeEmail('invite', { code: 'ABCD-EFGH', inviter: '<img src=x>' });
  assert.ok(!invite.html.includes('<img src=x>') && invite.html.includes('&lt;img src=x&gt;'));
  const update = updateEmail({ version: '2.0.0', current: '1.0.0', changes: ['<script>x</script>', ...Array(20).fill('A fix')], url: 'https://github.com/x' });
  assert.ok(!update.html.includes('<script>'));
  assert.match(update.text, /And 6 more/);
});

test('adding someone emails an invite whose link sets up their account', async () => {
  const { mailer, call, admin, events, done } = await setup();
  try {
    const added = await call('/api/admin/users', { email: 'bo@example.com' }, admin);
    assert.deepEqual(added.body.email, { ok: true, to: 'bo@example.com' });
    const [mail] = mailer.sent, link = linkIn(mail.text);
    assert.equal(mail.to, 'bo@example.com');
    assert.match(mail.html, /Ada invited you to Trip/);
    assert.deepEqual(link, { base: 'https://trip.example.com', setup: added.body.setupCode, email: 'bo@example.com' });
    assert.equal((await call('/api/auth/claim', { name: link.email, setupCode: link.setup, newPassword: pw('b') })).status, 200);
    assert.equal(events.at(-1), 'account_claimed');

    mailer.base = undefined; mailer.refuse = true;
    const refused = (await call('/api/admin/users', { email: 'cy@example.com' }, admin)).body;
    assert.deepEqual(refused.email, { ok: false, to: 'cy@example.com', error: 'The mail server is full.' });
    assert.ok(refused.setupCode, 'the person is added and the code shown even when the email fails');
    mailer.on = false;
    const quiet = await call('/api/admin/users', { email: 'di@example.com' }, admin);
    assert.equal(quiet.status, 201);
    assert.equal(quiet.body.email, undefined);
  } finally { done(); }
});

test('with no address saved, an invite links to the one the admin is using, and a reset has no link', async () => {
  const { mailer, origin, call, admin, done } = await setup();
  try {
    mailer.base = undefined;
    await call('/api/admin/users', { email: 'bo@example.com' }, admin);
    assert.equal(linkIn(mailer.sent[0].text).base, origin);
    await call('/api/auth/forgot', { name: 'ada@example.com' });
    assert.equal(mailer.sent[1].to, 'ada@example.com');
    assert.doesNotMatch(mailer.sent[1].text, /https?:/);
    assert.match(mailer.sent[1].text, /[A-Z0-9]{4}-[A-Z0-9]{4}/);
  } finally { done(); }
});

test('a forgotten password: the old one works until the code is used, once, and other devices are signed out', async () => {
  const { store, mailer, call, admin, events, done } = await setup();
  try {
    // Wrong guesses first, as people do: they must not block the way back in.
    for (let i = 0; i < 6; i++) await call('/api/auth/login', { name: 'ada@example.com', password: pw('wrong') });
    assert.equal((await call('/api/auth/login', { name: 'ada@example.com', password: pw('a') })).status, 429);
    assert.deepEqual((await call('/api/auth/forgot', { name: 'Ada@Example.com' })).body, { ok: true });
    const link = linkIn(mailer.sent[0].text);
    assert.equal(link.email, 'ada@example.com');
    const user = store.listUsers()[0];
    assert.deepEqual([user.hasPassword, user.setupPending], [true, false], 'asking changes nothing by itself');
    assert.equal((await call('/api/auth/me', undefined, admin)).body.user.email, 'ada@example.com');
    const expires = Date.parse(store.getUserSecrets('ada@example.com')!.setupExpiresAt!) - Date.now();
    assert.ok(expires > 0 && expires <= 3_600_000);

    const claim = { name: link.email, setupCode: link.reset, newPassword: pw('new') };
    assert.equal((await call('/api/auth/claim', claim)).status, 200);
    assert.equal(events.at(-1), 'password_reset');
    assert.equal((await call('/api/auth/me', undefined, admin)).body.user, null);
    assert.equal((await call('/api/auth/claim', claim)).status, 401, 'the code works once');
  } finally { done(); }
});

test('asking for a reset never says who has an account, sends nothing to people without a password, and is limited', async () => {
  const { store, mailer, call, admin, done } = await setup();
  try {
    await call('/api/admin/users', { email: 'bo@example.com' }, admin);
    const invited = store.getUserSecrets('bo@example.com')!.setupHash;
    mailer.sent = [];
    assert.deepEqual((await call('/api/auth/forgot', { name: 'nobody@example.com' })).body, { ok: true });
    assert.deepEqual((await call('/api/auth/forgot', { name: 'bo@example.com' })).body, { ok: true });
    assert.equal(mailer.sent.length, 0);
    assert.equal(store.getUserSecrets('bo@example.com')!.setupHash, invited, 'a stranger can’t cancel an invite');
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await call('/api/auth/forgot', { name: 'ada@example.com' })).status);
    assert.deepEqual(codes, [200, 200, 200, 429]);
    mailer.on = false;
    assert.equal((await call('/api/auth/me')).body.mail, false);
  } finally { done(); }
});

test('only admins see the email status and send a test, which goes to themselves', async () => {
  const { mailer, call, admin, done } = await setup();
  try {
    const added = (await call('/api/admin/users', { email: 'bo@example.com' }, admin)).body;
    const bo = (await call('/api/auth/claim', { name: 'bo@example.com', setupCode: added.setupCode, newPassword: pw('b') })).cookie;
    assert.equal((await call('/api/admin/email', undefined, bo)).status, 403);
    assert.equal((await call('/api/admin/email/test', {}, bo)).status, 403);
    assert.equal((await call('/api/admin/email', undefined, admin)).body.enabled, true);
    assert.deepEqual((await call('/api/admin/email/test', {}, admin)).body, { ok: true, to: 'ada@example.com' });
    assert.equal(mailer.sent.at(-1)!.to, 'ada@example.com');
  } finally { done(); }
});

test('SMTP settings are checked, the password stays write-only and goes when the server changes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-mail-')), store = openTripStore(join(dir, 'trips.sqlite'));
  try {
    const service = new SettingsService(store, {}, createSecretBox({ APP_SECRET_KEY: 'k'.repeat(32) }, dir));
    for (const bad of [{ SMTP_HOST: 'https://smtp.example.com' }, { SMTP_PORT: '70000' }, { SMTP_SECURITY: 'off' }, { SMTP_FROM: 'Trip <a@b.c>' }, { APP_URL: 'trip.example.com' }, { APP_URL: 'https://x.example.com/path' }]) assert.throws(() => service.save(bad), RangeError, JSON.stringify(bad));
    service.save({ ...base, SMTP_USER: 'me', SMTP_PASSWORD: pw('smtp'), APP_URL: 'https://trip.example.com/' });
    assert.equal(service.effective().APP_URL, 'https://trip.example.com');
    assert.ok(mailConfig(service.effective()));
    assert.ok(!JSON.stringify(service.views()).includes(pw('smtp')));
    service.save({ SMTP_DISABLE: 'true' });
    assert.equal(mailConfig(service.effective()), undefined);
    service.save({ SMTP_DISABLE: null });
    assert.ok(mailConfig(service.effective()), 'turning it back on needs nothing typed');
    service.save({ SMTP_HOST: 'other.example.com' });
    assert.equal(service.effective().SMTP_PASSWORD, undefined);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('admins hear about a new version once, at most once a day, and a failed send is tried again', async () => {
  const { store, mailer, call, admin, done } = await setup(), warn = console.warn;
  try {
    await call('/api/admin/users', { email: 'bo@example.com' }, admin);
    mailer.sent = [];
    const release = (name: string, ...items: string[]) => ({ name, date: '', url: 'https://github.com/x/' + name, items });
    let list = [release('v1.1.0', 'New thing'), release('v1.0.1', 'A fix'), release('v0.9.0', 'Old')], on = true;
    const hour = 3_600_000, start = Date.now(), check = (hours: number) => emailUpdate({ version: '1.0.0', releases: async (): Promise<ReleasesInfo> => ({ current: '1.0.0', releases: list, all: list, source: 'github' }), mailer, store, on: () => on }, start + hours * hour);

    on = false; await check(0); assert.equal(mailer.sent.length, 0);
    on = true; mailer.refuse = true; await check(0); mailer.refuse = false;
    await check(1);
    assert.deepEqual(mailer.sent.map(m => m.to), ['ada@example.com'], 'admins only');
    assert.match(mailer.sent[0].text, /Trip 1\.1\.0 is out[\s\S]*- New thing\n- A fix\n/);
    assert.ok(!mailer.sent[0].text.includes('Old'));
    await check(48); assert.equal(mailer.sent.length, 1, 'the same version is never sent twice');
    list = [release('v1.2.0', 'Another'), ...list];
    await check(5); assert.equal(mailer.sent.length, 1, 'not within a day');
    await check(25); assert.equal(mailer.sent.length, 2);
    list = [release('Trip v1.3.0', 'Named'), ...list];
    await check(50); await check(75); assert.equal(mailer.sent.length, 3, 'nor one whose name has a space');
    console.warn = () => {};
    await emailUpdate({ version: '1.0.0', releases: async () => { throw new Error('offline'); }, mailer, store, on: () => true }, start + 120 * hour);
  } finally { console.warn = warn; done(); }
  assert.deepEqual([isNewer('v1.10.0', '1.9.9'), isNewer('v1.0.0', '1.0.0'), isNewer('v1.0.0', '2.0.0'), isNewer('v1.0.0', 'dev')], [true, false, false, false]);
});

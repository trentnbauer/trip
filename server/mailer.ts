// Outgoing email over SMTP. The settings are Garage's (SMTP_*), read on every send so a change in Admin applies at once.
import { fileURLToPath } from 'node:url';
import { createTransport } from 'nodemailer';
import { tx } from '../lib/i18n.ts';
import type { Email } from './emails.ts';

export interface MailConfig { host: string; port: number; security: 'starttls' | 'ssl' | 'none'; user: string; pass: string; from: string; fromName: string }

/** The mail server, or undefined while email is off or half filled in. */
export function mailConfig(e: Record<string, string | undefined>): MailConfig | undefined {
  if (!e.SMTP_HOST || !e.SMTP_FROM || (e.SMTP_USER && !e.SMTP_PASSWORD)) return undefined;
  const security = e.SMTP_SECURITY === 'ssl' || e.SMTP_SECURITY === 'none' ? e.SMTP_SECURITY : 'starttls';
  return { host: e.SMTP_HOST, port: Number(e.SMTP_PORT) || (security === 'ssl' ? 465 : 587), security, user: e.SMTP_USER ?? '', pass: e.SMTP_PASSWORD ?? '', from: e.SMTP_FROM, fromName: e.SMTP_FROM_NAME || 'Trip' };
}

/** Trip's own address for links: APP_URL, else the tunnel's hostname. Never taken from a visitor's request, who could point it elsewhere. */
export function appAddress(e: Record<string, string | undefined>): string | undefined {
  const raw = e.APP_URL || (e.APP_HOSTNAME ? 'https://' + e.APP_HOSTNAME.replace(/^https?:\/\//, '') : '');
  try { const url = new URL(raw); return /^https?:$/.test(url.protocol) ? url.origin : undefined; } catch { return undefined; }
}

/** Opens Trip with the email address and code filled in. After the #, so neither reaches a server or proxy log. */
export const codeLink = (base: string, email: string, code: string, reset = false) => `${base}/#${new URLSearchParams({ [reset ? 'reset' : 'setup']: code, email })}`;

/** Its message is English and safe to show an admin (tlog). */
export class MailError extends Error {}

export class Mailer {
  lastOkAt: string | null = null;
  lastError: { at: string; message: string } | null = null;
  private settings: () => Record<string, string | undefined>;
  constructor(settings: () => Record<string, string | undefined>) { this.settings = settings; }

  enabled(): boolean { return !!mailConfig(this.settings()); }
  address(): string | undefined { return appAddress(this.settings()); }

  /** Sends to one person. Throws MailError, and keeps it for Admin. */
  async send(to: string, email: Email): Promise<void> {
    const c = mailConfig(this.settings());
    if (!c) throw new MailError(tx('Email isn’t set up.'));
    const transport = createTransport({
      host: c.host, port: c.port, secure: c.security === 'ssl', requireTLS: c.security === 'starttls', ignoreTLS: c.security === 'none',
      ...(c.user ? { auth: { user: c.user, pass: c.pass } } : {}),
      connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000,
    });
    try {
      await transport.sendMail({ from: { name: c.fromName, address: c.from }, to: { name: '', address: to }, ...email,
        attachments: [{ filename: 'trip.png', path: fileURLToPath(new URL('../web/email-icon.png', import.meta.url)), cid: 'trip-icon', contentDisposition: 'inline' }] });
      this.lastOkAt = new Date().toISOString();
    } catch (error) {
      const e = error as Error & { code?: string; response?: string }, details = (e.response || e.message).replace(/\s+/g, ' ').slice(0, 300);
      const message = e.code === 'EAUTH' ? tx('The mail server refused the username or password ({details}).', { details })
        : tx('Couldn’t send through {host}:{port} ({details}).', { host: c.host, port: c.port, details });
      this.lastError = { at: new Date().toISOString(), message };
      console.warn('Trip email:', message);
      throw new MailError(message);
    } finally { transport.close(); }
  }
}

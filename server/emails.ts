// The HTML of each email Trip sends, adapted from Garage's server/emails.js. Email-safe: nested presentation tables and
// inline styles only. mailer.ts always sends a plain-text part beside it, and attaches the icon to the email itself (cid:),
// since Trip's own address is often behind Cloudflare Access.
import { tl } from '../lib/i18n.ts';

const C = { bg: '#0b0b0b', card: '#151515', inset: '#1d1d1d', line: '#232323', fg: '#f2f2f2', body: '#d0d0d0', mut: '#8f8f8f', acc: '#ececec' };
const SANS = "'Geist',Helvetica,Arial,sans-serif", SERIF = "'Newsreader',Georgia,serif", MONO = "'JetBrains Mono',monospace";
const T = 'role="presentation" cellpadding="0" cellspacing="0" border="0"';

export interface Email { subject: string; text: string; html: string }

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const button = (href: string, text: string) => `<table ${T} width="100%" style="margin-top:20px"><tr><td align="center" valign="middle" style="background:${C.acc};border-radius:999px"><a href="${esc(href)}" style="display:block;padding:14px 28px;font:600 14px/20px ${SANS};color:${C.bg};text-decoration:none;text-align:center">${esc(text)}</a></td></tr></table>`;
const para = (text: string) => `<div style="font-size:15px;line-height:1.6;color:${C.body}">${esc(text)}</div>`;

/** The shared frame: icon, card (kicker, title, body). footer: only small print, such as why someone got this; the message itself goes in the card. */
function shell(o: { subject: string; kicker: string; title: string; body: string; footer?: string }): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark"><meta name="supported-color-schemes" content="dark">
<link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&amp;family=JetBrains+Mono:wght@400;600;700&amp;family=Newsreader:wght@600&amp;display=swap" rel="stylesheet"><title>${esc(o.subject)}</title></head>
<body style="margin:0;padding:0;background:${C.bg}">
<table ${T} width="100%" style="width:100%;background:${C.bg}"><tr><td align="center" style="padding:32px 20px">
<table ${T} width="600" style="width:100%;max-width:600px;font-family:${SANS};color:${C.fg}">
<tr><td style="padding:0 4px 20px"><table ${T}><tr><td style="padding-right:10px"><img src="cid:trip-icon" width="28" height="28" alt="" style="display:block"></td><td style="font:700 12px ${MONO};letter-spacing:.14em;color:${C.mut};text-transform:uppercase">Trip</td></tr></table></td></tr>
<tr><td style="background:${C.card};border:1px solid ${C.line};border-radius:20px;padding:32px">
<div style="font:600 12px ${MONO};letter-spacing:.14em;text-transform:uppercase;color:${C.mut}">${esc(o.kicker)}</div>
<div style="font:600 32px/1.15 ${SERIF};color:${C.fg};margin:10px 0 14px;overflow-wrap:anywhere">${esc(o.title)}</div>
${o.body}
</td></tr>
${o.footer ? `<tr><td style="padding:20px 4px 0;font-size:12px;line-height:1.6;color:${C.mut}">${esc(o.footer)}</td></tr>` : ''}
</table></td></tr></table></body></html>`;
}

/**
 * A one-time setup code: for a new person (invite), from an admin to someone who had a password (code), or asked for on
 * the sign-in screen (reset). link opens Trip with the email address and code filled in; without it the code is typed.
 */
export function codeEmail(kind: 'invite' | 'code' | 'reset', o: { code: string; link?: string; inviter?: string }): Email {
  const words = {
    invite: () => ({ subject: tl('You’re invited to Trip'), kicker: tl('You’re invited'), title: tl('{inviter} invited you to Trip', { inviter: o.inviter }),
      intro: tl('Plan road trips on a map, drive them, and keep a record of where you went. This invite works once, for 7 days.'), action: tl('Accept invite'),
      footer: tl('If you weren’t expecting this invite, ignore this email.') }),
    code: () => ({ subject: tl('Set a new Trip password'), kicker: tl('New setup code'), title: tl('Set a new password'),
      intro: tl('{inviter} made you a new setup code. Your old password no longer works. The code works once, for 7 days.', { inviter: o.inviter }), action: tl('Choose a password'), footer: undefined }),
    reset: () => ({ subject: tl('Reset your Trip password'), kicker: tl('Password reset'), title: tl('Choose a new password'),
      intro: tl('Someone asked to reset the password for this email address. The code works once, for 1 hour.'), action: tl('Choose a password'),
      footer: tl('If you didn’t ask for this, ignore this email: your password still works.') }),
  }[kind]();
  const how = tl('On Trip’s sign-in screen, choose “I have a setup code” and enter your email address and this code.');
  const box = `<table ${T} width="100%" style="background:${C.inset};border:1px solid ${C.line};border-radius:14px;margin-top:24px"><tr><td align="center" style="padding:22px 18px;text-align:center">
<div style="font:10px ${MONO};letter-spacing:.12em;text-transform:uppercase;color:${C.mut};margin-bottom:10px">${esc(tl('Your setup code'))}</div>
<div style="font:700 32px ${MONO};letter-spacing:.14em;color:${C.fg}">${esc(o.code)}</div>${o.link ? button(o.link, words.action) : ''}</td></tr></table>`;
  const below = o.link
    ? `${esc(tl('Button not working? Paste this link into your browser:'))}<br><a href="${esc(o.link)}" style="font:12px ${MONO};color:${C.acc};word-break:break-all">${esc(o.link)}</a>`
    : esc(how);
  return {
    subject: words.subject,
    text: [words.title, words.intro, `${tl('Your setup code')}: ${o.code}`, o.link ?? how, words.footer].filter(Boolean).join('\n\n'),
    html: shell({ ...words, body: `${para(words.intro)}${box}<div style="font-size:13px;line-height:1.6;color:${C.mut};margin-top:22px">${below}</div>` }),
  };
}

const MAX_CHANGES = 15;
/** A newer release than the one running. changes: what every release since then brought, newest first. */
export function updateEmail(o: { version: string; current: string; changes: string[]; url: string }): Email {
  const subject = tl('Trip {version} is out', { version: o.version }), intro = tl('You’re running {version}.', { version: o.current });
  const more = o.changes.length - MAX_CHANGES, shown = [...o.changes.slice(0, MAX_CHANGES), ...(more > 0 ? [tl('And {n} more', { n: more })] : [])];
  const footer = tl('Only admins get this, at most once a day. Turn it off in Admin settings › Email.');
  const rows = shown.map(c => `<tr><td style="padding:12px 0;border-top:1px solid ${C.line};font-size:15px;line-height:1.5;color:${C.body}">${esc(c)}</td></tr>`).join('');
  return {
    subject,
    text: [subject, intro, shown.map(c => `- ${c}`).join('\n'), o.url, footer].filter(Boolean).join('\n\n'),
    html: shell({ subject, kicker: tl('Update available'), title: subject, footer, body: `${para(intro)}<table ${T} width="100%" style="margin-top:20px">${rows}</table>${button(o.url, tl('See what’s new'))}` }),
  };
}

export function testEmail(): Email {
  const subject = tl('Trip can send email'), intro = tl('This is the test email you asked for in Admin settings. Nothing else to do.');
  return { subject, text: intro, html: shell({ subject, kicker: tl('Test email'), title: subject, body: para(intro) }) };
}

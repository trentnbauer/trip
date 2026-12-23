# Email

Trip can send email through any mail server that speaks SMTP. It is optional: without it, an admin passes setup codes on by hand.

## What Trip sends

| Email | Who gets it | When |
|---|---|---|
| **Invite** | A person you add | At once, with their setup code and a link that opens Trip with their email address and code filled in. |
| **New setup code** | A person you make a new code for | At once, with the same kind of link. |
| **Password reset** | Someone who presses **Forgot your password?** on the sign-in screen | At once. The code works once, for 1 hour. |
| **Update available** | Every admin with an email address | Once for each new version, and at most one email a day. If several versions come out in a day, the next email covers them together. Trip checks every hour. |

Each email has a plain-text part as well. The code in a link comes after a `#`, so it isn't written to server or proxy logs.

## Setting it up

1. Open **Admin settings › Email** and pick your **Provider**. That fills in the server, port and encryption, and says which password to use. Pick **Other** to type them yourself.
2. Enter the **Username** and **Password**. If the username is an email address, it is also used as the address to send from until you enter another.
3. Fill in **Trip's address**, such as `https://trip.example.com`. Links in emails open it. You can leave it empty if Trip runs its own [Cloudflare Tunnel](Cloudflare-Tunnel): the public hostname is used.
4. Press **Send me a test email**. It goes to your own address.

You can also set all of this in `.env`: see [Environment variables](Environment-variables).

## Providers

| Provider | Server | Port and encryption | Sign in with |
|---|---|---|---|
| Gmail | `smtp.gmail.com` | 587, STARTTLS | Your full address and an app password. Needs 2-Step Verification. |
| iCloud | `smtp.mail.me.com` | 587, STARTTLS | Your full address and an app-specific password. |
| Yahoo | `smtp.mail.yahoo.com` | 465, SSL / TLS | Your full address and an app password. |
| Fastmail | `smtp.fastmail.com` | 465, SSL / TLS | Your full address and an app password. Not on the Basic plan. |
| Microsoft 365 (work or school) | `smtp.office365.com` | 587, STARTTLS | The mailbox's address and password, with authenticated SMTP allowed for that mailbox. |
| SendGrid | `smtp.sendgrid.net` | 587, STARTTLS | The username `apikey` and an API key. |
| Brevo | `smtp-relay.brevo.com` | 587, STARTTLS | The login and SMTP key from **SMTP & API**. |

- **Microsoft 365:** Microsoft is turning password sign-in for SMTP off by default at the end of December 2026. An admin can allow it again, until Microsoft removes it.
- **Outlook.com and Hotmail** addresses don't work. Microsoft no longer lets apps sign in to them with a password, and Trip doesn't support Microsoft's own sign-in for email.

The values come from each provider's documentation (Gmail's from a third-party guide). Trip's email is tested on every change against Mailpit, a real mail server for testing, but not against these providers.

## Turning parts off

- The switch on the **Email** card turns all email off and keeps what you entered.
- The switch on the **Update emails** card turns off only the update emails.

## Good to know

- A forgotten-password request changes nothing until the code is used: the old password keeps working. Using the code signs the person out on their other devices. Their [API keys](API) stay.
- The sign-in screen gives the same answer whether or not an address has an account. Someone who has never set a password gets no reset email; make them a new setup code.
- Without Trip's address, a password reset email has the code but no link, and an invite links to the address the admin is using.
- The password is encrypted, never shown again and left out of backups. Changing the mail server removes it.
- Trip checks the mail server's certificate. For a server with your own certificate authority, mount its certificate and set `NODE_EXTRA_CA_CERTS` to its path.

## When an email doesn't arrive

**Admin settings › Email** shows the last email sent and the last problem since Trip started, with the mail server's own words.

| Problem | What to do |
|---|---|
| The mail server refused the username or password | Most providers need an app password, not your normal one. |
| Couldn't send through … | Check the server, port and encryption. Some internet providers block mail ports. |
| Nothing is wrong, but it isn't there | Check the spam folder. Send from an address your provider lets you use. |

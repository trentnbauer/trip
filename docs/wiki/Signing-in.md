# Signing in

People sign in with their **email address** and a password. A session lasts 30 days on each device.

## The first account

A new server has no accounts. The first person to open it creates one and becomes its **admin**, so do this as soon as Trip is running, before you make it reachable from the internet.

Passwords need at least 10 characters. The display name is optional; other people see it when you share a trip.

## Adding someone

There is no public sign-up. An admin adds each person:

1. In **Admin settings › People & roles**, enter their email address and choose **Member** or **Admin**. Members plan trips. Admins also change server settings, manage people and can see every trip.
2. Trip shows a **setup code** once. If [email](Email) is set up, Trip also emails it with a link that fills it in. Otherwise, give it to them yourself.
3. They open the link, or on the sign-in page they choose **I have a setup code**, enter their email address and the code, and pick a password.

A setup code works once and lasts 7 days. If it runs out, use **New setup code**.

## Your account

In **Settings**, under **Account**, you can change your display name and password, and sign out. Changing your password signs you out on every other device. Only admins can change email addresses, including their own.

Signing out also removes any trip you kept offline on that device, and any recorded drive that hasn't been sent to the server yet.

## With your identity provider

If an admin has set up [single sign-on](Single-sign-on), the sign-in screen has a "Continue with" button too. An admin still adds each person first.

With [Cloudflare sign-in](Cloudflare-Tunnel#cloudflare-sign-in) on, people who came through Cloudflare Access are signed in without a password.

## Forgotten passwords

If [email](Email) is set up, press **Forgot your password?** on the sign-in screen. Trip emails you a code, and a link that fills it in, that works once within 1 hour. Your old password works until you use it.

Otherwise, ask an admin for a new setup code. It ends the old password, signs the person out everywhere and removes their API keys. Their trips stay.

**If the only admin is locked out:**

1. Set `AUTH_DISABLE=true` in `.env` and run `docker compose up -d`. **Everyone who can reach Trip is now an admin**, so do this only while it can't be reached from the internet.
2. In **Admin settings › People & roles**, make a new setup code for the admin's account.
3. Set `AUTH_DISABLE=false`, run `docker compose up -d` again, and use the code on the sign-in page.

## When sign-in is refused

| Message | What it means |
|---|---|
| That email address and password don't match. | Trip gives the same answer for a wrong password and an unknown address. |
| Too many tries. Wait 15 minutes and try again. | Five failures in 15 minutes from one network address (for IPv6, one connection's block of addresses, a `/64`), or for one account. Passwords, setup codes and requests for a reset email are counted separately. |
| This address is temporarily blocked. | [CrowdSec](CrowdSec) or [Fail2Ban](Fail2Ban) has banned the network address. |
| That didn't check out. Try again. | The [Turnstile](Turnstile) challenge wasn't completed. |
| Changes can only be made from Trip’s own pages. | The request came from another website, even one on the same domain. Open Trip at its own address and try there. |

## Not supported yet

Two-factor sign-in and passkeys. The [Cloudflare Tunnel](Cloudflare-Tunnel) can put Cloudflare's own login in front of Trip.

# Turnstile

[Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/) is a challenge that makes sign-in harder for bots. It works whether or not Trip is behind Cloudflare.

## When people see it

| Your setup | Challenge at sign-in |
|---|---|
| [CrowdSec](CrowdSec) or [Fail2Ban](Fail2Ban) is on and working | No |
| CrowdSec or Fail2Ban is on but not answering | Yes, until it answers again |
| Neither is set up | Always |

The challenge appears after pressing **Sign in** the first time. Complete it and press **Sign in** again. It also guards creating the first account and using a setup code.

## Set it up

1. In the Cloudflare dashboard, open **Turnstile** and add a widget. List every hostname people open Trip at.
2. In Trip, open **Admin settings › Security** and paste the widget's **site key** and **secret key** into the *Cloudflare Turnstile* card. It turns on once both are saved, and says whether it is ready or already asking. The switch at the top of the card turns it off and on again without removing the keys.
3. Before you sign out, check it in a private window.

You can set `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` in `.env` instead. The secret key is encrypted, never shown again and left out of backups.

## If Cloudflare can't be reached

*When Cloudflare can't be reached* (`TURNSTILE_FAILURE_ACTION`) decides:

- **Let sign-in through** (`pass`, the default): a password is still needed.
- **Block sign-in** (`block`): nobody can sign in until Cloudflare answers. People already signed in stay signed in.

## Getting back in

If the widget is wrong and nobody can sign in, set `TURNSTILE_DISABLE=true` in `.env` and run `docker compose up -d`. Trip then acts as if no keys were set. Fix the keys and remove the line.

## What is tested

Trip's CI signs in against Cloudflare's real verification service, using Cloudflare's published test keys that always pass or always fail. A real widget in a browser isn't part of that test.

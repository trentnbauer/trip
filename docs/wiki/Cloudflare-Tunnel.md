# Cloudflare Tunnel

Trip can run Cloudflare's connector, `cloudflared`, inside its own container. You can then reach Trip from outside your network with no open ports. You need a domain on a Cloudflare account.

> **Untested against real Cloudflare in CI.** Trip's tests check the setup against a stand-in for Cloudflare's API. After setting it up, check it yourself from outside your network.

## Set it up

Create your admin account first ([Signing in](Signing-in)): the first person to open a new server becomes its admin.

1. In Cloudflare, [create an API token](https://dash.cloudflare.com/profile/api-tokens) (**Custom token**) with these permissions:

   | Scope | Permission | Level | Used for |
   |---|---|---|---|
   | Account | Cloudflare Tunnel | Edit | The tunnel and its route |
   | Zone | DNS | Edit | The DNS record for your hostname |
   | Account | Access: Apps and Policies | Edit | Who can reach the hostname |

   Under **Account Resources** include just your account. Under **Zone Resources** include just the hostname's domain.
2. In Trip, open **Admin settings › Cloudflare Tunnel** and enter your **Account ID**, the **API token** and the **Public hostname**, such as `trip.example.com`.
3. Choose the **Allowed users** (below), press **Save and apply**, then turn on the switch at the top of the card.

Trip then makes the tunnel, puts Cloudflare Access in front of the hostname, and only after that adds the DNS record and connects. *What Trip did last* lists each step.

Trip only changes DNS records it made. If the hostname already has another record, setup stops and says so. If you change the hostname, Trip removes its old record.

## Who can reach it

| Allowed users | What happens |
|---|---|
| **Trip's users** (`users`) | Cloudflare asks for an email address and sends a one-time PIN. Only people with a Trip account get through. Adding or removing someone, or changing their email, updates Cloudflare. |
| **Public** (`public`, the default) | Anyone can open Trip's sign-in page. |

- **Trip's own sign-in always applies.** Passing Cloudflare's login doesn't sign you in to Trip, so *Trip's users* means two steps.
- [Read-only trip links](Sharing-trips) under `/shared` always get through, as they are for people without an account. Trip checks each link itself.
- With *Trip's users*, other apps using the [API](API) also need a Cloudflare Access service token.
- With *Public*, consider [CrowdSec](CrowdSec), [Fail2Ban](Fail2Ban) or [Turnstile](Turnstile).

## Using a tunnel you made yourself

Open **Use a tunnel token instead** and paste the connector token (`TUNNEL_TOKEN`). Trip only runs the connector. Create the route, DNS record and any Access rules in Cloudflare yourself, with the route pointing at `http://127.0.0.1:3000`. If an API token and account ID are also saved, they win.

## Setting it in `.env`

Set `TUNNEL_ENABLED=true`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `APP_HOSTNAME` and `ACCESS_ALLOW`, and Trip does all of this on every start. Values set there are locked in Admin settings. See [Environment variables](Environment-variables).

## Cached pages after an update

Cloudflare can tell browsers to keep Trip's scripts for hours, whatever Trip asks for ([Browser Cache TTL](https://developers.cloudflare.com/cache/how-to/edge-browser-cache-ttl/), 4 hours by default). Trip gives each version of a script its own address, so an update still loads the right ones and nothing needs changing. To have Cloudflare follow Trip's own headers, set **Caching › Configuration › Browser Cache TTL** to **Respect Existing Headers**.

## When it isn't working

The section's dot is red when the tunnel is on but not connected. The page shows the last error and the connector's log. **Test the token** checks that Cloudflare accepts the token for your account; it doesn't check the DNS or Access permissions.

| Message | What to do |
|---|---|
| Cloudflare refused the API token | Check the account ID and the three permissions. |
| No Cloudflare zone found | The domain isn't on this account, or the token doesn't include its zone. |
| Already has a DNS record Trip did not create | Remove that record in Cloudflare, or use another hostname. |
| No Trip account has an email yet | Add an email to your account, or choose **Public**. |
| cloudflared stopped | Trip retries by itself. The log says why. |

To turn it off from outside the app, set `TUNNEL_ENABLED=false` in `.env` and run `docker compose up -d`. This stops the connector and leaves the tunnel, DNS record and Access app in Cloudflare; delete them there if you're finished with them.

## Good to know

- Tokens are encrypted, never shown again and left out of backups. The [env file export](Admin-settings) does include them.
- Trip sees each visitor's real address through its own tunnel, so bans and rate limits apply to the visitor. `CROWDSEC_TRUSTED_PROXIES` isn't needed for it.

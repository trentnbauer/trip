# Fail2Ban

Fail2Ban is an alternative to CrowdSec. It reads a dedicated log containing only failed sign-in timestamps and client IPs, then writes expiring ban markers to a shared volume. Trip checks those markers before handling requests and returns HTTP 403 while a marker is active.

## Run the sidecar

```sh
docker compose -f compose-fail2ban.yaml up -d --build
docker compose -f compose-fail2ban.yaml exec fail2ban fail2ban-client status trip
```

The jail bans an address for 24 hours after 10 failed sign-ins within 15 minutes. The Fail2Ban container has no network access. Its state and Trip's exchange files are held in Docker volumes.

If Trip is behind a reverse proxy, configure the exact trusted proxy addresses using `CROWDSEC_TRUSTED_PROXIES` so the application records the visitor's address rather than the proxy address. The proxy must overwrite or safely append `X-Forwarded-For`.

Set `FAIL2BAN_DISABLE=true` to disable the integration, or use the *Intrusion prevention* switch in Admin settings. The base `compose.yaml` does not run either security sidecar. Use either the CrowdSec or Fail2Ban Compose variant, not both.

**Admin settings › Security** shows the log, the active bans and recent activity. It can't lift a ban, and the thresholds above can't be changed in Trip. If Fail2Ban stops answering, [Turnstile](Turnstile) can take over at sign-in.

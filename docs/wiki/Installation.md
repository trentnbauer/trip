# Installation

You need Docker with the Compose plugin.

```bash
curl -O https://raw.githubusercontent.com/trentnbauer/trip/main/compose.yaml
curl -o .env https://raw.githubusercontent.com/trentnbauer/trip/main/.env.example
docker compose up -d
```

Then open http://localhost:3000. Edit `.env` first if you want another port, a pinned version or your own encryption key (see [Environment variables](Environment-variables)).

The app answers on port `TRIP_PORT` (3000) of this machine, from other devices on your network too. Keep sign-in on, and use a reverse proxy or the Cloudflare tunnel to reach it from the internet.

The container runs as an unprivileged user with a read-only filesystem and no extra Linux capabilities. Your data lives in the `data` and `backups` volumes; keep using the same volumes when you update.

## First steps

1. Open Trip straight away and create the admin account: the first person to open a new server becomes its admin. See [Signing in](Signing-in).
2. In **Settings › Admin settings › Maps & places**, fill in **Identify this app**. Location search and places stay off until you do. See [Admin settings](Admin-settings).
3. The bundled routing service downloads and prepares Australia's roads on first start, which can take up to an hour. Set `OSRM_REGION` in `.env` for another region. Until it is ready, routes are straight-line estimates.

## Updating

```bash
docker compose pull
docker compose up -d
```

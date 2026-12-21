# Installation

You need Docker with the Compose plugin.

```bash
curl -O https://raw.githubusercontent.com/__owner__/__APP__/main/compose.yaml
curl -o .env https://raw.githubusercontent.com/__owner__/__APP__/main/.env.example
docker compose up -d
```

Then open http://localhost:__PORT__. Edit `.env` first if you want another port, a pinned version or your own encryption key (see [Environment variables](Environment-variables)).

The app answers on port `TRIP_PORT` (3000) of this machine, from other devices on your network too. Keep sign-in on, and use a reverse proxy or the Cloudflare tunnel to reach it from the internet.

The container runs as an unprivileged user with a read-only filesystem and no extra Linux capabilities. Your data lives in the `data` and `backups` volumes; keep using the same volumes when you update.

## Updating

```bash
docker compose pull
docker compose up -d
```

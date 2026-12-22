# Self-hosting maps

Trip uses four map services. Out of the box:

- **Routing** (OSRM) runs in the stack, from `compose.yaml`.
- **Location search** (Nominatim), **Places** (Overpass) and **Weather** (Open-Meteo) use public servers. Saving *Identify this app* in **Admin settings › Maps & places** fills them in.

The public servers are free for light use, such as one household planning trips. Run your own if you want nothing to leave your network, or if you use them heavily. Each one keeps a copy of OpenStreetMap for your region, so **plan the disk space first**.

> **Untested:** Trip's CI tests only the bundled OSRM (`scripts/osrm-test.sh`). The Nominatim and Overpass setups below follow those projects' own images and are not tested by Trip. The sizes are rough guides; check each project's documentation for current figures.

## Storage and memory

These are rough figures for **Australia** (Geofabrik extract about 1 GB) and for the **whole planet** (about 80 GB). A smaller region, such as one state, needs much less. Use an SSD: imports on spinning disks can take days.

| Service | Disk, Australia | Memory while importing | First start, Australia | Disk, whole planet |
|---|---|---|---|---|
| Routing: OSRM (bundled) | 5–10 GB | 4–8 GB | up to an hour | 300+ GB, with 64+ GB memory |
| Location search: Nominatim | 20–40 GB | 4 GB at least, 8 GB better | 2–6 hours | about 1 TB, with 64+ GB memory |
| Places: Overpass | 10–20 GB | 2–4 GB | 1–3 hours | 300+ GB |
| Weather: Open-Meteo | not worth it | | | |

- The figures cover the prepared database and the downloaded extract. You need some free space on top while importing.
- After the first start, the services answer from disk. Day to day, they need far less memory than during the import.
- **Weather:** Open-Meteo can be self-hosted, but it keeps downloading new weather-model data every few hours. That is tens to hundreds of GB, depending on the models. The public server is free, needs no key and sends no personal data, so keep it.

## Routing (already bundled)

`compose.yaml` downloads `OSRM_REGION` and prepares it on first start. Set the region in `.env`:

```
OSRM_REGION=australia-oceania/australia
```

Use any Geofabrik path, such as `europe/germany`, or an `https://` link to a `.osm.pbf` file. `OSRM_REGION=off` turns it off. To refresh the roads, remove the `osrm` volume and restart.

## Location search and places

Add both services next to `compose.yaml`, in a file named `compose.override.yaml`. Docker Compose reads that file automatically. Use the same region as OSRM so the three agree.

```yaml
services:
  nominatim:
    image: mediagis/nominatim:5.3.3
    restart: unless-stopped
    environment:
      PBF_URL: https://download.geofabrik.de/australia-oceania/australia-latest.osm.pbf
      REPLICATION_URL: https://download.geofabrik.de/australia-oceania/australia-updates/
    volumes:
      - nominatim:/var/lib/postgresql/16/main
    shm_size: 1gb
    healthcheck:
      test: ["CMD-SHELL", "curl -fsS http://127.0.0.1:8080/status || exit 1"]
      interval: 60s
      timeout: 10s
      start_period: 12h
      retries: 3

  overpass:
    image: wiktorn/overpass-api:v0.7.62.11
    restart: unless-stopped
    environment:
      OVERPASS_MODE: init
      OVERPASS_META: "no"
      OVERPASS_PLANET_URL: https://download.geofabrik.de/australia-oceania/australia-latest.osm.pbf
      OVERPASS_DIFF_URL: https://download.geofabrik.de/australia-oceania/australia-updates/
      OVERPASS_PLANET_PREPROCESS: mv /db/planet.osm.bz2 /db/planet.osm.pbf && osmium cat -o /db/planet.osm.bz2 /db/planet.osm.pbf && rm /db/planet.osm.pbf
      OVERPASS_RULES_LOAD: 10
    volumes:
      - overpass:/db
    healthcheck:
      # The image's own check: a small query that must come back from Overpass.
      test: ["CMD-SHELL", "/app/docker-healthcheck.sh"]
      interval: 60s
      timeout: 10s
      start_period: 12h
      retries: 3

volumes:
  nominatim:
  overpass:
```

Then:

1. Run `docker compose up -d` and wait for both services to show *healthy* in `docker compose ps`. The first start runs the import, so it takes hours, not minutes.
2. In **Admin settings › Maps & places**:
   - set *Location search* to `http://nominatim:8080`;
   - set *Places* to `http://overpass/api/interpreter`;
   - keep *Identify this app* filled in.
3. Press **Test** on each card. You can keep the public server as a second entry, to be used while yours is down.
4. Export the env file again (**Env file** section), so the new addresses are in your recovery file.

For a different region, change all three URLs: `OSRM_REGION`, Nominatim's `PBF_URL` and Overpass's `OVERPASS_PLANET_URL`. Change the two update URLs to match.

## Keeping it up to date

- **Nominatim and Overpass** apply OpenStreetMap changes from the update URLs above, so new cafés and closed roads appear without a new import.
- **OSRM** keeps the roads it was prepared with. Remove the `osrm` volume and restart when you want newer roads; a few times a year is plenty for routing.

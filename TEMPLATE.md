# Template checklist

Everything the template repository should contain, gathered from QueueUp, Frames, Garage, Ordarr, Reportarr and DropLink. **Source** says which repository's version to start from. `__APP__` (display name), `__app__` (lowercase image and identifier name) and `__PORT__` are the placeholders filled in after *Use this template*. Stack: Node 22 + TypeScript (five of the six apps). Ordarr is Go and would need its own port of the app-code items.

## Status

**In the repository now:**
- §1 repository setup: workflows (`pr-label`, `ci`, `version`, `release`, `publish-image`, `wiki`, `dependency-review`), scripts, Dependabot, PR template, issue forms, `SECURITY.md`, ruleset, agent files, `DESIGN.md`, and the setup checklist (wiki *Development*).
- §2 container: Dockerfile, hardened `compose.yaml` with health checks, `.env.example` (including `APP_SECRET_KEY`), and the CI smoke test. QueueUp's `docker-boot-test.yml` is covered by `scripts/smoke.sh` in `ci.yml`.
- The wiki skeleton.
- A minimal Node server (`/healthz` and one page) so all of the above runs.
- Translation-ready text (§3 *Multiple languages*): `lib/i18n.ts`, the catalogue `lib/locales/en.json` and its test, and each request answered in its browser's language.

**Still to build:**
- the web app skeleton with the theme switch and the language picker (§3);
- the env file export and settings resolver (§3);
- secret encryption (§4);
- the Pages demo (§3a);
- backups, SMTP, "What's new" and the activity log;
- the security integrations (§5): the CrowdSec/fail2ban overlays and `cloudflared` arrive with their modules;
- three `.env` examples instead of one.

## 1. Repository and GitHub setup

| Item | Source | Notes |
|---|---|---|
| `.github/rulesets/main.json` | all five rulesets | Done. Import once per repository (see its README). |
| `pr-label.yml` + `scripts/next-version.sh` (+ test) | Frames/Garage/Ordarr/QueueUp (identical) | Also runs `next-version.test.sh`, as QueueUp's does. |
| `version.yml`: plan → CI → tag → publish tested digests | Ordarr | Never tags a build that failed CI. |
| `release.yml` (version tag pushed by hand) | Frames/Ordarr | |
| `publish-image.yml` + `publish-tested-images.sh` (+ test) | Frames/Ordarr | ghcr.io, amd64 + arm64, tags `X.Y.Z` / `X.Y` / `X` / `latest`, image name lowercased. |
| `ci.yml` with jobs `test` and `scripts` | Frames | Callable with `release-version` / `source-ref` inputs. |
| `docker-boot-test.yml` + `docker/boot-check.sh` | QueueUp | Starts the real image and checks `/healthz`. |
| `dependency-review.yml` | QueueUp | |
| `wiki.yml` (publishes `docs/wiki/`) | all six | |
| `demo-pages.yml` + demo mode | Frames/Garage (workflow), QueueUp (base href) | See §3a. |
| `generate-changelog.sh` → "What's new" | QueueUp | Gives each entry the version it shipped in. |
| `dependabot.yml` | Frames + QueueUp | `release: fix` for app/Docker updates, `release: none` for Actions; minor/patch updates grouped into one PR; Node majors ignored. |
| `pull_request_template.md` | Frames | Stack-neutral: what changed / release label / checked / not checked. |
| Issue forms: bug, feature, `config.yml` | QueueUp | Security reports are routed to private advisories. Each app adds its own forms for the requests its users will make, so they can suggest as well as report: for example, Garage's "Request a reminder template". |
| `SECURITY.md` | Frames | Private advisories; best-effort 7 / 14 / 30 days; latest release only. |
| `AGENTS.md` + pointers `CLAUDE.md` (`@AGENTS.md`), `GEMINI.md`, `.github/copilot-instructions.md` | Ordarr's `@AGENTS.md` pattern | Done. One rule file for Codex, Claude Code, Gemini CLI, Copilot and Cursor; it sends agents to TEMPLATE.md and DESIGN.md. Rules in §6. |
| `CONTRIBUTING.md`, `docs/decisions.md` | Ordarr | |
| `DESIGN.md` | Frames | Done: the general rules, plus an *App-specific* section to fill in. |
| Setup checklist (wiki *Development* page, not the README) | new | Release labels, ruleset import, auto-merge allowed, wiki on, Pages from Actions, GitGuardian app, CodeQL default setup, Code Quality on. |

## 2. Container and deployment

| Item | Source | Notes |
|---|---|---|
| Multi-stage Dockerfile | Frames/Garage | Runs as an unprivileged user; `/data` and `/backups` volumes; `ARG VERSION=dev` → `ENV APP_VERSION`; `HEALTHCHECK` on `/healthz`; optional build secret for a corporate/proxy CA; `cloudflared` pinned via `COPY --from`. |
| `compose.yaml` | Ordarr + DropLink | Hardened: `read_only`, `cap_drop: [ALL]`, `no-new-privileges`, `init`, `stop_grace_period`. Binds `${BIND_ADDRESS:-127.0.0.1}:${PORT}` by default. `${__APP___IMAGE}` override. Required settings use `${VAR:?set VAR in .env}`. `env_file` with `required: false`; `environment:` only wires the services together, every setting comes from `.env`. Each compose file stands alone (no `extends`), like Garage's; a test keeps the shared services identical. |
| Compose overlays: `compose.crowdsec.yaml`, `compose.fail2ban.yaml` | Garage | |
| `.env.example`, `.env.minimal.example`, `.env.recommended.example` | QueueUp | Opens with "copy to .env, never commit"; one comment line per variable; optional ones commented out. |
| Health checks on every container | Ordarr/DropLink/QueueUp/Garage | Done for the app: `HEALTHCHECK` in the image and `healthcheck:` in compose, both via `node` on `/healthz` (works on any Node base image). Every sidecar gets one too (Garage's CrowdSec `cscli lapi status`, fail2ban `fail2ban-client status`). `/healthz` is never behind sign-in or blocking. The smoke test waits for *healthy*. |
| `BASE_URL` path prefix | Ordarr | `/healthz` stays unprefixed. |
| On/off variables written `true` / `false`, read by `envBool` | Frames | |

## 3. App platform (in every app)

- **Light / dark mode switch.** Required in every app.
  - A Light / Dark (/ System) switch in the header, next to the user menu (as Frames does), and in Settings.
  - The first visit follows `prefers-color-scheme`; the choice is then saved in the browser.
  - The saved theme is applied by a small inline script before the first paint, so the page never flashes the wrong theme.
  - All colours come from CSS tokens in `DESIGN.md`. Every UI change is checked in both themes.
  - Source: Frames (`theme.js`, `App-settings.md`).
- **Multiple languages.** Required in every app. Source: Garage (`web/src/lib/i18n.ts`, wiki *Translating*). In the template now: `lib/i18n.ts`, shared by the server and the web app.
  - **English text is the key.** Every word a person sees goes through `tl()`: `tl('Saved')`, or `tl('{n} items', { n })` with values. Whole sentences with placeholders, never pieced together with `+`, because word order differs between languages.
  - **A language is one file:** `lib/locales/xx.json`, mapping each English text to its translation. Adding it to `LANGS` and `DICTS` in `lib/i18n.ts` is the only code change. A missing key falls back to English.
  - **The catalogue** `lib/locales/en.json` is generated: `npm run i18n` collects every `tl('…')` / `tx('…')` literal and every server `{ error: '…' }` answer. A test fails when it's out of date, or when a language file is missing a key or drops a `{placeholder}`.
  - **The server answers in each reader's language.** Requests use the person's saved choice, else the browser's `Accept-Language`. Emails and notifications use the recipient's, with `inLang()`. The language follows a request across awaits via `AsyncLocalStorage`.
  - **Saved text stays English:** activity-log entries and stored errors are written with `tx()` and shown with `tlog()`, which translates them, values and all. The same goes for stored values like statuses: they're shown with `tl(value)`.
  - **Server errors** are sent as `{ error: 'Plain English.' }` and translated by the one `send()` helper with `tlog()`. A thrown error a person will see is written `new Error(tx('No API at {address}.', { address }))`.
  - **Dates, numbers and money** use the reader's locale (`locale()`, e.g. `en-AU` keeps day/month) through `Intl`, never hand-built formats.
  - **The web app** adds a Language picker in Settings next to the theme switch (the choice is saved in the browser and on the account), and a test that fails on bare text in `.tsx` markup or bare `title` / `aria-label` / `placeholder` / `alt` attributes (Garage's `i18n.test.ts` *screens put their text through tl()*).
  - AI prompts stay in English; the app tells the model which language to answer in.
- **Running config → env file export.** Required in every app. Source: Frames (`Env-file.md`, `envConfig`), with Reportarr's "Download .env".
  - **Settings → Env file** (admins only) shows every variable the running config would produce, with its status: *same*, *different from the app*, *saved in the app only*, *set in the environment only*. Secret values are never shown, only whether they are set.
  - **Download `__app__.env`** builds the file fresh from the saved settings, secrets included, and never stores it on disk.
  - The variables are readable: one per setting, numbered for lists (`AUTH_1_…`, `SMTP_…`), anything else by path (`__APP___SYSTEM__section__key`). A value that could be misread is quoted.
  - **The environment wins.** On every start, the env values are written over the saved settings. Fields set by the environment show as locked in the UI, with a banner when the app differs.
  - **Exporting is off by default:**
    - the admin must switch it on, and needs to have signed in within the last 5 minutes to do so;
    - `ALLOW_ENV_EXPORT=false` locks it off;
    - the exported file contains `ALLOW_ENV_EXPORT=false`, so the secrets can only be downloaded once.
  - **Left out of the file:** runtime state (timestamps, counters, last errors), anything belonging to one person's own data, and `APP_SECRET_KEY` (§4). Trip exports the Cloudflare API setup too, so a moved server brings its tunnel back up (the owner's choice).
  - Unknown variables are ignored and reported in the log.
- **Settings resolver.** One place that answers "env, else saved, else default" for every setting, together with "is this locked?". Both the UI and the export use it. Source: QueueUp `configResolver`, Frames.
- **Write-only secrets.** API keys, client secrets and tokens:
  - are stored encrypted (§4);
  - are never returned by an API or written to a log;
  - are left out of backups.
  - Source: Frames, QueueUp.
- **Backups.** A `/backups` volume, scheduled runs plus run-now, restore, and secrets left out. Source: Frames, QueueUp, Garage.
- **SMTP.** `SMTP_HOST`, `PORT`, `SECURITY` (`starttls`, `ssl` or `none`, as in Garage), `USER`, `PASSWORD`, `FROM`, `FROM_NAME`, with a test button. Source: Frames, Garage, QueueUp, Reportarr.
- **"What's new" and version display.** Shows the version, the changelog from §1, and a one-time reload when the deployed version changes. Source: Frames, QueueUp.
- **Admin activity log.** Security and admin events, with a size cap. Source: Garage, QueueUp.
- **Input validation where data enters.** A request body must be a plain JSON object (one hook), and an automatic route fuzzer runs over every route. Code run from timers never throws. Source: Frames (`app.ts` `preValidation`, `garbage.test.ts`).
- **Rate limiting** per visitor (the real address, §5). It feeds the CrowdSec "flood" signal. Source: QueueUp, Frames.

## 3a. GitHub Pages demo instance

Required in every app with a web UI. A public demo at `https://<owner>.github.io/__APP__/` with no server behind it. Source: Frames (`Demo-pages.md`, workflow) and Garage (same workflow); QueueUp for the base-href plugin.

- **The real app, not a copy.** `web/src/demo/main.tsx` mounts the production `App` and routes. `web/vite.demo.config.ts`:
  - sets `VITE___APP___DEMO=true`, `base: '/__APP__/'` and the router basename;
  - bakes in `<base href>` (QueueUp's plugin), because no server injects it;
  - builds to `dist-demo`.
  - UI changes therefore reach the demo on its next deploy with no extra work.
- **API answered in the browser.** `api()` sends every call to `web/src/demo/api.ts` when the demo flag is set.
  - Reads come from synthetic sample data. No real user data, ever; images from a public placeholder source or bundled.
  - A small set of edits is allowed against in-memory data, so visitors can try the main feature. A reload resets it.
  - Every other write is refused with a clear "demo" message, and same-origin `fetch` to API/auth paths gets 403.
  - Keep the demo API in sync using `web/src/demo/api.test.ts`: it fails when a route the UI calls has no demo answer.
- **Clearly a demo.**
  - A banner saying the data is sample data and resets.
  - The release it was built from (`VITE_DEMO_VERSION` from the last `v*` tag).
  - A link to the repository.
  - Sign-in, the env export, secrets, backups and the security integrations are shown, but can't be used.
- **Workflow `demo-pages.yml`.**
  - Triggers:
    - after *Create Version and Docker Container* completes on `main` (so the demo carries the new tag);
    - by hand;
    - daily, with QueueUp-style `paths:` filters when it runs on push.
  - Build steps: `npm ci` → demo build → rename `demo.html` to `index.html`, copy it to `404.html` (so deep links survive a refresh), add `.nojekyll` → `configure-pages` / `upload-pages-artifact` / `deploy-pages`.
  - Concurrency `demo-pages`, cancel in progress. Permissions `pages: write`, `id-token: write`.
- **Setup:** Settings → Pages → Source: **GitHub Actions** (in the setup checklist on the wiki's *Development* page).
- **Linked** from the README ("Live demo") and from the wiki's *Home*. A wiki page *Demo-pages* covers how it works and the local build:
  `npx vite build --config vite.demo.config.ts && npx vite preview --outDir dist-demo --base /__APP__/`.
- **Both themes** work in the demo (the §3 theme switch). The light/dark switch is a good first thing for a visitor to try.

## 4. Encryption key

- **`APP_SECRET_KEY`**: the key that encrypts every stored secret (AES-256-GCM). At least 32 characters; generate one with `openssl rand -hex 32`. Source: Frames `FRAMES_SECRET_KEY`.
- Keep it **outside the data volume**, in the stack's environment or a Docker secret. A copy of the data alone then cannot read the secrets.
- If it's empty, the app generates a random key on first start, keeps it as `secret.key` in the data folder, and logs a warning recommending the variable.
- **Rotation.** On start, if `APP_SECRET_KEY_PREVIOUS` is set (or a `secret.key` file exists alongside a new variable), the app re-encrypts every secret with the new key, removes `secret.key`, and logs it. Without that, a changed key makes stored secrets unreadable: the app must say which secrets it couldn't read and ask for them again, never crash or blank them silently.
- It is never in the env export, a backup, a log or an API response.
- It goes in `.env.example` (empty), the compose files, and the wiki's *Environment variables* and *Security* pages.
- Sessions: `SESSION_SECRET` is either derived from it or kept separate. Choose one and document it. (QueueUp currently encrypts with `SESSION_SECRET`.)

## 5. Security integrations

Each one has a `*_DISABLE=true` way back in, an admin can never block their own address, and each one lets people through when its service can't be reached unless the admin chose otherwise.

| Item | Source | Notes |
|---|---|---|
| **Real visitor address** helper | Garage + Frames | `TRUST_PROXY` / trusted proxy list. `CF-Connecting-IP` is trusted only from the app's own `cloudflared` on loopback. Used by everything below. |
| **Sign-in** | Frames/Garage | OIDC/OAuth, TOTP, passkeys, an allow-list of emails and `@domain` entries, `EMERGENCY_LOGIN` (one-time admin printed to the log at start-up), `AUTH_DISABLE`. |
| **Cloudflare Turnstile** | Frames (module) + Garage (as the ban challenge) | Sign-in and public links. Lets people through if Cloudflare can't be reached; 5-minute grace after start (`TURNSTILE_DELAY_SECONDS`); 12-hour human cookie; `TURNSTILE_DISABLE`; `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY`. |
| **CrowdSec** | Frames (core) + Garage (overlay, parser, scenario) | Ban list read as a stream and checked in memory; bouncer key + optional machine login; signals: failed sign-in, flood, probe, guessed links; optional AppSec WAF, access log, and ban sync to Cloudflare's edge; `CROWDSEC_DISABLE`. |
| **fail2ban** | Garage | Separate container, `network_mode: none`, talks to the app through a shared volume: the app writes failures to `auth.log`, fail2ban writes ban files; Turnstile challenge for bans from failed sign-ins. |
| **Cloudflare tunnel** | Frames (`cloudflare.ts`, `tunnelEnv.ts`) + QueueUp (runner backoff) + Garage (DNS comment marker) | Token-only mode, or API mode (creates the tunnel, routes, proxied CNAME and Access app). Only changes what it created. The Access login is in place before the hostname goes live. Environment-only setup: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `APP_HOSTNAME`, `ACCESS_EMAILS`, `TUNNEL_NAME`. |
| **User accounts → Access sync** | Garage `allowSync` + Frames | Users are the source of truth: adding, re-emailing or removing a user resyncs the Access policy. Updates run one at a time in a queue. An empty list is never applied. `ACCESS_EMAILS` wins on restart. The app checks the `Cf-Access-Jwt-Assertion` header itself and fails closed. One shared public-paths list for both the Access bypass and the server gate. Access is registered as a sign-in provider. |
| Wiki pages | Frames/Garage/QueueUp | Cloudflare-tunnel, CrowdSec, Fail2Ban, Turnstile, Security, including the Cloudflare token permissions. |

**CrowdSec and fail2ban: what Garage learned the hard way.** Build these in from the start:
- **One or the other, never both.** The Admin page has a Turnstile card on its own at the top, then a single choice between CrowdSec and fail2ban.
- **A versioned `User-Agent` on every CrowdSec request** (`<app>/<version>`). CrowdSec answers 401 to a machine login without one, even with the right password; the default `node` fails.
- **The machine login is created by the stack, not by the user.** The engine's start script makes a random password on first start, registers the machine with `cscli machines add <app> --password … --force`, and writes `machine.json` (mode 0600, owned by the app's uid) to the shared volume. The app reads it when nothing else is set; anything saved in Admin or the environment wins.
- **The compose file holds no CrowdSec setup.** The `crowdsec` service uses the stock image with a fixed entrypoint that runs `start.sh` from the shared volume. The app's own image copies the config files and `start.sh` into that volume at every start, so changes ship with the app and nobody edits compose again. No bind mounts from the repository, and no second image to maintain.
- **Start order:** the engine waits for the app to be healthy (`depends_on: condition: service_healthy`), because the app creates the log file and CrowdSec only reads a file that exists, and only lines added after it opens it.
- **Anything that depends on bans stays off until a ban is possible**, and Admin says why.
- **Admin shows liveness:** the last logged failure, the engine answering, the last alert the scenario raised.
- **The container log says what is happening in plain lines** (`connected to CrowdSec …; machine login works, so bans are on`, `waiting for CrowdSec (it starts after Garage)`, sign-ins, blocks, tunnel starting, connected, crashed and restarting), so the first thing an operator reads is true.
- **The real-engine test** (`docker/crowdsec/test.sh`, a CI job): starts the stock image with the start script, feeds the app's log format, retries until the engine has opened the file, checks a ban for repeated failures and none for one, and logs in with the app's own client. Run it against a broken setup once to see it fail.

**Done means proven, not wired.** An integration in this table counts as done only when:
- a real-service test runs in CI on every pull request: it starts the real engine or container as the compose file does, feeds it what the app emits, and checks the read, the ban and the app's enforcement (and fails when the wiring is broken);
- the overlay needs nothing from the repository on the user's machine: its files ship in the image or a shared volume, and its credentials are created by the stack on first start;
- anything that depends on it stays off, with a reason shown, while it can't work;
- Admin shows liveness (last event, engine answering, last action), so "no data" is seen in minutes, not days.

Storage contract for these modules: three small interfaces (user store, secret store, settings store) that each app implements against its own database.

## 6. Working rules (CLAUDE.md / AGENTS.md)

- **README stays very simple.** Name, one sentence, demo and wiki links, a three-command quick start, and 3 to 5 screenshots of the home page and the most-used screens (never rare ones such as onboarding), kept in `docs/screenshots/`. Nothing else: settings, security, setup steps and troubleshooting all go in the wiki. Done in `README.md`.

- PRs ready for review, squash auto-merge, exactly one release label, PR title written as the changelog line.
- Wiki in `docs/wiki/`, updated in the same PR; never edit the wiki directly.
- Before a PR is ready: type check, tests, build, try it in a browser, build the image if the Dockerfile or its dependencies changed.
- A new or changed environment variable updates the wiki, `.env.example`, the compose files (only if the stack sets it) and the env export.
- Secrets are write-only; nothing credential-shaped in tests or docs (GitGuardian).
- Mark live-service behaviour that was only tested against stand-ins as untested.
- Never commit `.env`, databases or user data.

## 7. Catching up the existing repos

- **DropLink:** Pages demo, ruleset, release labels and pipeline, Dependabot, SECURITY.md, theme switch, env export, secret key (if it ever stores secrets).
- **Reportarr:** Pages demo, *Release label* check and pipeline, Dependabot, SECURITY.md, theme switch (if missing), its "Download .env" brought up to the §3 export, secret key.
- **Ordarr:** Pages demo (its server-rendered HTMX UI needs a static-export approach instead of a Vite build), real `dependabot.yml` and `SECURITY.md` (both are GitHub's stubs), env export, theme switch.
- **Garage:** CI `test` job required in its ruleset (the *Checks* workflow's `tests` job), Dependabot, theme switch, env export (it has the env-wins half), secret key, remove `docker-publish-trigger.md`.
- **QueueUp:** env export (it has the resolver), secret key separate from `SESSION_SECRET`, Code Quality rule in its ruleset.
- **Frames:** its wiki moved from `docs/` to `docs/wiki/`; `FRAMES_SECRET_KEY` kept as an alias of the shared name.

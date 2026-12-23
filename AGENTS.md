# Working on __APP__

The one set of instructions for every coding agent (Codex, Claude Code, Copilot, Cursor, Gemini) and for people. `CLAUDE.md`, `GEMINI.md` and `.github/copilot-instructions.md` only point here: change the rules in this file, not in them.

## Read first, in this order

1. **This file**: how to work and what a pull request needs.
2. **[TEMPLATE.md](TEMPLATE.md)**: the shared platform every app built from this template has. It covers releases, the container, the light/dark switch, the env file export, the secret key, the Pages demo, and the security integrations (Turnstile, CrowdSec, fail2ban, Cloudflare tunnel and Access). Check it before adding anything it already covers, and keep those parts the same way across apps.
3. **[DESIGN.md](DESIGN.md)**: before changing the UI.
4. **[README.md](README.md)** and the wiki in [docs/wiki/](docs/wiki/): what users are told. Keep them true.

If a request conflicts with TEMPLATE.md or DESIGN.md, say so and ask before going against them.

## Pull requests

- Base every pull request on `main`; don't stack them. Open them ready for review, not as drafts.
- **Exactly one release label**, or the *Release label* check fails. The label decides the version number at merge:
  - `release: fix`: a bug fix, small tweak or dependency update;
  - `release: minor`: a new feature or setting existing users can ignore;
  - `release: major`: a breaking change users must act on;
  - `release: none`: docs, CI or tests only.
  - When unsure between two, take the bigger one.
- **The title is the changelog line** users read in "What's new": plain and specific, no ticket numbers or branch names.
- **Turn on auto-merge (squash)** once the pull request is open and labelled: `gh pr merge <number> --auto --squash`. Never merge by hand over a failing check or bypass the branch rules. If you can't turn it on, say so in your report and in the pull request.
- If `main` moves on and there are conflicts, merge `main` into the branch and fix them.
- The description says what changed, what was checked, and what wasn't (for example "not tested against a real CrowdSec").

## Before a pull request is ready

All of these, not a subset:

1. Type check, tests and build pass. New behaviour gets tests; a bug fix gets a test that fails without the fix.
2. Run the real app and try the change in a browser, in **both themes**.
3. If the Dockerfile, `.dockerignore` or a dependency manifest changed, build the image and check that it starts and `/healthz` answers.
4. If the change is visible to users, check the Pages demo still builds (`vite.demo.config.ts`) and that its demo API answers any new route.

## Documentation

- The wiki is published from `docs/wiki/` on every merge to `main`, replacing the wiki's contents. Update the relevant page in the same pull request; add new pages to `Home.md` and `_Sidebar.md`. Never edit the wiki on GitHub.
- **`README.md` follows Garage's README layout:** a light and dark hero image (`docs/readme/`), a row of links (demo, wiki, quick start, why), the "coded by AI" line, one short list of features (a line each), the three-command quick start, a grid of 4 screenshots plus one wide one, a row of 3 phone screenshots of driving mode, a short "Why Trip?" and "Trip's gaps". Settings, how-tos and troubleshooting go in the wiki. Keep the feature list and gaps true when a feature lands.
- **README screenshots** show the home page and the screens people use most often, never rare ones such as onboarding, sign-in or setup. Take them from the Pages demo, keep them in `docs/screenshots/`, and retake any that a UI change makes out of date.
- A new or changed environment variable is added to all of these in the same pull request:
  - the wiki's *Environment variables* page;
  - `.env.example`;
  - the compose files, only if the stack itself sets it (settings come from `.env`, as in Garage);
  - the env file export.

## Conventions

- **Every container has a health check:** the app's image (`HEALTHCHECK` on `/healthz`) and every service in every compose file, sidecars included (CrowdSec, fail2ban, cloudflared). `/healthz` is never behind sign-in or any blocking. CI's smoke test waits for Docker to report the container *healthy*, so a missing or broken check fails the build.

- **Settings:** the environment wins over saved settings. Fields set by the environment show as locked in the UI. Every server setting appears in the env file export (TEMPLATE.md §3).
- **Every word a person sees goes through `tl()`**, written as a whole English sentence with `{placeholders}`, never joined with `+`. Text that is saved (logs, stored errors) is written with `tx()` and shown with `tlog()`. After changing text, run `npm run i18n` to update `lib/locales/en.json`; the tests fail until you do. See the wiki's *Translating* page.
- **On/off variables** are written `true` / `false`, and read with `envBool`.
- **Secrets are write-only:**
  - encrypted with `APP_SECRET_KEY`;
  - never returned by an API, logged, or put in backups;
  - nothing credential-shaped in tests or docs, not even a fake one (GitGuardian scans every PR). Build such values at run time.
- **Input from the network is validated where it enters.** A request body must be a plain JSON object. Code run from a timer never throws.
- **Every security feature has a way back in:** a `*_DISABLE=true` switch. An admin can never block their own address. A feature lets people through when its service can't be reached, unless the admin chose otherwise.
- **A security integration is only done when the whole loop is proven against the real service, in CI.** CrowdSec, fail2ban, Turnstile and the Cloudflare tunnel are not finished because the app talks to a stand-in correctly. Garage shipped a CrowdSec integration whose engine read no data and whose machine login was never created, and nobody noticed for 48 hours. So, for each one:
  - **A real-service test runs on every pull request** (for example `docker/crowdsec/test.sh`, a job in `ci.yml`). It starts the real container the way the compose file does, makes the app's own output reach it, and checks the outcome: the event was read, the ban or block happened, and the app enforces it. Check that the test fails when the wiring is broken.
  - **Everything the sidecar needs ships in the app image or is created by the stack.** Never tell users to bind-mount files from the repository: they only have the compose file. Credentials (machine logins, keys) are created by the stack on first start and handed over in a shared volume.
  - **A feature that depends on the integration is off, and says why, until the integration works.** Example: a setting that is only safe when bans can happen cannot be turned on without a working ban path.
  - **CrowdSec specifics are in TEMPLATE.md §5**: versioned `User-Agent`, a machine login the stack creates, a fixed entrypoint that runs the start script from the shared volume, and the real-engine test.
  - **Admin shows whether data is flowing** (last event logged, engine answering, last action it took), not only whether the settings are filled in.
  - **Docs and README claim only what is tested.** If the real-service test doesn't exist yet, say "untested" in the wiki and in the pull request.
- **Public routes** (no sign-in) are a short fixed list, shared with the Cloudflare Access bypass. Add to it with care and a test.
- **Never commit** `.env`, a database or user data.
- **External services:** use the real API in production; mocks only in tests and the demo. Say clearly what was tested only against a stand-in and not a live service.
- **Commit messages and pull request text** are plain prose for whoever reads the history later.

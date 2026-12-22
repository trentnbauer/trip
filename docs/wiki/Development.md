# Development

Node 22.18 or later. The server runs TypeScript directly, with no build step.

```bash
npm test
npm start
```

Before a pull request is ready, follow the checklist in [AGENTS.md](https://github.com/trentnbauer/trip/blob/main/AGENTS.md): tests, trying it in the running app in both themes, and building the image when the Dockerfile or dependencies change (`docker build -t app:ci . && APP_IMAGE=app:ci scripts/smoke.sh`).

## Setting up a new repository from the template

This part is for starting another app from the same template, not for working on Trip.

GitHub copies the files but not the settings. Once, after *Use this template*:

1. **Fill in the placeholders**: `__APP__` (display name), `__app__` (lowercase name), `__owner__` (GitHub owner) and `__PORT__`. `grep -rn '__APP__\|__app__\|__owner__\|__PORT__' .` finds them all.
2. **Labels**: create `release: fix`, `release: minor`, `release: major` and `release: none`.
3. **Settings → General**: allow squash merging and auto-merge; turn on the wiki.
4. **Code security**: turn on CodeQL default setup, Code Quality and Dependabot alerts; install the GitGuardian app on the repository.
5. **Branch rules**: import `.github/rulesets/main.json` (Settings → Rules → Rulesets → Import), or `gh api -X POST repos/OWNER/REPO/rulesets --input .github/rulesets/main.json`. Do this after step 4, or the required checks can never pass.
6. **Pages**: Settings → Pages → Source: **GitHub Actions**, for the demo.
7. **Packages**: after the first release, make the `ghcr.io` package public if people should pull it without signing in.
8. Create the wiki's first page by hand once (GitHub needs it before the *Publish wiki* workflow can push).
9. **Issue forms**: the bug report and feature request in `.github/ISSUE_TEMPLATE/` fit every app. Add a form for each kind of suggestion this app's users will make (for example, Garage's *Request a reminder template*), asking for what you'd need to add it.

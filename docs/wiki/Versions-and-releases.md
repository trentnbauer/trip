# Versions and releases

Versions are `MAJOR.MINOR.PATCH`. Every pull request carries exactly one release label, and merging it into `main` decides the next version:

| Label | Use it for | Version |
|---|---|---|
| `release: fix` | a bug fix, a small tweak, a dependency update | `1.2.3` → `1.2.4` |
| `release: minor` | a new feature or setting existing users can ignore | `1.2.3` → `1.3.0` |
| `release: major` | a breaking change users must act on | `1.2.3` → `2.0.0` |
| `release: none` | documentation, CI, tests only | no release |

On merge, *Create Version and Docker Container* works out the version, runs CI (which builds the amd64 and arm64 images and starts each one), and only then creates the `vX.Y.Z` tag and GitHub release and publishes those exact tested images to `ghcr.io` as `X.Y.Z`, `X.Y`, `X` and `latest`. A build that fails CI never gets a tag. The rules are in `.github/scripts/next-version.sh`; pushing a `vX.Y.Z` tag by hand also publishes it (`release.yml`).

Pin `X.Y` in `TRIP_VER` to get fixes but not new features, or `X.Y.Z` to change nothing until you choose.

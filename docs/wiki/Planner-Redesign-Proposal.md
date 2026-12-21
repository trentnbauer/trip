# Planner redesign proposal

This page records the proposed review scope for issue #111. It is not approval to begin the visual restyle; the mock-up still needs review and agreement first.

## Design direction

Keep the map-first planner. Move its visual language toward Garage and the shared `DESIGN.md` conventions:

- Use the shared `--page`, `--surface`, `--text`, `--muted`, `--outline`, `--btn-bg`, `--danger` and `--danger-fg` tokens.
- Keep the map as the full-screen canvas, with itinerary, toolbar and drawers floating above it.
- Use the shared header, user menu and Light / Dark / System theme control.
- Use 32px small, 40px medium and 48px primary controls.
- Use shared card, dialog and toast patterns rather than planner-only variants.
- Preserve a usable single-column layout on phone widths.

## Mock-up review checklist

The mock-up should show each of the following before implementation begins:

1. Planner home in dark and light themes.
2. Export drawer and checklist drawer in both themes.
3. Settings page with the App settings section.
4. Admin settings navigation and representative status/configuration cards.
5. Phone-width planner and settings layouts.

The review should confirm the map-first composition, drawer behaviour, header controls, spacing, card density and responsive navigation. Capture the agreed decisions in the App-specific section of `DESIGN.md`, then update the README screenshots after the restyle.

## Settings inventory

### Settings → App settings

- Units: distance, currency and fuel consumption.
- Default vehicle consumption and fuel price.
- Planning defaults: day start, maximum daily driving, visit durations, sealed roads and toll avoidance.
- Meal windows.
- Theme, language and accent colour.

### Admin settings

- People & roles and Sign-in.
- Maps & places: Nominatim, Overpass and OSRM, including service status and environment-locked fields.
- AI ideas.
- Backups.
- Security.
- Activity log.
- Env file export.

Accounts, roles and sign-in are prerequisites for the People & roles and Sign-in sections. Server settings must follow the shared settings resolver, environment precedence, encrypted secret storage and env export rules in `TEMPLATE.md`.

## Gate

Do not treat this proposal as the agreed mock-up. Issue #111 remains open until the mock-up has been reviewed, accepted and implemented, including the requested Settings and Admin settings behaviour.

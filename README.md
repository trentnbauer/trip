# trip

A self-hosted road trip planner: plan the days and stops on a map, then keep a record of the drive.

**[Live demo](https://trentnbauer.github.io/trip/)** · **[Documentation](../../wiki)**

## Quick start

```bash
curl -O https://raw.githubusercontent.com/trentnbauer/trip/main/compose.yaml
curl -o .env https://raw.githubusercontent.com/trentnbauer/trip/main/.env.example
docker compose up -d
```

Then open http://localhost:3000.

## Screenshots

![Trip overview](docs/screenshots/dashboard.webp)

![Planner](docs/screenshots/planner.webp)

![Stop details](docs/screenshots/stop-details.webp)

![Finished trip](docs/screenshots/finished-trip.webp)

<details>
<summary>More screenshots: themes, phone layout and drawers</summary>

![Planner — dark theme](docs/screenshots/planner-dark.webp)

![Planner — mobile](docs/screenshots/planner-mobile.webp)

![Export drawer — light theme](docs/screenshots/export-drawer.webp)

![Export drawer — dark theme](docs/screenshots/export-drawer-dark.webp)

![Checklist drawer — light theme](docs/screenshots/checklist-drawer.webp)

![Checklist drawer — dark theme](docs/screenshots/checklist-drawer-dark.webp)

</details>

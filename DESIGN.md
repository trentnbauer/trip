# __APP__ UI conventions

Keep new screens consistent with the rest of the app. Colours, type and spacing live as CSS tokens in `web/src/styles.css`; theme switching is in `web/src/theme.ts`. Reuse shared components before writing another one. The general rules below are shared by every app built from the template (taken from Frames); add this app's own rules under *App-specific* at the end.

## Theme

- Every app has a **Light / Dark switch** (and System). It sits in the header just before the user menu and also in Settings. The first visit follows `prefers-color-scheme`; the choice is then saved in the browser. A small inline script applies it before first paint, so the page never flashes the wrong theme.
- Use the tokens (`--page`, `--surface`, `--text`, `--muted`, `--outline`, `--btn-bg`, `--danger`, `--danger-fg`, …), never colours specific to one screen. Check both themes, including hover, focus and disabled states. User content (photos, images) is never changed by the theme.

## Layout and controls

- **One primary action per screen.** Controls come in three sizes: md (40px) in toolbars, sm (32px) inside rows and popovers, lg (48px) only for the page's single primary action.
- **One toast slot** for every short message: top centre, 24px below the header.
- **Every dialog** is the shared `Modal` (or a `Sheet` on a phone), never the browser's own confirm, prompt or alert.
  - Cancel, Escape and clicking outside leave the pending action untouched.
  - Focus is trapped in the topmost modal and returned to where it was afterwards.
  - A confirmation opened on top of another modal never closes the one under it.
- **Keyboard hints:** a shortcut's key cap (`.kbd`) sits 12px after its button, never inside it.
- **Settings an environment variable sets** show as locked, with the variable's name, and say that the environment wins on restart.

## Removing data

- Anything that removes data uses red (`--danger`, with `--danger-fg` text on filled buttons) and the ⚠ warning icon, which has an aria-label of "Warning". The confirm button carries the icon before its label.
- The copy says what happens: "goes to Recently removed", or "can't be undone" when nothing is recoverable.

## AI-derived data

Put **✦** *before* data an AI produced, and only when it did. Data a person typed never gets the mark, even after it is saved. An icon-only mark needs an accessible label, such as "Suggested by AI". Accepting, rejecting and removing use their own controls, separate from the mark.

## Sign-in and account security

- Sign-in forms:
  - labelled fields and a real submit button;
  - password-manager autocomplete works;
  - the Turnstile widget sits above the button and follows the current theme.
- Authenticator QR codes are generated in the browser, with a white border in both themes.
- Recovery codes are shown once, and the page says so.

## Demo

The GitHub Pages demo runs this same UI. It shows a banner (sample data, resets on reload, built from version X). Actions that need a server stay visible, and say "not available in the demo" when used. They are never hidden.

## Checking

Check visible changes in the real app, in both themes, with long names and on a narrow (phone) screen. New controls must not overlap text or push neighbouring actions around.

## App-specific

- **Look:** follows Garage. Neutral greys (near-black in dark, warm off-white in light), Geist for text, Newsreader for page and panel titles, JetBrains Mono for small uppercase labels and stats. Controls are pills; cards and panels have 20px corners.
- **Accent:** `--accent` with `--accent-fg` for text on it. The person can pick one in Settings; light accents get dark text.
- **Sizes** are tokens at the top of `web/styles.css`. Use a token, never a new number; a test fails on a font size or corner that isn't one. The driving screen and photo pins on the map keep their own, larger sizes.
  - **Text:** `--text-xs` 11 px (small uppercase labels, stats), `--text-sm` 12 px (secondary text), `--text-md` 14 px (body, buttons, fields), `--text-lg` 16 px (what matters most in a card). Nothing is smaller than 11 px. Titles: `--title-sm` 20 px (dialogs, sections), `--title-md` 24 px (panels), `--title-lg` 28 px (sign-in, phone pages), `--title-xl` 40 px (full pages).
  - **Heights:** `--control` 40 px for buttons and fields, `--control-sm` 32 px inside cards and rows, `--control-lg` 48 px for a screen's one main action. With a finger (`pointer:coarse`) every target is at least 44 px and text in fields is 16 px.
  - **Corners:** `--r-sm` 8 px (rows, small buttons), `--r-md` 12 px (fields, inner cards), `--r-lg` 20 px (panels, dialogs, settings cards), `--r-full` (pills).
  - **Space:** 4, 8, 12, 16 or 20 px between things. 16 px inside a panel, 8 px between controls in a row, 12 px between cards.
- **Icons** are line icons, 18 px with a 1.8 px stroke, in the set at the bottom of `web/index.html`; add one there and draw it with `icon('name')`. No emoji on buttons. The marks that carry a meaning (✦ AI, ⚠ removes data, ▶ start, ↗ opens elsewhere, ✓ done, ＋ add) stay as characters.
- **Links** use `--accent`, never the browser's blue.
- **Planner:** the map fills the screen; the left panel, the top bar and tool drawers float over it. The map is OpenFreeMap's Liberty style in the light theme and Dark in the dark theme (`web/map.js`).
  - **Drives on the map** are solid lines above the roads and under the place names, in the colour of their day in the itinerary, in driving mode too. A dashed line is a straight-line estimate. **Other routes** hides the rest of the trip, so its choices can't be mistaken for a day.
  - **AI ideas**, for the whole trip or one drive, are pins in the accent colour, over the trip, with an icon for the kind of place, ✦ in a corner and the day's number when there are several days. Each opens a card with when it is, Add to trip, Dismiss and Save for another trip, and a bar at the foot of the map counts them. The form closes as soon as the search starts: the bar's ✦ mark pulses while the AI looks, each pin appears as it is found, and what goes wrong is said in the bar. They never open a panel beside the map. The map holds still once someone touches it or looks through the pins, unless a pin has gone out of view.
  - **3D** in the map controls tilts the map and raises buildings. It is off at first and remembered on the device.
  - **Left panel: plan, then drive.** It scrolls as a whole, with the AI bar fixed at its foot, so nothing above the stops squeezes them. The trip name with ▶ Start trip and ↗ Google Maps (each day's route there), the trip's totals, then **Get ready** (car, checklist, fuel, trip settings; foldable, shown only before the trip starts). Once under way, a full-width ▲ Drive with Today's plan and Mark trip done. Then stop search, day pills, the stops with Add stop and Add day at the bottom, and one Ask AI for ideas bar as the footer.
  - **Stops are dragged by their card** to another place or day, at once with a mouse and after a short hold with a finger. A small copy goes along with the pointer, and an accent line shows where the stop lands. The arrows stay for the keyboard and screen readers.
  - **Changes to the plan show at once** (`changeStops`, `refreshLegs`) and never wait for the routing server. A drive still being worked out shows a loading circle (`spinner`) and a straight-line guess, dashed on the map.
  - **Visits, notes and costs never wait for signal** (`keepChange`): they show at once, wait on the device when Trip can't be reached, and a line under the trip's totals counts them.
  - **Ctrl+Z and Ctrl+Y** undo and redo changes to the plan (`stepChange`), never visits, notes or costs. In a text box they are left to the browser.
  - **Best order** (`openBestOrder`) (a day, or the whole trip) shows its proposal in a dialog and changes nothing until it is accepted. A meal is never moved by the app: it asks, with the planned place chosen first.
  - **Top bar, right: what's kept and shared.** Journal (finished trips, and the open trip's notes, photos and tracks), Share ▾ (people, export files), theme and settings. Rarely used trip actions (import places, keep offline, history, removed stops, delete trip) are in Trip settings.
  - **Left for planning and driving, right for past trips.** The Journal is a panel on the right with every finished trip on the map, and the plan folds away while it is open. Finished trips are never listed in the trip menu.
  - **A finished trip opens on a page of its own** (`renderStory`) over the map: a cover photo, then two tabs, Timeline (large photos for each day, first) and Map. Each stop and each road between stops has its own colour (`tripParts`), the same in both tabs and around the photos taken there. Everything can be added there without reopening the trip. Say where a number came from, and show no time that isn't known.
  - **Driving mode asks once per trip whether to record**, with one button that turns recording on and off and shows the distance recorded, or says why it can't record.
  - **Navigation and Compass share the bottom bar** (`.drive-bottom`): the time left, then Exit beside Skip this stop. Compass only ever gives a rough time. Its dial and map turn with the driver, so up is straight ahead.
  - **Stops mark themselves visited** in driving mode, with Undo in the message (`toast(message, undo)`). A driver isn't asked to press anything.
  - **What's ahead** in driving mode is a card between the turn card and your position, with four distances and no actions. It never covers the turn card or your position.
  - **Speed** in Navigation is two marks on the left: the limit as a road sign, the same in both themes, and your speed under it. A value that isn't known is **-**, never a guess.
- **Read-only links** open the planner itself with the `shared` class (`web/shared.js`), showing only what someone without an account can use. A new button or note in the planner is hidden there unless it works without the server. A link to a finished drive opens its page alone, with only the brand and theme in the top bar.
- **Phone (600 px and narrower, `web/phone.css`):** the map fills the screen under a one-row top bar, and the trip panel and tool drawers are sheets along the bottom.
  - A sheet is dragged by its heading and rests low, at half or full height. A tap on the grab bar or heading steps through them. Dragging a drawer down closes it. Use `makeSheet` in `web/app.js` rather than writing another one.
  - Under way, the trip sheet has **Drive** (what's next, shown first) and **Plan** (every day).
  - Dialogs about the trip as a whole (finishing it, ⋯, photos just added) come up from the bottom: give them the `sheet` class.
  - Touch targets are at least 44 px, and text in fields is 16 px so iPhones don't zoom in.
  - A list row shows one thing to tap; its other actions are in the drawer it opens. Anything that needs a tap on the map lowers the sheet first (`showMap`).
- **Settings:** a full-screen page in Garage's layout: title with a back button, "Saved automatically" label, two columns of cards with segmented controls, switches and labelled fields. One column on a phone.

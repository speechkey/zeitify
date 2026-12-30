# CLAUDE.md

Zeitify is a time tracking app: a Go + SQLite backend in `backend/` and a React + Vite frontend in `frontend/`. Read `README.md` for features, the data model, the REST API and the CSV format; its "Original specification" section is the source of truth for requirements.

## Commands

```sh
cd backend  && go test ./...                 # backend tests (always run after backend changes)
cd backend  && go vet ./... && gofmt -l .    # lint; gofmt must print nothing
cd frontend && npx vite build && npm test    # build + vitest (calendar math, shown days)
cd backend  && go run . -db /tmp/x.db -addr :8099 -static ../frontend/dist   # full app on one port
```

## Docker

- The root `Dockerfile` is a multi-stage build: node → golang (runs `go test`, static `CGO_ENABLED=0` build) → distroless nonroot. The README "Docker" section is the user-facing documentation; keep both in sync.
- When you change the Go version in `go.mod`, the Node major version, the backend flags or the data path, update the Dockerfile and the README Docker section.
- Keep the backend cgo-free (`modernc.org/sqlite`). The runtime image is `distroless/static`, which has no libc and no shell.
- `/data` is created with owner 65532 so named volumes are writable. Don't add a `RUN` step to the final stage; distroless has no shell.
- Docker may not be available in this environment. To check a Dockerfile change without Docker, run its steps locally: `npm ci && npm run build` on a clean copy, then `CGO_ENABLED=0 go build`, then run the binary with `-db <dir>/zeitify.db -static <dist>` and `curl` both `/` and `/api/categories`.
- Production deploys use `docker-compose.yml` and `deploy.sh` (README "Deployment with Docker").
  - `deploy.sh` flow: tag `zeitify:previous`, build, stop, back up the volume (`backups/zeitify-<ts>-deploy`, name recorded in `backups/last-deploy`), start, health check on `/api/categories`.
  - Rollback restores exactly the backup in `last-deploy` and never just the newest one, because a later backup may already be migrated.
  - Keep the volume name fixed (`name: zeitify-data`, `external: true`); the script and older `docker run` setups rely on it. `ensure_volume` in `deploy.sh` creates it.
  - When the health check fails, `diagnose` checks the app from inside the container network (busybox `wget` with `--network container:<id>`). That separates "the app is broken" from "the host port doesn't reach it", e.g. another listener on `127.0.0.1:<port>`, which a user hit on macOS.
  - The server handles SIGTERM with `http.Server.Shutdown`, and `defer db.Close()` checkpoints the WAL. Keep `main` returning normally rather than calling `log.Fatal` after startup, or the deferred close is skipped.
- `deploy.sh` can't be run for real without Docker. Check it with `bash -n`, then dry-run it with a stub `docker` script early in `PATH` that logs its arguments, plus a real backend on `ZEITIFY_PORT` for the health check.
- CI: `.github/workflows/docker.yml` builds amd64 + arm64 on every push/PR and pushes to GHCR only for git tags (user decision). The Dockerfile's build stages use `--platform=$BUILDPLATFORM` and cross-compile with `TARGETOS`/`TARGETARCH`; keep it that way so arm64 isn't emulated. Check workflow edits with `actionlint`. Building therefore needs BuildKit/buildx; the legacy builder leaves `$BUILDPLATFORM` empty (`failed to parse platform : ""`, hit by the user), so `deploy.sh` checks for `docker buildx` before building (`require_buildx`).
- `harness/` is a separate agent-tooling image, unrelated to the app, and is excluded in `.dockerignore`.

## Raycast extension (`raycast/`)

- Commands:
  - `cd raycast && npm test` runs the unit tests, the view render tests and the client integration test. The integration test needs `ZEITIFY_BIN=<backend binary>` or `go` on PATH, and is skipped otherwise.
  - `npx ray lint` checks the manifest, icon, ESLint and Prettier (`--fix` formats).
  - `npx ray build` type-checks and compiles. On Linux it writes a dev build to `~/.config/raycast/extensions/zeitify`; delete it afterwards.
- Raycast itself only runs on macOS. Check view changes with `test/ui.test.tsx`: it renders the commands with `react-dom/server` and the `@raycast/api` stand-in in `test/raycast-mock.tsx`.
  - Extend the mock when you use a new Raycast component or function.
  - The first action in an `ActionPanel` is ↵ and the second is ⌘↵, so action order is part of the design; the tests check it.
- Keep `src/lib/` free of `@raycast/*` imports so it stays unit-testable. API types in `src/lib/types.ts` mirror the Go structs: update them with backend changes.
- Behavior decided with the user:
  - one search command;
  - ↵ on a project starts its last-used task (⌘↵ = Show Tasks);
  - archived items are hidden unless the dropdown includes them;
  - entries appear in search results only when their note matches;
  - every result can be opened in the browser through deep links;
  - tasks can be created from anywhere (user request): the Create Task command, the menu bar, a "Create Task "query"…" last search result, and ⌘N on projects and tasks. All of them use `NewTaskForm` (⌘↵ create, ⌘⇧↵ create and start the timer).
- `@raycast/api` is 2.x. Check `node_modules/@raycast/api/types/index.d.ts` before relying on remembered 1.x APIs.

## Environment gotchas

- **Go may not be installed.** If `go` is missing, download it into the scratchpad instead of the system:
  `curl -sL https://go.dev/dl/go1.26.0.linux-$(dpkg --print-architecture).tar.gz | tar -C <scratchpad> -xz`
  then put `<scratchpad>/go/bin` on `PATH`. `go.mod` requires Go 1.26 because of `modernc.org/sqlite`; an older Go auto-downloads the toolchain.
- **Never write a literal BOM (U+FEFF) into Go source.** Write the escape `"﻿"`; a literal one makes `go vet` fail with "illegal byte order mark".
- **`pkill -f <pattern>` can kill its own shell** (exit 144) when the pattern appears in the command line. Kill by PID, or use a pattern that only matches the server binary path.
- Use a throwaway DB (`-db <scratchpad>/demo.db`) and port 8099 for manual testing. Don't create `zeitify.db` in the repo; it's gitignored, but keep the tree clean.

## Verifying UI changes with screenshots

UI changes must be checked in a real browser with screenshots, not only with `vite build`. The base image has no browser libraries, so set it up once per environment, all in the scratchpad:

```sh
S=<scratchpad>
mkdir -p $S/pw && cd $S/pw && npm init -y >/dev/null && npm i playwright@1 && npx playwright install chromium
# System libs without root: apt with user-owned state dirs, then extract the .debs.
A=$S/apt; mkdir -p $A/lists/partial $A/cache/archives/partial $S/libs/debs
OPTS="-o Dir::State::Lists=$A/lists -o Dir::Cache=$A/cache -o Debug::NoLocking=1 -o APT::Sandbox::User=$(whoami)"
apt-get $OPTS update
cd $S/libs/debs && apt-get $OPTS download libnspr4 libnss3 libatk1.0-0 libatspi2.0-0 libdbus-1-3 libdrm2 libgbm1 \
  libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libxi6 libwayland-server0 libasound2
for d in *.deb; do dpkg-deb -x $d $S/libs/root; done
export LD_LIBRARY_PATH=$S/libs/root/usr/lib/aarch64-linux-gnu:$S/libs/root/lib/aarch64-linux-gnu   # x86_64-linux-gnu on amd64
```

If the Dockerfile already installs these packages (or runs `npx playwright install --with-deps chromium`), skip the apt part.

Workflow:
1. Build the frontend.
2. Start the backend on :8099 with a fresh DB.
3. Load sample data with `curl -X POST --data-binary @sample.csv -H 'X-Timezone: Europe/Berlin' localhost:8099/api/import`. Generate a few weeks of rows in the CSV format from README; mix categories, projects without a category, and rates.
4. Drive the app with a Playwright script and `Read` the PNGs. Collect `console` errors and `pageerror` events and report them.
5. Check desktop (1100px wide) and phone (390px wide).

Minimal script:

```js
import { chromium } from 'playwright'
const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1100, height: 900 } })
const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => m.type() === 'error' && errs.push(m.text()))
// Deletes ask with the in-app dialog: click 'Delete' in [role=alertdialog] (or press Enter).
await p.goto('http://localhost:8099/#projects')
await p.getByText('Clients').click()                  // expand a category
await p.screenshot({ path: 'projects.png', fullPage: true })
console.log('errors:', errs); await b.close()
```

The screen is in the URL hash (`#customers`, `#projects`, `#entries`, `#analytics`), so `page.goto(url + '#analytics')` navigates between screens.

## Code conventions

- **Backend**
  - Standard library `net/http` with Go 1.22 method+path patterns, registered in `routes()` in `main.go`. Don't add a router or ORM.
  - Handlers return errors through `writeErr`:
    - `badRequest(msg)` → 400;
    - `sql.ErrNoRows` → 404 (`checkAffected` converts "0 rows updated" into it);
    - SQLite FK failures → 400.
  - Optional fields are pointers (`*string`, `*int64`, `*float64`) so they round-trip as JSON `null`. Normalize `""` to nil with `emptyToNil`.
  - DB columns are `start_at`/`end_at` (avoiding the `END` keyword), but JSON fields are `start`/`end`.
  - Units: **unix seconds** for times and **minutes** for durations and planned time. Keep them consistent between backend and frontend.
  - Anything that depends on "which day" uses the client zone from `location(r)` (the `X-Timezone` header or `tz` query). Never use the server's local time for it.
  - Functions used both inside and outside transactions take the `queryer` interface (`*sql.DB` or `*sql.Tx`).
  - **Schema changes are golang-migrate migrations only.** Add the next `backend/migrations/NNNNNN_name.up.sql` + `.down.sql` pair. Never edit a migration that has been released, and never put DDL in Go code.
    - Production databases already exist, so every change must upgrade existing data.
    - The down file must reverse the up file; `TestMigrationsDown` checks this.
    - Extend `TestMigrations` when a migration transforms data.
    - The migrator runs on its own `*sql.DB` in `migrateDB`, because `migrate.Close()` closes the DB it was given. Keep it that way.
    - Use the `database/sqlite` driver (modernc, pure Go). Never use `database/sqlite3`, which needs cgo (mattn) and breaks the static Docker build.
    - `adoptLegacyVersion` in `db.go` only exists for databases from a short-lived build that used `PRAGMA user_version`. Don't extend it.
  - Add or extend tests in `app_test.go` (HTTP-level through `httptest`, `call()` helper) for any behaviour change.
- **Frontend**
  - Plain React with hooks, plain JS (no TypeScript), plain CSS in `styles.css` using CSS variables for light/dark. Don't add dependencies without asking.
  - All HTTP goes through `src/api.js`, which adds the `X-Timezone` header.
  - After a mutation, call `refresh()` (passed from `App.jsx`); screens refetch when `version` changes.
  - Forms live in `components/forms.jsx` and use `FormShell` + `useSaver` (inline error, close on success, confirmation before delete).
  - Never use a native `<select>`: every select box is searchable by typing (user request). Use `components/Select.jsx` (`options` = `{ value, label }[]`, string values, `onChange(value)`); it reuses the search of `palette.js`.
  - Never use `window.confirm`/`alert`/`prompt`. Ask with `const confirm = useConfirm()` (`components/Confirm.jsx`) and `await confirm({ title, message, confirmLabel })`. It renders an in-app `alertdialog`: Enter confirms, `Esc` cancels, and `Esc` doesn't close a dialog underneath.
  - Formatting helpers live in `utils.js` (`fmtHM` = minutes → hh:mm, `timeAgo`, `resolveRange`, `filterParams`).
  - Keep the layout working at 390px width.
  - Icons: [Iconoir](https://iconoir.com) via `iconoir-react` only. No emoji or Unicode symbols as icons.
    - Import from `src/icons.js`, which re-exports the icons in use; add new ones there.
    - Size and stroke come from `<IconoirProvider>` in `main.jsx` (1.15em, so icons scale with the text), and the color is `currentColor`.
    - Icon-only buttons need `aria-label` and `title`.
    - Search names with `node -e "console.log(Object.keys(require('iconoir-react')).filter(n => n.includes('Stop')))"`; e.g. there is no "Stop", use a filled `Square`.
  - Screens are containers: data, selection, dialogs, hotkeys and saving. Views in `components/` are presentational and get data and callbacks as props. Example: `screens/Entries.jsx` owns everything and renders `components/entries/EntryList` or `EntryCalendar`.
    - Put pure logic (math, layout) in plain modules such as `calendarMath.js` with vitest tests in `frontend/test/`. Tests run with `TZ=Europe/Berlin` (`vitest.config.js`).
    - Put interaction state machines in hooks such as `useCalendarDrag.js`.
  - Calendar edits save through `onReschedule` in the Entries screen: an optimistic update, then PUT, then `refresh()`. A move needs ⌘/Ctrl held on press (user decision; a plain press only clicks) and keeps `duration`, which can differ from end − start because of timer rounding; a resize sets `duration` to the new length after an in-app confirmation (cancel restores the entry; user decision). In the entry dialog the duration is fixed while times move (user decision): start or duration → end = start + duration; end → start = end − duration (may move the date back a day). A double-click on free calendar time opens a new entry at that day and time (`slotStart`, rounded down to 15 minutes, one hour long; user request). `c` on Time entries starts the new entry where the entry under the cursor ends (user request). Initial focus in the entry dialog (user request): new → project (task when the project is preset, duration when the task is too; picking a project moves on to the task), duplicate → date, edit → duration with its text selected.
  - Browser-test drags with Playwright `page.mouse` (down, move with `steps`, up), then check the result through the API (`/api/entries/{id}`).
  - Keyboard shortcuts (Gmail-style) go through `useHotkeys` in `src/hotkeys.js`; never add your own `keydown` listeners.
    - Screens register with priority 1 and the app shell with 0, so a screen can override a global key (e.g. `s`).
    - The dispatcher already ignores keys while typing in fields, while a dialog (`aria-modal`) is open, and when Ctrl, Cmd or Alt is held.
    - When you add or change a shortcut, update `SHORTCUTS` (the `?` dialog) and the README table.
    - Command palette (⌘P/Ctrl+P, user request; `components/CommandPalette.jsx`, search in `palette.js`): it lists the bindings that are `{ run, label, detail, enabled }` objects instead of plain handlers, merges bindings with the same label (`o` / `Enter`), and hides `enabled: false` ones. Give every new user-facing shortcut a label; navigation keys (j/k, arrows, Esc) stay plain. `'@name'` keys are palette-only actions without a key. `Mod+p` is in `ANYWHERE`, so it also works while typing. The palette closes before running an action, so the action's own dialog doesn't open behind it.
    - User rule: selecting an item (click, `j`/`k`, deep link) must never open its edit dialog. Only `e` or a double-click edits; `o`/Enter only expand or collapse; `a` (user request) or `y` archives. `Delete`/`Backspace`/`#` delete the checked time entries, or the cursor entry when none are checked (user request). `p` on a time entry opens its task in Projects; `f` on a task opens Time entries filtered to it (`filter.taskId`, shown as a removable chip), and `f` there removes the task filter; a click on a task only selects it (user decision, replaces `t` and click-to-filter).
    - New list screens need `data-hk="<key>"` on rows, the `selected` class, and `useScrollIntoView`.
  - Theme follows the system: the light palette is on `:root`, and the dark palette (modelled on the reference screens: near-black background, `#2b2b2b` rows) overrides the same tokens under `@media (prefers-color-scheme: dark)`. Use the tokens (`--bg`, `--row`, `--control`, `--axis`, `--note`, `--ring-*` …) and never hard-code colors in component CSS. Screenshot UI changes with both `colorScheme: 'light'` and `'dark'`.
  - Timespans (user request, modelled on Kibana): `components/TimePicker.jsx` (‹ › step, menu with "Last N units", common presets, absolute dates, recently used in localStorage) and `components/Histogram.jsx` under the filter bar on Time entries (click or drag to zoom). The logic is in `timeRange.js` (tests in `test/timeRange.test.js`); `preset: 'last'` with `count` and `unit` is resolved in `utils.resolveRange`. The calendar shows every day of the timespan, the same as the list (user request), scrolling sideways; don't cap it again.
  - Project filter (user request): `ProjectMultiSelect` groups by customer with a tri-state customer checkbox; under "All projects" (`[]`) every box is checked and unchecking one keeps the others; checking every offered project becomes `[]` again. Unchecking "All projects" (user request) or the last project gives `NONE` (`[0]`, an id that matches nothing everywhere). The logic is in `projectFilter.js` (`test/projectFilter.test.js`). The filter value stays a list of project ids, so deep links (`project=4,7`) are unchanged.
  - All screens share one content width (`--page` in `styles.css`); don't vary it per screen. Entries and Analytics follows the reference designs: day groups as rows with a duration-scaled project color bar and "Category: Project" above the task; donut rings plus a per-day stacked bar chart. It's a visual design only: don't add the reference's extra features (billing filter, breaks, overtime, …) unless asked.

## Design decisions (don't silently change)

- **Search covers notes only.** `GET /api/search` matches `time_entries.note` through the FTS5 table `entry_notes_fts` (trigram, `remove_diacritics 1`). Task, project and category names are never indexed, so entries appear only when their note matches; clients search names themselves.
  - The index is an external-content table kept in sync by triggers (insert, delete, update of `note`; FK cascades fire them too).
  - Any new code path that writes notes in bulk (e.g. raw SQL in a migration) must keep it in sync or run `INSERT INTO entry_notes_fts(entry_notes_fts) VALUES('rebuild')`.
  - Query words shorter than 3 characters fall back to `LIKE`.
- **Integrations are plugins** (decided with the user): `backend/integration` defines the `Integration` interface, the registry (`Register`) and the YAML loader. Each plugin is its own package, registered in `init` and imported blank in `main.go`.
  - Jira has two plugins, decided with the user: `jira-cloud` (`integration/jiracloud`: email + API token, REST v3, ADF → text) and `jira-server` (`integration/jiraserver`: token/basic/anonymous, REST v2, `ca_file`/`insecure_skip_verify`).
  - Both use the shared client `integration/jira`, which registers nothing. Put platform differences in the plugin packages and shared behavior in the client.
  - They're compiled in, not loaded with Go's `plugin` package (cgo, toolchain lock-in, static image).
  - Core code must not import plugin packages, and plugins must not import `package main`.
  - Configuration lives only in `zeitify.yaml`, with secrets via `${ENV}`; nothing integration-related is configured in the database.
    - `ZEITIFY__<path>` environment variables override or add values (user decision; `applyOverrides` in `integration/config.go`): `__` separates keys, `_` matches `-`, numbers index lists. They are applied after `${VAR}` expansion and work without a file. Log only their names, never values.
    - Compose passes `.env` into the container (`env_file`, `required: false`, Compose 2.24+), and publishes `${ZEITIFY_BIND}:${ZEITIFY_PORT}:8080`. Keep the host port configurable; `deploy.sh` health-checks `ZEITIFY_PORT`.
  - Plugins decode their YAML with `KnownFields(true)`, so typos fail at startup.
  - Tasks store `reference`, `metadata` (JSON of strings) and `metadata_synced_at`. Saving fetches only for bound projects. A failed fetch keeps the task and returns `sync_error`; a changed reference clears the old metadata.
  - Tests use `httptest` fakes (`integration/jira*/…_test.go`, `integration_test.go`). TLS is tested with `httptest.NewTLSServer` plus a generated `ca_file`. Browser tests can use a small Python fake Jira.
  - Nothing is written to external systems unless the user asks for it.
  - Inferring references (decided with the user): optional `integration.ReferenceInferrer`. Jira takes everything before the first ":" in the task name if it is a valid key.
    - It's applied on task create, and on update when the reference is empty (unless the user just cleared it and kept the name).
    - Project sync and CSV import also infer, via `inferMissingReferences`; import doesn't fetch.
  - **The frontend has plugins too** (decided with the user): `frontend/src/integrations/registry.js` (`register`, `pluginFor`, generic fallback). Each `<type>/` module registers name, shortName, Icon, referencePlaceholder, `TaskBadge` and `MetadataView`, and is imported in `integrations/index.js`.
    - Core components (`forms.jsx`, `Projects.jsx`) must not mention products. They only call `pluginFor(project.integration.type)`.
    - Tests: `frontend/test/integrations.test.jsx` (vitest with the automatic JSX runtime, `react-dom/server`).
- **Invoices charge every selected entry with a rate** (user decision): the Billable flag doesn't filter documents. Invoice numbers come from the customer's `invoice_number_format` and `next_invoice_number`; `invoice.counter` advances the counter only when the suggested number was used.
- **Customers and documents** (decided with the user): no invoice data is stored.
  - Documents are rendered on demand from the checked entries by `POST /api/documents/{timesheet|invoice}` with the customer's Mustache template (`cbroglie/mustache`, values HTML-escaped).
  - PDF means the browser's print dialog, with no PDF library or Chromium in the image.
  - All arithmetic (rates, line amounts, VAT) happens in `documents.go`; templates only display.
    - Amounts are always shown hours (rounded to 2 decimals) × rate, so printed lines multiply out.
    - The rate is the project's hourly rate (`COALESCE(p.hourly_rate, t.hourly_rate, cu.hourly_rate)`, decided by the user); a task's rate only applies when the project has none, and the customer's rate (user request) when neither has one. The CSV export's `rate` uses task → project → customer.
    - Each list of lines has matching totals: `totals` for `billable_lines`, `rate_totals` for `rates`.
    - Every number has a German twin under `de`.
    - Tasks have an optional free-text `customer_account` (user request); `accounts` sums the time per account ("" last; `splitHours` makes the rounded hours add up to `totals.hours`) and `has_accounts` hides the section when no entry has one.
    - The user's own templates (BayWa) live in `customer-templates/`, which is gitignored and holds personal data. Never publish it. Template data keys are a public contract (README table, `PLACEHOLDERS` in `components/customers.jsx`, tests): extend them but don't rename.
  - `projects.customer_id` has no SQL foreign key (migration 5); `checkCustomer` and `deleteCustomer` keep it consistent.
  - On Time entries, the cursor (`selected`: j/k, ↓/↑, plain click) and the checked set (`checked`: ⌘/Ctrl-click, `x`, `* a`, `* n`, ⌘/Ctrl+A) are separate states. A plain click never checks (user decision). On load, Customers, Projects and Time entries put the cursor on the first item. Customers is its own screen and the first tab (user request); Projects stays the screen the app opens on without a hash.
  - Documents need entries of exactly one customer. The selection bar explains otherwise; the server checks too.
  - `openDocument` opens the tab synchronously before the request, so pop-up blockers allow it.
- **Offline mode** (user request: everything editable offline, conflicts always asked; the local copy is only used while the server is unreachable). README "Offline mode".
  - Frontend: `offline/sync.js` routes record and timer requests (api.js `synced`). While online with an empty outbox, requests go to the server and the answers are kept in IndexedDB. Otherwise reads come from the local copy and writes are applied locally plus queued in the outbox, in one IndexedDB transaction. Pure logic goes in `offline/local.js` (tests: `test/offline.test.js`). Server-only calls (documents, import, sync, invoice numbers) throw an explanation offline.
  - Never drop or reorder outbox entries silently. The upload stops at the first conflict until the user decides (`resolve`); "keep the server's" also drops dependent changes (`dependents`).
  - Temporary ids are negative and are replaced via `idMap` at send time (`substituteIds`). Referencing fields are listed in `REFERENCES`; add new reference fields there. Later queued changes of a record are rebased to the version the server returned (`commit`).
  - Backend (`sync.go`, migration 9): `version` on every record, bumped by an AFTER UPDATE trigger, so every server-side write counts. Versioned updates use `versionCond` + `checkVersioned` → 409 with `current`. Creates take `client_id` (`answerReplayedCreate`). Timer actions take `at`/`expect_started_at`, and stops a `client_id` (`timer_stops`). New tables or write handlers need the same treatment. Never call `a.getX` inside an open transaction (`SetMaxOpenConns(1)` deadlocks).
  - `public/sw.js` caches only the app shell (network first for pages, cache first for `/assets/`), never `/api`. Service workers need https or localhost.
  - Browser-test with Playwright `context.setOffline(true/false)`. Change records on the server with Node's `fetch` (it is not affected by `setOffline`) to create conflicts.
- **Timer note:** set on start or with `PATCH /api/timer`. A non-empty note at stop replaces it; an empty one keeps it.
- **The filter lives in the URL** (user request): every filter change goes through `setFilter`/`show` in `App.jsx`, which push a history entry, so browser Back/Forward step through filters. `filterUrl.js` converts both ways (`test/filterUrl.test.js`); a missing parameter means its default, never "keep the current value". Add new filter fields there.
- **Deep links** (`#screen?…`) are parsed in `App.jsx` (`parseHash` / `applyLink`). Screens get a one-shot `focus` prop and must call `onFocusDone()`. Keep the URL formats stable: the planned Raycast extension relies on them.

- The `subtask` CSV column becomes the task name `task / subtask`; there is no subtask entity.
- A cluster-mode merge happens when a timer stops (`recordTime`). Manual entries in cluster projects are date + duration (the UI hides times and derives `end = start + duration`).
- Only one timer runs at a time (singleton `timer` row). Starting another stops and records the current one.
- Import is idempotent: an entry with the same task, start and end is skipped. New projects get the least-used palette color.
- `copy_tasks_from` only acts on project creation, and skips archived tasks.
- Archiving is stored only on the item itself; the inherited state is computed in SQL (`effectively_archived`), never written to children.
  - The Projects page hides archived items unless toggled. A category is also hidden when all of its projects are archived.
  - Every selector uses `selectable(items, currentId)` from `utils.js`, which hides archived items but keeps the current value. New selectors must use it too.
  - Entries of archived items stay visible in the entries list, analytics and export.
  - The backend refuses to start a timer on an effectively archived task.

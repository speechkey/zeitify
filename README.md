# Zeitify

A self-hosted time tracking app. You organize work as categories, then projects, then tasks. You track time with a start/stop timer or add entries by hand, then filter, analyse and export them.

- **Backend:** Go (standard library `net/http`) with SQLite, using the pure-Go driver `modernc.org/sqlite` (no cgo).
- **Frontend:** React 18 + Vite, plain CSS, no UI or router library.

## Features

- **Projects screen.** Categories stacked as "Name (n projects)"; click one to expand or collapse it.
  - Each project shows "Last worked: … ago" and its total time.
  - Click a project to see its tasks, each with its total hh:mm.
  - Every task has a ▶/■ timer button. Only one timer runs at a time, and a bar under the header shows it with a live clock.
- **Time entries screen.** Timespan picker, a project filter that selects any number of projects (shared with Analytics and the CSV export), and two views (switch with `v` or the List | Calendar control; the choice is remembered). You can add, edit and delete entries, and export to CSV.
  - **Project filter:** projects are grouped by customer ("No customer" last). A customer's checkbox selects or clears all its projects (shown half-checked when only some are selected). Under *All projects* every project is checked, so unchecking one shows everything except it; unchecking *All projects* itself unchecks everything, so you can then check just the ones you want. The search matches project and customer names.
  - **Timespan picker** (Kibana-style, also on Analytics): the button names the timespan and its dates; its menu offers *Last N days/weeks/months/years*, the common timespans (today, this week, last month, …), absolute dates and the five recently used timespans. ‹ › (or `h` / `l`) step to the previous or next timespan of the same length; whole months step by month.
  - **Histogram** under the filter bar: hours over the timespan as bars (per day up to two months, per week up to a year, per month beyond), stacked in project colors. Click a bar to zoom into it, or drag across bars to zoom into that span.
  - **List:** entries grouped by day with daily totals.
  - **Calendar:** one column per day with 30-minute rows; entries are blocks placed by their start and end, with overlapping entries side by side and a line marking the current time.
    - **⌘-drag** (Ctrl-drag) a block to move it to another time or day; its length and duration stay the same. A plain drag doesn't move it, so entries can't be shifted by accident.
    - **Drag the top or bottom edge** to change the start or end; the duration becomes the new length after you confirm (Cancel puts the entry back). In the entry dialog the duration stays fixed: changing the start or the duration moves the end, changing the end moves the start.
    - Changes snap to 15 minutes and are saved immediately; `Esc` during a drag cancels it.
    - **Double-click free time** to create an entry there: the dialog opens with that day and time (rounded down to 15 minutes) and one hour.
    - Cluster-mode entries have no clock times, so they appear in an all-day row instead.
    - It shows every day of the timespan, the same entries as the list; long timespans scroll sideways and open at the latest days.
- **Analytics screen.** Uses the same filters. Shows worked time, hrs./day and days worked, plus a timeline with one bar per day and that day's entries stacked in project colors.
- **Tracking modes per project:**
  - *Slot:* each timer run creates its own entry with start and end time.
  - *Cluster:* timer runs on the same task and day are merged into one entry, and start/end times are hidden.
- **Time rounding per task:** a step in minutes with *down*, *nearest* or *up*. It is applied when a timer stops.
- **Customer account per task** (optional): the customer's cost center, order number or similar. Timesheets end with the time summed per account when at least one of their tasks has one.
- **Copy tasks from:** a new project can start with a copy of another project's (non-archived) tasks.
- **Archiving** for categories, projects and tasks, set with the *Archived* checkbox in each edit form.
  - Archiving a category hides it with all its projects and tasks; archiving a project hides its tasks; an archived task hides itself.
  - A category is also hidden when all of its projects are archived.
  - The **Show archived / Hide archived** button on the Projects page toggles them; archived items are then shown dimmed. The choice is remembered in the browser.
  - Every select box is searchable: focus it and type to filter its options (accents and case don't matter), `↓`/`↑` to move, `Enter` or `Tab` to choose, `Esc` to keep the old value.
  - Archived items never appear in selectors (filters, entry/task/project forms, *copy tasks from*), except the value already selected on an item being edited.
  - Archived tasks can't start a timer. Their time entries stay in the entries list, analytics and exports.
- **Timer note:** the running timer has a note, editable in the timer bar (Enter or click away to save, Esc to undo). It becomes the entry's note when the timer stops, and a note given at stop replaces it.
- **Note search** (`GET /api/search`): finds time entries by their note, as substrings and ignoring case and accents (`anderung` finds "Größenänderung"). Only notes are searched: a query that matches a task, project or category name returns no entries.
- **Deep links:** URLs like `#projects?task=9` or `#entries?entry=123` open the app on a specific item (see [Deep links](#deep-links)).
- **Integrations as plugins**, configured in `zeitify.yaml`. Two Jira plugins are built in, **Jira Cloud** and **Jira Server / Data Center** (on-premise). Tasks can reference a Jira issue, and configurable fields (summary, status, …) are fetched as task metadata; see [Integrations](#integrations).
- **Raycast extension** (`raycast/`): one search prompt over tasks, projects, categories and notes, with start/stop, log time and open-in-browser actions, plus a menu bar timer. See [raycast/README.md](raycast/README.md).
- **CSV import/export** in the semicolon-separated format described [below](#csv-format). Import runs from the command palette (⌘P / Ctrl+P → *Import CSV*); export from the download button on Time entries or the palette.
- **Customers, timesheets and invoices.** Customers have their own screen, the first tab: one row per customer with its rate, next invoice number and tracked time, expandable to its projects (a click opens the project), plus a *No customer* group. A customer has a name, an optional hourly rate (used when neither the project nor the task has one) and two HTML templates: one for timesheets, one for invoices. Projects can be assigned to a customer.
  - On Time entries, a click only moves the cursor. ⌘/Ctrl-click selects an entry (again to unselect; on a day header the whole day), or use ⌘/Ctrl+A, `x` or `* a`. Selected entries get a thin green border, and the focused entry a thin dark one. `Esc` clears the selection.
  - **Timesheet** opens the customer's timesheet in a new tab.
  - **Timesheet PDF** opens it with the print dialog (Save as PDF), like invoices. Both are also in the command palette.
  - **Invoice** asks for the invoice number, dates and VAT, then opens the invoice with the print dialog (Save as PDF).
  - **Invoice numbers:** each customer has a number format (e.g. `{n}/{yyyy}` → `17/2026`) and a next-number counter. The dialog suggests the next number, and the counter advances when you use it.
  - Nothing about documents is stored; see [Timesheets and invoices](#timesheets-and-invoices).
- **Gmail-style keyboard shortcuts.** Press `?` in the app (or click the `?` button in the header) for the list.

  | Keys | Action |
  |------|--------|
  | `⌘P` / `Ctrl+P` | Command palette: search the actions of the current screen by name or shortcut and run one with `Enter` or a click. Also works while typing in a field, and from the search button in the header |
  | `g` `c` / `g` `p` / `g` `e` / `g` `a` | Go to Customers / Projects / Time entries / Analytics |
  | `←` / `→` | Previous / next screen (Customers → Projects → Time entries → Analytics, wrapping around) |
  | `j` / `k`, `↓` / `↑` | Next / previous item in the list. When Customers, Projects or Time entries load, the cursor starts on the first item |
  | `o` / `Enter` | Expand or collapse the selected customer, category or project |
  | `e` | Edit the selected item: customer, category, project, task or entry (or double-click it; tasks, projects and categories also have a pencil button) |
  | `c` | Customers: new customer. Projects: new task in the project under the cursor (or the project of the task under it); on a category or with no cursor, new project. Time entries: new time entry on the day of the entry under the cursor, starting where it ends (one hour long; with a task filter, that task is preset) |
  | `d` | Duplicate the selected time entry: opens a new-entry dialog prefilled with its task, date, times, duration and note |
  | `p` | Time entries: open Projects with the entry's task selected |
  | `f` | Projects: open Time entries filtered to the task under the cursor, over all time. Time entries and Analytics: remove the task filter again (or use the × on the "Task: …" chip) |
  | `s` | Start or stop the timer on the selected task or entry; with nothing selected, stop the running timer |
  | `a` / `y` | Archive or unarchive the selected category, project or task |
  | `Delete` / `Backspace` / `#` | Delete the checked time entries, or the one under the cursor (asks first) |
  | `v` | Time entries: switch between list and calendar |
  | `h` / `l` | Time entries, Analytics: previous / next timespan |
  | Click | Time entries: move the cursor to an entry |
  | ⌘/Ctrl-click, ⌘/Ctrl+A | Time entries: select or unselect an entry (on a day header: the whole day) / select all shown entries for a timesheet or invoice |
  | `x` | Time entries: select or unselect the entry under the cursor |
  | `*` `a` / `*` `n` | Time entries: select all shown entries / clear the selection |
  | `Esc` | Time entries: clear the selection, then the cursor |
  | `Esc` | Clear the selection / close a dialog |
  | `Ctrl+Enter` / `⌘+Enter` | Save the open dialog |

  Selecting an item (click, or `j`/`k`/arrows) never opens its edit dialog; only `e`, a double-click or the pencil button does. Shortcuts are ignored while typing in a form field or while a dialog is open; only `⌘P` / `Ctrl+P` also works while typing.

  The command palette only lists actions that apply right now (e.g. *Edit time entry* only with an entry under the cursor), names what they act on, and shows their shortcuts. It also has actions without a key: *Import CSV*, *Export CSV*, *New project*, and *Create timesheet* / *Create invoice* when entries are selected.

## Requirements

| Tool | Version |
|------|---------|
| Go   | 1.26+ (required by `modernc.org/sqlite`) |
| Node | 20+ (developed with 22) |

## Quick start

```sh
# 1. Backend: REST API on :8080, data in backend/zeitify.db
cd backend
go run .

# 2. Frontend dev server on :5173 (proxies /api to :8080)
cd frontend
npm install
npm run dev
```

Open http://localhost:5173.

### Single-process / production

```sh
cd frontend && npm run build          # produces frontend/dist
cd ../backend && go build -o zeitify . && ./zeitify -addr :8080 -db /var/lib/zeitify/zeitify.db
```

The backend serves the built frontend from `../frontend/dist` if that directory exists. Open http://localhost:8080.

### Backend flags

| Flag      | Default            | Description |
|-----------|--------------------|-------------|
| `-config` | `zeitify.yaml`     | YAML configuration (integrations). Optional by default; if you pass the flag, the file must exist. |
| `-addr`   | `:8080`            | Listen address |
| `-db`     | `zeitify.db`       | SQLite file; created and migrated on start |
| `-static` | `../frontend/dist` | Built frontend to serve; skipped if missing |

## Deployment with Docker

The production setup is Docker Compose plus `deploy.sh`, a helper that builds, backs up, deploys and rolls back. Only the server needs Docker; Go and Node are only used inside the image build.

- `Dockerfile`: a multi-stage build.
  1. `node:22` builds the frontend.
  2. `golang:1.26` runs `go test` and builds a static binary. The SQLite driver is pure Go, so no cgo.
  3. The runtime stage is `gcr.io/distroless/static-debian12:nonroot`: no shell, runs as uid 65532, about 15 MB.
- `docker-compose.yml`:
  - one service `zeitify` with the data volume `zeitify-data` mounted at `/data`;
  - `restart: unless-stopped`;
  - log rotation.
- `deploy.sh`: deploy, backup, rollback, status and logs.
- `.env.example`: settings (port, bind address, backup location and count, `ZEITIFY__…` overrides of `zeitify.yaml`). Compose also passes `.env` into the container.

### Prebuilt images (GitHub Actions)

`.github/workflows/docker.yml` builds the image for `linux/amd64` and `linux/arm64` on every push and pull request; the build runs the Go tests. Only a **git tag** publishes it, to the GitHub Container Registry:

```sh
git tag v0.0.2 && git push origin v0.0.2
# → ghcr.io/<owner>/<repo>:0.0.2, :0.0 and :latest (a tag that isn't a version is published under its own name)
```

- Use it on a server with `image: ghcr.io/<owner>/<repo>:0.0.2` in the compose file instead of building there.
- GHCR packages are private at first. Either make the package public (GitHub → Packages → the package → Package settings), or run `docker login ghcr.io` on the server with a personal access token that has `read:packages`.
- Go is cross-compiled for arm64 (the build stages run on the runner's platform), so only the small runtime stage is emulated.
- `deploy.sh` still builds locally from source; prebuilt images are for setups like a NAS that only pulls.

### Server requirements

- Docker Engine with the Compose v2 plugin, version 2.24 or newer (`docker compose version`).
- The buildx plugin (`docker buildx version`), included in Docker Desktop and in Docker's `docker-buildx-plugin` package. The Dockerfile uses `$BUILDPLATFORM`, which the legacy builder doesn't set; without buildx the build fails with `failed to parse platform : ""`, so `deploy.sh` checks for it first.
- `curl` (used by `deploy.sh` to check that the app answers).
- The project source on the server: a `git clone`, or a copy made with `rsync`/`scp`.

### First deployment

```sh
git clone <your-repo-url> zeitify && cd zeitify   # or copy the project directory to the server
cp .env.example .env                               # adjust ZEITIFY_PORT etc. if needed
./deploy.sh
```

Open `http://<server>:8080`. The database is created on first start in the `zeitify-data` volume.

### Deploying a new version

```sh
cd zeitify
git pull          # or copy the new source over the old one
./deploy.sh
```

`./deploy.sh` does the following, in order:

1. Tags the running image as `zeitify:previous`, for rollback.
2. Builds the new image while the old one keeps serving. The build runs the backend tests and fails if they fail; in that case nothing is changed.
3. Stops the app cleanly (the server finishes requests and closes the database on SIGTERM).
4. Backs up the data volume to `backups/zeitify-<timestamp>-deploy/` and records it in `backups/last-deploy`.
5. Starts the new version. Pending [database migrations](#database-migrations) run automatically on start.
6. Waits until `http://127.0.0.1:$ZEITIFY_PORT/api/categories` answers. If it doesn't, it diagnoses the problem (see [Troubleshooting](#troubleshooting)) and exits with an error.

The downtime is the time between steps 3 and 6, usually a few seconds.

### Rolling back

```sh
./deploy.sh rollback
```

This asks for confirmation, then:
1. Restores the database backup taken by the **last deploy**, so the schema matches the previous version.
2. Starts the previous image (`zeitify:previous`).
3. Before restoring, saves the current state as `backups/zeitify-<timestamp>-pre-rollback/`.

Anything recorded after that deploy is lost; you can still export it from the pre-rollback backup if needed. Rollback goes back exactly one deploy. Run it again only after a new deploy.

### Other commands

```sh
./deploy.sh status     # container state + health check
./deploy.sh logs       # follow the logs (Ctrl+C to stop following)
./deploy.sh backup     # stop briefly, back up to backups/zeitify-<timestamp>-manual/, start again
./deploy.sh diagnose   # find out why the app isn't reachable
```

You can also use plain Compose commands: `docker compose ps`, `docker compose logs -f`, `docker compose restart`, `docker compose down`.
- The data volume `zeitify-data` is declared `external`: Compose uses it but never creates or deletes it, so `docker compose down -v` can't remove your data.
- `./deploy.sh` creates the volume on the first deploy. Without the script, run `docker volume create zeitify-data` once before `docker compose up -d --build`.

### Troubleshooting

**"the app did not become healthy" / `curl: (52) Empty reply from server`.** `deploy.sh` checks the app from inside Docker and tells you which case applies:
- **The app works inside its container, but the host port doesn't reach it.** Another process is listening on the same port. On macOS, a program bound to `127.0.0.1:8080` takes precedence over Docker's `0.0.0.0:8080`; typical examples are `ssh -L 8080:…` tunnels and `kubectl port-forward`. The script lists the listeners (with `lsof`). Stop the other process, or set another `ZEITIFY_PORT` in `.env`, then run `./deploy.sh` again.
- **The app doesn't answer inside its container either.** See the logs it prints (`docker compose logs zeitify`).

Run `./deploy.sh diagnose` at any time for the same checks.

- **`unable to open database file (14)` on a fresh start.** The app can't create its database: the data directory is missing or not writable for the app's user. The image runs as uid 65532. Named volumes get the right owner automatically, but a bind mount such as `/volume1/…/data:/data` doesn't. Fix it with `sudo chown -R 65532:65532 <dir>`, or run the container as the directory's owner (`user: "<uid>:<gid>"` in the compose file; find the ids with `id` on the host). The log line below the error names the directory and the uid.

### Configuration (`.env`)

| Variable | Default | Meaning |
|----------|---------|---------|
| `ZEITIFY_PORT` | `8080` | Host port the app is published on; `80` serves it at `http://<server>/`. The app listens on 8080 inside the container either way. |
| `ZEITIFY_BIND` | `0.0.0.0` | Host interface; use `127.0.0.1` behind a reverse proxy on the same host |
| `BACKUP_DIR` | `./backups` | Where `deploy.sh` writes backups |
| `KEEP_BACKUPS` | `10` | Number of backups kept. Older ones are deleted, except the one recorded by the last deploy. |
| `ZEITIFY__…` | | Override or add `zeitify.yaml` settings, see [Integrations](#integrations). |

No time zone setting is needed. The browser sends its zone with every request, and the image includes the tz database.

### HTTPS / reverse proxy

The app serves plain HTTP and has no login. Don't expose it to the internet directly. Set `ZEITIFY_BIND=127.0.0.1` and put a reverse proxy with TLS (and authentication if needed) in front. For example, with Caddy:

```
zeitify.example.com {
    basic_auth {
        you <hash from `caddy hash-password`>
    }
    reverse_proxy 127.0.0.1:8080
}
```

### Backups and restore by hand

- Backups are plain directories under `backups/` containing `zeitify.db` (plus WAL files if present). Copy them off the server regularly.
- To restore a specific backup manually:

  ```sh
  docker compose stop zeitify
  docker run --rm -v zeitify-data:/data -v "$PWD/backups/zeitify-20261003-181111-deploy:/backup:ro" busybox \
    sh -c 'rm -f /data/zeitify.db* && cp -a /backup/. /data/ && chown -R 65532:65532 /data'
  docker compose up -d
  ```

  Only restore a backup into an image that is the same version or newer. A newer image migrates the old database forward on start. An older image refuses to start on a newer schema.
- For a portable, version-independent backup, use the export (download) button on Time entries (CSV), or run `curl -o zeitify.csv http://127.0.0.1:8080/api/export`.

### Moving from a plain `docker run` setup

Earlier instructions used `docker run -v zeitify-data:/data`. Compose uses the same volume name (`zeitify-data`), so the data is picked up automatically. Remove the old container first:

```sh
docker rm -f zeitify
./deploy.sh
```

### Without Compose

```sh
docker build -t zeitify .
docker run -d --name zeitify -p 8080:8080 -v zeitify-data:/data --restart unless-stopped zeitify
```

## Tests

```sh
cd backend && go test ./...
```

`backend/app_test.go` covers:
- the rounding rules;
- CRUD, validation and *copy tasks from*;
- cluster-mode merging;
- the timer;
- CSV import (including idempotent re-import) and export.

These tests use a temporary SQLite file and `httptest`.

Frontend unit tests cover the calendar logic (snapping, overlap layout, drag results, shown days):

```sh
cd frontend && npm test
```

Check UI changes in a browser as well (see `CLAUDE.md` for a headless screenshot setup).

## Project structure

```
Dockerfile          multi-stage image (frontend build, Go build + tests, distroless runtime)
docker-compose.yml  production service definition (port, data volume, restart, logs)
deploy.sh           deploy / backup / rollback / status / logs helper
.env.example        deployment settings
CLAUDE.md           notes for AI coding agents (verification workflow, conventions)
raycast/            Raycast extension (TypeScript/React), see raycast/README.md
backend/
  main.go           flags, HTTP routes, JSON/error helpers, client time zone
  db.go             opens SQLite and runs migrations on start (golang-migrate)
  migrations/       versioned schema changes: NNNNNN_name.up.sql / .down.sql (embedded in the binary)
  handlers.go       categories, projects, tasks (CRUD + validation)
  entries.go        time entries, timer, cluster merge, rounding
  customers.go      customers (CRUD, default templates)
  documents.go      timesheet/invoice rendering (Mustache) from selected entries
  templates/        built-in default timesheet and invoice templates (embedded)
  importexport.go   CSV import/export
  sync.go           offline support: versions (409 on conflicts), client_id for repeat-safe creates
  app_test.go       HTTP-level tests
frontend/
  vite.config.js    dev proxy /api -> :8080
  src/
    App.jsx         header, tabs (#customers/#projects/#entries/#analytics), timer bar, CSV import, toasts
    api.js          API functions; records and the timer go through offline/sync.js
    offline/        offline mode: sync.js (server or local copy, outbox, upload, conflicts),
                    local.js (pure: filtering, joins, temporary ids), idb.js (IndexedDB)
    timezone.js     the browser time zone, sent as X-Timezone
    utils.js        hh:mm formatting, "time ago", timespan presets, useNow()
    hotkeys.js      keyboard shortcut dispatcher (useHotkeys) and the help list
    components/     Modal, Select (searchable select box), Filters, forms (category/project/task/entry)
      entries/      the time entry views: EntryList, EntryCalendar, useCalendarDrag (pointer
                    drag), calendarMath (pure: snapping, overlap layout, drag results),
                    SelectionBar, InvoiceDialog, documents.js (opening rendered documents)
      customers.jsx customer form (rate, numbering, templates)
    integrations/   frontend integration plugins: registry (register/pluginFor + generic fallback),
                    jira/ (jira-cloud, jira-server); index.js imports them
    icons.js        the Iconoir icons in use
    screens/        Customers, Projects, Entries, Analytics
    styles.css      light/dark theme via CSS variables
```

## Data model

All tables live in one SQLite file. Timestamps are **unix seconds**. Durations and planned times are **minutes**.

| Table          | Columns |
|----------------|---------|
| `categories`   | `id`, `name`*, `archived` |
| `customers`    | `id`, `name`*, `timesheet_template`, `invoice_template` (HTML; empty = built-in default), `invoice_number_format` (e.g. `{n}/{yyyy}`), `next_invoice_number`, `hourly_rate` (fallback for entries whose project and task have none) |
| `projects`     | `id`, `name`*, `category_id` → categories (SET NULL), `color`* (`#rgb`/`#rrggbb`), `due_date` (YYYY-MM-DD), `hourly_rate`, `planned_budget`, `planned_minutes`, `tracking_mode` (`slot`/`cluster`, NULL = slot), `copy_tasks_from` → projects, `customer_id` → customers, `archived` |
| `tasks`        | `id`, `project_id`* → projects (CASCADE), `name`*, `due_date`, `hourly_rate`, `planned_minutes`, `rounding_minutes`, `rounding_method` (`down`/`nearest`/`up`), `billable`, `archived`, `reference` (e.g. a Jira key), `metadata` (JSON of fetched values), `metadata_synced_at`, `customer_account` |
| `time_entries` | `id`, `task_id`* → tasks (CASCADE), `start_at`*, `end_at`*, `duration`* (≥ 0), `note` |
| `timer`        | single row (`id = 1`): `task_id`, `started_at` |
| `schema_migrations` | managed by golang-migrate: current `version` and `dirty` flag |

\* required. Foreign keys are enforced (`PRAGMA foreign_keys=1`).

Behaviour:

- **Deleting** a category makes its projects uncategorized. Deleting a project or task deletes its tasks and entries.
- **Copy tasks from** copies the non-archived tasks (all fields except entries) when the project is **created**. On update the value is only stored.
- **Archiving** sets only the item's own `archived` flag. The API also returns `effectively_archived` for projects (own flag or category) and tasks (own flag, project or category), so unarchiving a category brings back everything that wasn't archived on its own.
- **Starting a timer** while another is running stops the running one and records it first.
- **Stopping a timer** rounds the elapsed time with the task's rule (default: nearest minute). In cluster mode the result is added to the task's existing entry for that day: `duration` is added, `start`/`end` widen, and notes are appended.
- **"Day"** is computed in the client's time zone, sent as the `X-Timezone` header (or a `tz` query parameter). The default is the server's local zone.

## Offline mode

Zeitify keeps working when the server can't be reached (NAS asleep, VPN down, train). While the server answers, nothing changes: every request goes to it. Its answers are also kept in the browser (IndexedDB), and on start the app loads the lists plus the last 92 days of time entries for offline use.

When the server is unreachable (network error, a 502/503/504 from a proxy, or no answer within 10 s):

- A header badge shows **Offline · n waiting**. Everything stays editable: customers, categories, projects, tasks, time entries and the timer. Reads come from the local copy, so lists, the calendar and analytics show your offline changes. Computed numbers (project totals, "last worked") update after the upload.
- Every change is stored in the browser **before** it counts as saved, so closing the tab or the browser loses nothing. Records created offline get temporary ids. Changes that use them (an entry on a task created offline) are uploaded after them, with the server's ids.
- Timer start and stop keep the times you clicked, not the upload time. The server's rounding and cluster merge apply as usual.
- Documents (timesheets, invoices), CSV import/export and Jira refreshes need the server. They are disabled or explain why while offline.

When the server answers again (checked every 10 s, and when the browser reports a connection), the changes are uploaded **in order**, by one tab at a time. Nothing is lost or written twice, and nothing is overwritten unasked:

- A create carries a `client_id`. Sent again because its reply got lost, it returns the record created the first time instead of a duplicate. Timer stops do the same.
- An edit or delete carries the version of the record it was based on. If the record was changed elsewhere in the meantime (another tab, another device, Raycast), the server refuses it (409) and the upload **stops at it**. The badge turns into **Decide a conflict**, and the dialog shows your values next to the server's:
  - **Keep mine** sends your change on top of the server's version. An edit of a record deleted on the server creates it again.
  - **Keep the server's** drops your change. If it was a create, the changes that depend on it are dropped too, and the dialog says how many.
  - A change the server refuses for other reasons (e.g. the task was archived meanwhile) can be retried or discarded.
- The same version check protects online editing: saving something another tab or device changed after you opened it shows an error, and the current version is loaded instead of being overwritten.

Opening the app without the server needs a service worker, which browsers only allow on **https://** or **http://localhost**. On a plain `http://192.168.…` address, an open tab works offline, but reloading it needs the server. Put Zeitify behind HTTPS (see [HTTPS / reverse proxy](#https--reverse-proxy)) to also reload offline.

The local copy belongs to the browser profile. Clearing site data deletes it, including changes that haven't been uploaded yet.

## REST API

JSON in and out. Errors come back as `{"error": "..."}` with 400 (validation or unknown reference), 404, 409 (conflict, see below) or 500.

For offline clients (see [Offline mode](#offline-mode)):

- Every record has a `version` that grows with each change. A PUT may send the `version` it is based on, and a DELETE `?version=N`. If the record changed since, nothing is written and the reply is 409 `{"error", "conflict": true, "current": <record>}`. Without a version (or with 0) there is no check.
- POST creates may send a `client_id` (any string up to 100 characters). A repeated create with the same `client_id` returns the first record (200) instead of creating another.
- `POST /api/timer/start`, `POST /api/timer/stop` and `PATCH /api/timer` accept `at` (unix seconds of the action; times in the future count as now) and `expect_started_at` (the `started_at` of the timer the client saw running, 0 for none). On a mismatch the reply is 409 with the current timer. A stop with a `client_id` sent again returns the first result. A start with `at` sent again is a no-op.

| Method | Path | Notes |
|--------|------|-------|
| GET/POST | `/api/customers` | list includes `project_count`; templates are checked when saving |
| PUT/DELETE | `/api/customers/{id}` | deleting keeps the projects (they lose the customer) |
| GET | `/api/customers/default-templates` | `{timesheet_template, invoice_template}`: the built-in defaults |
| GET | `/api/customers/{id}/next-invoice-number` | `?date=YYYY-MM-DD` → `{number, counter}`. Send `invoice.counter` with the invoice to advance the counter. |
| POST | `/api/tasks/{id}/sync` | fetch the task's reference metadata again → task |
| POST | `/api/projects/{id}/sync` | refresh all referencing tasks of a project → `{synced, failed: [{task, error}]}` |
| GET | `/api/integrations` | registered plugin types, configured instances and project bindings |
| POST | `/api/documents/{kind}` | `kind` = `timesheet` or `invoice`; body `{entry_ids, invoice?: {number, date, due_date, tax_rate}}` → HTML. All entries must belong to projects of one customer. |
| GET/POST | `/api/categories` | list includes `project_count` (non-archived projects) |
| PUT/DELETE | `/api/categories/{id}` | |
| GET/POST | `/api/projects` | list includes `effectively_archived`, `last_worked` (unix) and `total_minutes` |
| PUT/DELETE | `/api/projects/{id}` | |
| GET/POST | `/api/tasks` | `?project_id=`; includes `effectively_archived`, `last_worked`, `total_minutes` |
| PUT/DELETE | `/api/tasks/{id}` | |
| GET/POST | `/api/entries` | `?from=&to=` (unix, start in [from, to)), `&project_id=&task_id=`; `project_id` may list several projects (`project_id=1,2` or repeated). Newest first; joined with task, project and category names. |
| GET/PUT/DELETE | `/api/entries/{id}` | PUT body `{task_id, start, end, duration?, note}`; `duration` defaults to (end-start)/60 |
| GET | `/api/timer` | `{running, task_id, started_at, task_name, project_*, note}` |
| POST | `/api/timer/start` | `{task_id, note?, at?, expect_started_at?}`. Stops and records a running timer first (returned as `stopped`). 400 if the task is archived (directly or through its project/category). |
| PATCH | `/api/timer` | `{note}`: change the running timer's note; 409 if no timer is running |
| POST | `/api/timer/stop` | `{note?, at?, expect_started_at?, client_id?}` → `{entry}` (null if nothing was running). A non-empty `note` replaces the timer's note; otherwise the timer's note is used. |
| GET | `/api/search` | `?q=&include_archived=0&limit=50` (max 200): note search, see below |
| POST | `/api/import` | raw CSV body or multipart field `file` → `{imported, skipped, categories_created, projects_created, tasks_created, errors[]}` |
| GET | `/api/export` | same filters as entries, plus `tz`; returns a CSV download |

Example:

```sh
curl -X POST localhost:8080/api/categories -d '{"name":"Clients"}'
curl -X POST localhost:8080/api/projects -d '{"name":"Website","color":"#4363d8","category_id":1,"tracking_mode":"slot"}'
curl -X POST localhost:8080/api/tasks -d '{"project_id":1,"name":"Design","rounding_minutes":15,"rounding_method":"up","billable":true}'
curl -X POST localhost:8080/api/timer/start -d '{"task_id":1,"note":"Daily standup"}'
curl -X PATCH localhost:8080/api/timer -d '{"note":"Daily standup + planning"}'
curl -X POST localhost:8080/api/timer/stop
curl 'localhost:8080/api/search?q=standup' 
curl -X POST --data-binary @export.csv -H 'X-Timezone: Europe/Berlin' localhost:8080/api/import
```

### Note search

`GET /api/search?q=` searches **only the notes** of time entries:
- Every whitespace-separated word must occur in the note.
- Matching is by substring and ignores case and accents: `ANDERUNG ubersicht` matches "Größenänderung der Übersicht".
- `ß` does not match `ss`.
- Words shorter than 3 characters are matched as plain substrings, which ignore case only for ASCII letters.
- Quotes, `*`, `%` and `AND`/`OR`/`NOT` in the query are treated as plain text.

Results group identical notes of the same task, most recently used first. Archived items are left out unless `include_archived=1`.

```json
[{ "note": "Daily standup", "task_id": 9, "task_name": "Meetings", "project_id": 4,
   "project_name": "Website relaunch", "project_color": "#f58231", "category_name": "Clients",
   "effectively_archived": false, "count": 23, "total_minutes": 345, "last_used": 1790593620,
   "entry_ids": [512, 498, 471] }]
```

`entry_ids` lists the newest entries first, at most 50. Search is backed by an SQLite FTS5 index (`entry_notes_fts`, trigram tokenizer) that triggers keep in sync with `time_entries`.

## Deep links

The web app reads optional parameters after the screen name in the URL hash:

| URL | Opens |
|-----|-------|
| `#customers?customer=3` | Customers, with that customer expanded and selected |
| `#projects?task=9` | Projects, with the task's category and project expanded and the task selected |
| `#projects?project=4` / `#projects?category=2` | that project or category, expanded and selected |
| `#entries?entry=123` | Time entries for that entry's day, with the entry selected (`e` edits it) |
| `#entries?task=9&preset=all` | Time entries of one task (also works for `#analytics`; remove it with `f` or the chip's ×) |
| `#entries?preset=week&project=4,7` | Time entries with those filters (`project` takes one or more ids) (`preset` is one of `today`, `yesterday`, `week`, `lastweek`, `month`, `lastmonth`, `year`, `all`) |
| `#entries?from=2026-09-01&to=2026-09-03` | a custom timespan (both ends inclusive); also works for `#analytics` |
| `#entries?preset=last&count=7&unit=day` | the last 7 days (`unit`: `day`, `week`, `month`, `year`) |
| `#entries?view=calendar` | the calendar (or `view=list`); combines with the other parameters |

- Links to archived items turn on "Show archived" for that visit.
- Unknown items show an error message.
- **Filters are always in the URL.** Every change of the timespan, the projects or the task on Time entries and Analytics is a step in the browser history, so Back and Forward go through the filters, and a reload or a shared URL shows the same thing. A missing parameter has its default (this month, all projects, no task).
- `customer`, `category`, `entry` and `view`, and `project` and `task` on Projects, only select something. They are removed from the URL once applied.

## Integrations

Integrations connect projects to external systems. Each one is a **plugin**: a Go package under `backend/integration/<type>/` that is compiled into the binary.
- Instances and project bindings are configured in **`zeitify.yaml`**; see `zeitify.example.yaml`.
- `${VAR}` in a value is read from the environment, which keeps tokens out of the file. An unset variable stops the server with a clear error; comments are ignored. In compact `{…}` style, quote it: `{token: "${JIRA_TOKEN}"}`.
- **Environment overrides:** a variable `ZEITIFY__<path>` sets the value at that path, overriding the file or adding to it. A `zeitify.yaml` isn't needed at all if everything is set this way.
  - `__` separates the keys, matched case-insensitively with `_` standing for `-`: `ZEITIFY__INTEGRATIONS__JIRA_BAYWA__URL` is `integrations.jira-baywa.url`.
  - A number indexes a list, and the next free index appends: `ZEITIFY__PROJECTS__0__PROJECT=Freelance`, `ZEITIFY__PROJECTS__1__PROJECT_ID=7`.
  - New keys are created in lower case with underscores (`JIRA_BAYWA` → `jira_baywa`), so a new instance must be referenced by that name.
  - Values are taken as written (no `${VAR}` expansion); `true` or `30` work where a setting expects a bool or number.
  - The startup log lists the names of the applied variables, never their values. With Docker, put them in `.env`.
- **Applying changes:** the file is read at startup, so restart after changing it.
- **Errors:** config errors (unknown type, typos in plugin settings, a project bound to an unknown instance) stop the server at startup.

```yaml
integrations:
  jira-baywa:
    type: jira-cloud
    url: https://baywa.atlassian.net
    email: you@example.com
    api_token: ${JIRA_BAYWA_TOKEN}
    metadata:                         # task metadata key → path in the Jira issue JSON
      summary: fields.summary
      status: fields.status.name
projects:
  - project: Freelance                # or project_id: 7
    integration: jira-baywa
```

**In the app:**
- **Reference field:** a task of a bound project gets a reference field ("Jira issue"). It accepts `ABC-123` or a pasted Jira link and normalizes it to the key. Invalid keys are rejected.
- **Key from the task name:** if the field is empty, the key is taken from the task name when everything before the first `:` is a valid key. For example, "MYC-111: Attachments bei Ticketsystem" gets `MYC-111`; "Meeting: Planning" gets nothing.
  - This happens when you save a task. Clearing the key and keeping the name keeps it cleared.
  - **Refresh Jira data** fills in tasks that have no key yet.
  - CSV import sets keys for imported tasks; their data is fetched on the next refresh.
- **Fetching on save:** saving a new reference fetches the metadata. If the fetch fails (issue missing, Jira unreachable), the task is still saved and a warning is shown.
- **Where it shows:** the task form lists the metadata, with **Refresh** and **Open ↗**. Task rows show the key and summary.
- **Refreshing:** **Refresh Jira data** under a project's tasks refreshes all its tasks.
- **Read-only:** nothing is written to Jira.
- **Copying:** "Copy tasks from" copies references and metadata.
- **Projects without an integration:** they keep any reference as plain text.

**In templates:**
- Each entry has `reference` and `meta`, e.g. `{{meta.status}}`.
- When a task has a reference, `issue_key` is that key and `issue_summary` is the fetched `summary`. The BayWa Zeitnachweis therefore shows the Jira summary.

### Jira Cloud and Jira Server / Data Center

There are two plugins. They share one client (`backend/integration/jira`) for field mapping, issue keys and error handling, and differ where the platforms differ:

| | `type: jira-cloud` | `type: jira-server` |
|---|---|---|
| For | Jira Cloud (`*.atlassian.net`) | Jira Server / Data Center (on-premise) |
| Auth | `email` + `api_token` ([create one](https://id.atlassian.com/manage-profile/security/api-tokens)), required | `auth: {type: token, token}` (personal access token, Jira 8.14+), `auth: {type: basic, user, password}`, or none (anonymous) |
| API | REST v3; rich-text fields (Atlassian Document Format) are converted to plain text | REST v2 |
| URL | `https://` required | `http://` or `https://` |
| TLS | public certificates | `ca_file` (PEM) for an internal certificate authority; `insecure_skip_verify: true` as a last resort |

Common settings:
- `url`: the Jira site.
- `label` (optional): how the reference is called in the UI.
- `timeout` (optional): request timeout, default 15s.
- `metadata`: key → dotted path into the issue JSON. Only the mapped fields are requested.

**Paths:**
- On a list, a number picks an element (`fields.components.0.name`), and any other key maps over all elements (`fields.components.name` → `Backend, SOAP`).
- Objects resolve to their `name`, `displayName`, `value` or `key`.
- Missing values are empty.
- Custom fields are addressed by id, e.g. `fields.customfield_10014`.

### Docker

1. Copy `zeitify.example.yaml` to `zeitify.yaml` and `docker-compose.override.example.yml` to `docker-compose.override.yml`. Compose loads the override file automatically; it mounts the config and passes the tokens. For `jira-server` with an internal CA, mount the PEM file too (see the comment in the override example).
2. Put the tokens in `.env`, e.g. `JIRA_BAYWA_TOKEN=…`.
3. Run `./deploy.sh` as usual.

Both copied files are gitignored.

### Writing a plugin

Create `backend/integration/<type>/`, implement `integration.Integration` and register a factory. Plugins for the same product can share a client package without a registration, as `jiracloud` and `jiraserver` share `integration/jira`.

```go
func init() { integration.Register("github", New) }

// New decodes the instance's YAML (use KnownFields so typos fail at startup).
func New(name string, node *yaml.Node) (integration.Integration, error)

type Integration interface {
	ReferenceLabel() string                                   // "GitHub issue"
	NormalizeReference(ref string) (string, error)            // validate + canonicalize user input
	Fetch(ctx context.Context, ref string) (integration.Item, error) // Item{Metadata: map[string]string}
	URL(ref string) string                                    // link to the item ("" if none)
}
```

Optionally, also implement `integration.ReferenceInferrer` (`InferReference(text) (ref, ok)`) to recognize references in task names. The Jira client does this for `KEY-123: …`.

To finish:
- Add `_ "zeitify/integration/<type>"` to the imports in `main.go`.
- Return `*integration.NotFoundError` for unknown items.
- Test against an `httptest` server, like `integration/jiraserver/jiraserver_test.go`.

Plugins are compiled in rather than loaded at runtime, because Go's `plugin` package needs cgo and an identical toolchain, which the static Docker image doesn't have.

**Frontend side (optional).** How an integration's data is shown is a frontend plugin of the same type, in `frontend/src/integrations/<type>/`:

```js
import { register } from '../registry'

register('github', {
  name: 'GitHub',                       // display name
  shortName: 'GitHub',                  // "Refresh GitHub data"
  Icon: GithubCircle,                   // from ../../icons (Iconoir)
  referencePlaceholder: 'owner/repo#123',
  TaskBadge: ({ task }) => …,           // inline on task rows
  MetadataView: ({ task }) => …,        // fetched data in the task form
})
```

- Import the module in `frontend/src/integrations/index.js`.
- Core components only call `pluginFor(type)`.
- A type without a frontend plugin uses the generic presentation: the reference as a badge, and all metadata as key/value rows. So a backend plugin works without frontend code.
- Example: the Jira plugin (`integrations/jira/`) registers `jira-cloud` and `jira-server` with one presentation. It shows the summary first and the status as a colored chip.

## Timesheets and invoices

Documents are rendered by the backend from the selected time entries with the customer's template (or the built-in default in `backend/templates/`). They are shown in the browser; invoices open the print dialog, where "Save as PDF" creates the file. Nothing is stored: the invoice number, dates and VAT are entered each time. The browser remembers the last number to suggest the next one (`2026-007` → `2026-008`), as well as the VAT rate and payment days.

Templates use [Mustache](https://mustache.github.io/mustache.5.html):
- `{{value}}` inserts a value, HTML-escaped.
- `{{#list}}…{{/list}}` repeats for every item; inside, use the item's fields directly.
- `{{^list}}…{{/list}}` shows only when the list is empty.

The values are prepared on the server:
- Dates are `dd.mm.yyyy` (`date_short`: `dd.mm.yy`) and durations `h:mm`.
- Hours and money have two decimals in English format (`11601.70`). Every number also has a German twin under `de`: `{{de.amount}}` gives `11.601,70`, and `{{totals.de.gross}}` the German total.
- The default invoice appends "EUR" to amounts; edit the template to change the currency.
- Mustache also reads tags inside HTML comments, so don't put `{{…}}` in comments.

| Placeholder | Content |
|-------------|---------|
| `{{customer.name}}`, `{{today}}` | customer name, today's date |
| `{{period.from}}`, `{{period.to}}` | first and last day of the selected entries (`from_short`, `to_short`: `dd.mm.yy`; `month`: "April 2026", `month_de`: German month name) |
| `{{period.month_start}}`, `{{period.month_end}}` | whole months: the 1st of the first entry's month and the last day of the last entry's month, e.g. 01.10.2026 and 31.10.2026 (`month_start_short`, `month_end_short`: `dd.mm.yy`) |
| `{{#days}}` | per day: `date`, `date_short`, `iso_date`, `weekday`, `weekday_de` ("Mittwoch"), `weekday_de_short` ("Mi"), `duration`, `hours`, `entries` |
| `{{#entries}}` | per entry: `date`, `date_short`, `iso_date`, `weekday`, `weekday_de`, `weekday_de_short`, `start`, `end` (empty for cluster-mode projects), `duration`, `hours`, `project`, `category`, `task`, `note`, `billable`, `rate`, `amount`, `issue_key` and `issue_summary` (a ticket key like `BWEBMK-6775` and the text after it, taken from the note or else the task name) |
| `{{#lines}}` | per project + task + rate: `project`, `task`, `duration`, `hours`, `rate`, `amount`, `billable` |
| `{{#billable_lines}}` | only the lines that are billable with an hourly rate (what an invoice charges), numbered with `pos` |
| `{{#rates}}`, `{{rate_totals.*}}` | one line per hourly rate (`pos`, `rate`, `duration`, `hours`, `amount`) for invoices with a single "consulting" position; `rate_totals` has the same fields as `totals`, for those lines |
| `{{#projects}}` | per project: `name`, `duration`, `hours`, `amount` |
| `{{#accounts}}`, `{{has_accounts}}` | time per customer account of the tasks, sorted: `account` (empty for entries without one, listed last), `duration`, `hours`, `amount`. The `hours` always add up to `totals.hours`, so one account can differ by 0.01 from its own rounded time. `has_accounts` is true when at least one entry has an account, for `{{#has_accounts}}…{{/has_accounts}}` around the section |
| `{{totals.*}}` | `entries`, `duration`, `hours`, `net`, `tax_rate`, `tax`, `gross`, `has_tax` (for `{{#totals.has_tax}}…{{/totals.has_tax}}`), plus `de` |
| `{{invoice.*}}` | `number`, `date`, `due_date` as entered (default: today, plus 14 days) |
| per entry: `{{customer_account}}` | the task's customer account |
| per entry: `{{reference}}`, `{{meta.*}}` | the task's integration reference and fetched metadata, e.g. `{{meta.status}}` |

How amounts are calculated:
- **What's charged:** every selected entry with a rate. Selecting entries for an invoice is the decision to bill them; the task's Billable flag is available to templates but doesn't filter.
- **Rate:** the project's hourly rate. A task's own rate is used only when its project has no rate, and the customer's rate only when neither has one.
- **Line amounts:** shown hours (rounded to two decimals) × rate, rounded to cents. So "105,47 h × 110,00 = 11.601,70" always checks out on paper.
- **Net:** the sum of the lines shown. Use `totals` with `billable_lines`, and `rate_totals` with `rates`.
- **VAT:** net × VAT %.

The customer form lists all placeholders and offers "Reset to default".

## CSV format

Semicolon-separated, UTF-8 (a BOM is accepted), and fields may be quoted. The first row is a header, and columns are matched **by name**, so order doesn't matter. Without a header the order below is assumed.

```
type;date;unix_start;unix_end;day;start;end;category;project;task;subtask;amount;amount_decimal;rate;sum;rounding_minutes;rounding_method;note
```

How import reads each row:

| Column | Used as |
|--------|---------|
| `project` | required; matched case-insensitively within the category, created if missing (gets an unused palette color, slot mode) |
| `category` | optional; created if missing |
| `task` + `subtask` | task name `task / subtask`; falls back to the project name; created if missing |
| `unix_start`, `unix_end` | start/end (seconds; milliseconds are detected). Fallback: `date` + `start`/`end` (`YYYY-MM-DD`, `DD.MM.YYYY`, `MM/DD/YYYY`; `HH:MM[:SS]`). An end before the start means the entry crosses midnight. |
| `amount_decimal` → `amount` → end−start | duration (decimal hours with `.` or `,`; or `h:mm[:ss]`) |
| `rate`, `rounding_minutes`, `rounding_method` | set on **newly created** tasks (rate > 0 also marks the task billable) |
| `note` | entry note |
| `type`, `day`, `sum` | ignored on import |

- Rows with the same task, start and end as an existing entry are skipped, so importing the same file again is safe.
- Rows that fail are reported in `errors` with their line number; the other rows are still imported.

Export writes these values for each column:
- `type`: always `time`.
- `date`, `day`, `start`, `end`: in the requested time zone. `start` and `end` are empty for cluster-mode projects.
- `subtask`: always empty.
- `rate`: the task's rate, or the project's if the task has none, or the customer's if neither has one.
- `sum`: rate × hours, only for billable tasks.

## Database migrations

Schema changes are managed with [golang-migrate](https://github.com/golang-migrate/migrate). The files in `backend/migrations/` are embedded into the binary, and every start applies the pending ones (`openDB` → `migrateDB`), so upgrading a running installation only needs a restart with the new binary. golang-migrate stores the current version in the `schema_migrations` table.

| Version | File | Change |
|---------|------|--------|
| 1 | `000001_init` | initial schema. It uses `IF NOT EXISTS`, so databases from the first release (created before migrations existed) adopt it without changes. |
| 2 | `000002_archived` | adds `archived` to categories, projects and tasks |
| 3 | `000003_timer_note` | adds `note` to the running timer |
| 4 | `000004_note_search` | FTS5 index over entry notes (`entry_notes_fts`) plus sync triggers; indexes existing notes |
| 5 | `000005_customers` | `customers` table and `projects.customer_id`. There's no SQL foreign key because SQLite can't drop such a column in the down migration; the handlers enforce the link. |
| 6 | `000006_task_references` | `reference`, `metadata`, `metadata_synced_at` on tasks (integrations) |
| 7 | `000007_invoice_numbers` | `invoice_number_format` and `next_invoice_number` on customers |
| 8 | `000008_customer_rate` | `hourly_rate` on customers (fallback rate) |
| 9 | `000009_offline_sync` | `version` and `client_id` on every record, and `timer_stops` (offline mode) |
| 10 | `000010_task_customer_account` | `customer_account` on tasks |

### Adding a migration

1. Create the next pair of files with the following number, for example `backend/migrations/000003_add_project_client.up.sql` and `.down.sql`.
   - Each file runs in one transaction, and may contain several statements.
   - The down file must undo the up file exactly.
   - Never edit a migration that has been released; add a new one instead.
2. Update the structs, `SELECT`/`INSERT`/`UPDATE` statements and validation in `handlers.go` or `entries.go`.
3. Run `go test ./...`.
   - `TestMigrations` upgrades a fresh database and one from the first release.
   - `TestMigrationsDown` checks that every down migration reverses its up migration.

To create the files with the CLI instead (optional):

```sh
go run -tags sqlite github.com/golang-migrate/migrate/v4/cmd/migrate@v4.20.1 create -ext sql -dir backend/migrations -seq add_project_client
```

### Manual operations

Use the CLI with the pure-Go `sqlite` driver (build tag `sqlite`, URL scheme `sqlite://`). Stop the app and back up the database first.

```sh
MIGRATE="go run -tags sqlite github.com/golang-migrate/migrate/v4/cmd/migrate@v4.20.1"
$MIGRATE -path backend/migrations -database "sqlite://backend/zeitify.db" version   # current version
$MIGRATE -path backend/migrations -database "sqlite://backend/zeitify.db" down 1    # roll back one step
$MIGRATE -path backend/migrations -database "sqlite://backend/zeitify.db" force 2   # clear a dirty state after fixing it by hand
```

If a migration fails, the app refuses to start and `schema_migrations.dirty` is set. Restore the backup, or fix the database by hand and run `force <version>`.

## Development notes

- PUT requests replace the whole object, including `archived`; send the current value back when you aren't changing it. Lists always include archived items, so clients filter them.
- The DB uses a single connection (`SetMaxOpenConns(1)`) and WAL mode; that's enough for a single-user app.
- The frontend reloads data by bumping a `version` counter in `App.jsx` (`refresh()`); every screen refetches when it changes.
- Filters are shared by the entries and analytics screens. Timespans are resolved in the browser's time zone (`utils.resolveRange`).

---

## Original specification

I want to create a time management application.

Data model:

1. There should be a project category (named category) with only name.
2. There should be a project with following attributes: name (required), category (reference to category) (not required), color (hex, required), due date (not required), default hourly rate (not required), planed budget (not required), planed time (hours & minutes, not required), timer tracking mode (Slot Mode: For each timer, a time entry including start- and end times is created. Cluster Mode: Recorded times of the same task are merged into one sum per day. Start-and end times are not displayed, not required), copy tasks from (project reference, not required)
3. There should be a task: project (reference, required), name (required), due date (not required), hourly rate (not required), planed time (hours and minutes, not required), time rounding (not required: minutes and down, nearest or up), billable (checkbox, not required)
4. There should be a time entry: task (reference, required), start (date time, required), end (date time, required), duration (hours and minutes, required, 0 allowed), note (text, not required)

GUI:

1. On the first screen, a stack of categories shown, if click on a closed category, its projects are shown, click on open category hides its projects. Category has (n projects) after it name. On click at project, its tasks are shown. Under the project name: Last worked: n minutes or hours or etc ago. On the right side of the task, hh:mm of all its worked entries.
2. Second screen: on the top 2 filters:
  - timespan selection to filter shown time entries
  - project selection to filter shown
3. Third screen with analytics and the same filters as second screen. Following analytics:
  - worked time
  - hrs./day
  - days worked
  - and a timeline with a day on scala and time entries shown stacked on a bar

  Import/Export: There should be possible to import following csv:
  type;date;unix_start;unix_end;day;start;end;category;project;task;subtask;amount;amount_decimal;rate;sum;rounding_minutes;rounding_method;note

Implement db as sqlite, backend in golang, frontend in reactjs

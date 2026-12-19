# Zeitify for Raycast

Keyboard-fast time tracking with your self-hosted [Zeitify](../README.md): one search prompt for tasks, projects, categories and notes, with timer, logging and browser actions on every result, plus a menu bar timer.

## Install (private use)

Requirements: macOS with [Raycast](https://raycast.com), Node 22+, and a running Zeitify server (this repo's backend, version with migration 4 or newer).

```sh
cd raycast
npm install
npm run dev        # builds the extension, adds it to Raycast and watches for changes
```

Stop `npm run dev` once it has loaded: the extension stays installed. Run it again after pulling changes.

On first use Raycast asks for the preferences below. Then:
- assign hotkeys in Raycast Settings → Extensions → Zeitify, for example ⌥⌘T for **Search Task** and ⌥⌘S for **Toggle Timer**;
- enable **Zeitify Menu Bar** to see the running timer.

## Commands

| Command | What it does |
|---------|--------------|
| **Search Task** | The main command (see below). |
| **Stop Timer** | Stops the running timer. An optional argument replaces the timer's note. |
| **Toggle Timer** | Stops the running timer, or resumes the most recently worked task. Bind it to a hotkey. |
| **Zeitify Menu Bar** | Shows elapsed time and task while a timer runs. The menu has Stop, recent tasks to switch to, today's total, Create Task…, Search Task…, and Open Zeitify (Projects / Time Entries / Analytics). Refreshes every minute and right after every change made from Raycast. |
| **Create Task** | Form to create a task: name (optional argument) and project (preselected: the most recently worked one). ⌘↵ creates it, ⌘⇧↵ creates it and starts its timer. |
| **Open Zeitify** | Opens the web app; the optional argument picks the screen. |

### Search Task

**Empty query:** the **running timer**, **recent tasks** and **today's entries**.

**Typing** searches everything:
- **Tasks, projects and categories** are matched by name, including their parents' names: `web des` finds *Clients › Website relaunch › Design*. Matching ignores case and accents. Results rank by match quality, then most recently worked; the running task comes first.
- **Notes** are searched by the server, and **entries appear only when their note matches**. A query that matches a task's name shows the task, not its entries. Identical notes of a task are grouped (`Daily standup · 23×`).

The last result, **Create Task "‹query›"…**, opens the Create Task form with the query as the name (also offered when nothing matches).

The dropdown in the search bar narrows the results to Tasks, Projects, Categories or Notes. **Everything, Including Archived** also shows archived items, which are hidden otherwise.

Actions per result (↵ = first, ⌘↵ = second):

| Result | ↵ | ⌘↵ | More |
|--------|---|----|------|
| Running timer | Stop Timer | Stop with Note… | Edit Note… (⌘E), Open in Zeitify (⌘O) |
| Task | Start Timer (Stop if running) | Start with Note… | Log Time… (⌘L), New Task in ‹project›… (⌘N), Show Entries (⌘⇧E), Open in Zeitify (⌘O), Archive (⌃X), Copy Path |
| Project | Start Timer on its last-used task | Show Tasks | New Task… (⌘N), Log Time… (⌘L), Open in Zeitify (⌘O), Open Time Entries / Analytics in Zeitify, Archive (⌃X) |
| Category | Show Projects | Open in Zeitify | Archive (⌃X), Copy Name |
| Note | Continue (start its task with this note) | Show Matching Entries | Open Latest Entry in Zeitify, Copy Note |
| Entry | Continue | Duplicate… (⌘D) | Edit… (⌘E), Delete (⌃X), Open in Zeitify (⌘O), Copy as Text |

- **Archived results** offer only Unarchive, Show Entries and Open in Zeitify; they can't start a timer.
- **Open in Zeitify** uses the web app's deep links, so it lands on the exact task, project, category or entry, with that item selected (press `e` there to edit it).

## Preferences

| Preference | Default | Notes |
|------------|---------|-------|
| Server URL | `http://localhost:8080` | Where Zeitify runs |
| Username / Password | empty | Basic Auth, when Zeitify is behind a reverse proxy with authentication (recommended for remote servers). Only used for API calls; the browser asks for its own login. |
| Browser | system default | Browser for "Open in Zeitify" |
| Recent Tasks (menu bar) | 5 | |

## Development

```sh
npm run dev          # develop in Raycast (macOS)
npm run lint         # ray lint: manifest, icon, ESLint, Prettier
npm run build        # ray build: compile + type check
npm test             # vitest
```

Layout:

```
src/lib/          pure TypeScript, no Raycast imports (unit-tested)
  client.ts       REST client: Basic Auth, X-Timezone header, typed errors
  catalog.ts      joins categories/projects/tasks; search ranking; recent and last-used tasks
  format.ts       hh:mm, time ago, day bounds, parsing of times and durations
  links.ts        deep links into the web app
  types.ts        API types (mirror the Go structs)
src/api.ts        preferences → client, browser, menu bar refresh, toasts/HUDs, timer actions
src/hooks.ts      cached data hooks (useCachedPromise)
src/components/   result items with their actions, drill-down lists, forms
src/*.ts(x)       one file per command
test/             vitest: catalog/format unit tests, view render tests (with a @raycast/api
                  stand-in), and a client integration test against a real backend
```

**Tests:**
- `test/client.test.ts` builds the backend with Go (`../backend`) or uses `$ZEITIFY_BIN`, starts it on a free port with a temporary database, and is skipped when neither is available.
- `test/ui.test.tsx` renders the commands with `react-dom/server` and a stand-in for `@raycast/api` (`test/raycast-mock.tsx`). It checks sections, items and the order of actions (↵ is the first action, ⌘↵ the second), so the views can be checked without Raycast.

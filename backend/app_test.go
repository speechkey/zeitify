package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/golang-migrate/migrate/v4"
	migratesqlite "github.com/golang-migrate/migrate/v4/database/sqlite"
	"github.com/golang-migrate/migrate/v4/source/iofs"
)

func newTestServer(t *testing.T) (*App, *httptest.Server) {
	t.Helper()
	db, err := openDB(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	app := &App{db: db}
	mux := http.NewServeMux()
	app.routes(mux)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return app, srv
}

func call(t *testing.T, srv *httptest.Server, method, path string, body any, out any) int {
	t.Helper()
	var rd io.Reader
	switch b := body.(type) {
	case nil:
	case string:
		rd = strings.NewReader(b)
	default:
		buf, _ := json.Marshal(b)
		rd = bytes.NewReader(buf)
	}
	req, _ := http.NewRequest(method, srv.URL+path, rd)
	req.Header.Set("X-Timezone", "Europe/Berlin")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	if out != nil {
		if s, ok := out.(*string); ok {
			*s = string(data)
		} else if err := json.Unmarshal(data, out); err != nil {
			t.Fatalf("%s %s: decode %q: %v", method, path, data, err)
		}
	}
	return resp.StatusCode
}

func TestRoundDuration(t *testing.T) {
	i := func(n int64) *int64 { return &n }
	s := func(v string) *string { return &v }
	cases := []struct {
		secs   int64
		step   *int64
		method *string
		want   int64
	}{
		{89, nil, nil, 1},
		{91, nil, nil, 2},
		{16 * 60, i(15), s("up"), 30},
		{16 * 60, i(15), s("down"), 15},
		{22 * 60, i(15), s("nearest"), 15},
		{23 * 60, i(15), s("nearest"), 30},
		{15 * 60, i(15), s("up"), 15},
		{0, i(15), s("up"), 0},
	}
	for _, c := range cases {
		if got := roundDuration(c.secs, c.step, c.method); got != c.want {
			t.Errorf("roundDuration(%d, %v, %v) = %d, want %d", c.secs, c.step, c.method, got, c.want)
		}
	}
}

func TestCRUDAndCopyTasks(t *testing.T) {
	_, srv := newTestServer(t)
	var cat Category
	if code := call(t, srv, "POST", "/api/categories", map[string]any{"name": "Clients"}, &cat); code != 201 {
		t.Fatalf("create category: %d", code)
	}
	var p1 Project
	call(t, srv, "POST", "/api/projects", map[string]any{"name": "Template", "color": "#112233", "category_id": cat.ID}, &p1)
	call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": p1.ID, "name": "Design", "billable": true, "rounding_minutes": 15, "rounding_method": "up", "customer_account": " KST-1 "}, nil)
	call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": p1.ID, "name": "Dev"}, nil)

	var p2 Project
	call(t, srv, "POST", "/api/projects", map[string]any{"name": "Copy", "color": "#445566", "copy_tasks_from": p1.ID}, &p2)
	var tasks []Task
	call(t, srv, "GET", "/api/tasks?project_id="+strconv.FormatInt(p2.ID, 10), nil, &tasks)
	if len(tasks) != 2 || tasks[0].Name != "Design" || !tasks[0].Billable || *tasks[0].RoundingMethod != "up" ||
		tasks[0].CustomerAccount != "KST-1" || tasks[1].CustomerAccount != "" {
		t.Fatalf("copied tasks = %+v", tasks)
	}

	if code := call(t, srv, "POST", "/api/projects", map[string]any{"name": "Bad", "color": "red"}, nil); code != 400 {
		t.Errorf("invalid color accepted: %d", code)
	}
	if code := call(t, srv, "POST", "/api/projects", map[string]any{"name": "Bad", "color": "#fff", "category_id": 999}, nil); code != 400 {
		t.Errorf("unknown category accepted: %d", code)
	}

	var cats []Category
	call(t, srv, "GET", "/api/categories", nil, &cats)
	if len(cats) != 1 || cats[0].ProjectCount != 1 {
		t.Fatalf("categories = %+v", cats)
	}
}

func TestClusterModeMerges(t *testing.T) {
	app, srv := newTestServer(t)
	var p Project
	call(t, srv, "POST", "/api/projects", map[string]any{"name": "C", "color": "#123456", "tracking_mode": "cluster"}, &p)
	var task Task
	call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": p.ID, "name": "T"}, &task)

	loc, _ := time.LoadLocation("Europe/Berlin")
	day := time.Date(2026, 3, 2, 9, 0, 0, 0, loc).Unix()
	for _, start := range []int64{day, day + 3*3600} {
		tx, _ := app.db.Begin()
		if _, err := recordTime(tx, task.ID, start, start+1800, 30, "x", "cluster", loc); err != nil {
			t.Fatal(err)
		}
		tx.Commit()
	}
	var entries []Entry
	call(t, srv, "GET", "/api/entries", nil, &entries)
	if len(entries) != 1 || *entries[0].Duration != 60 || entries[0].End != day+3*3600+1800 {
		t.Fatalf("entries = %+v", entries)
	}
}

func TestTimer(t *testing.T) {
	app, srv := newTestServer(t)
	var p Project
	call(t, srv, "POST", "/api/projects", map[string]any{"name": "P", "color": "#123456"}, &p)
	var task Task
	call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": p.ID, "name": "T", "rounding_minutes": 15, "rounding_method": "up"}, &task)

	var st TimerState
	call(t, srv, "POST", "/api/timer/start", map[string]any{"task_id": task.ID}, &st)
	if !st.Running || st.TaskID != task.ID {
		t.Fatalf("timer = %+v", st)
	}
	// Pretend the timer was started 20 minutes ago.
	app.db.Exec(`UPDATE timer SET started_at = started_at - 1200`)
	var stopped struct{ Entry *Entry }
	call(t, srv, "POST", "/api/timer/stop", nil, &stopped)
	if stopped.Entry == nil || *stopped.Entry.Duration != 30 {
		t.Fatalf("stopped = %+v", stopped.Entry)
	}
	call(t, srv, "GET", "/api/timer", nil, &st)
	if st.Running {
		t.Fatal("timer still running")
	}
}

func TestImportExport(t *testing.T) {
	_, srv := newTestServer(t)
	csvData := "type;date;unix_start;unix_end;day;start;end;category;project;task;subtask;amount;amount_decimal;rate;sum;rounding_minutes;rounding_method;note\n" +
		"time;2026-03-02;1772438400;1772443800;Mon;09:00;10:30;Work;Website;Design;;1:30;1,5;80;120;15;up;\"first; with semicolon\"\n" +
		"time;2026-03-03;;;Tue;14:00;14:45;Work;Website;Dev;API;0:45;;;;;;\n" +
		"time;2026-03-03;;;Tue;10:00;11:00;;Private;;;;;;;;;\n"
	var res ImportResult
	if code := call(t, srv, "POST", "/api/import", csvData, &res); code != 200 {
		t.Fatalf("import: %d", code)
	}
	if res.Imported != 3 || res.CategoriesCreated != 1 || res.ProjectsCreated != 2 || res.TasksCreated != 3 || len(res.Errors) != 0 {
		t.Fatalf("import result = %+v", res)
	}
	// Re-import is idempotent.
	call(t, srv, "POST", "/api/import", csvData, &res)
	if res.Imported != 0 || res.Skipped != 3 {
		t.Fatalf("re-import result = %+v", res)
	}

	var entries []Entry
	call(t, srv, "GET", "/api/entries", nil, &entries)
	byTask := map[string]Entry{}
	for _, e := range entries {
		byTask[e.TaskName] = e
	}
	if e := byTask["Design"]; *e.Duration != 90 || e.Note != "first; with semicolon" || *e.CategoryName != "Work" {
		t.Errorf("Design entry = %+v", e)
	}
	loc, _ := time.LoadLocation("Europe/Berlin")
	if e := byTask["Dev / API"]; *e.Duration != 45 || e.Start != time.Date(2026, 3, 3, 14, 0, 0, 0, loc).Unix() {
		t.Errorf("Dev entry = %+v", e)
	}

	var out string
	call(t, srv, "GET", "/api/export", nil, &out)
	lines := strings.Split(strings.TrimSpace(out), "\n")
	if len(lines) != 4 || lines[0] != strings.Join(csvColumns, ";") {
		t.Fatalf("export = %q", out)
	}
	if !strings.Contains(lines[1], ";Work;Website;Design;;1:30;1.50;80.00;120.00;15;up;\"first; with semicolon\"") {
		t.Errorf("export line = %q", lines[1])
	}
}

// legacySchema is the schema shipped before migrations existed (the first release).
const legacySchema = `
CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE projects (
	id INTEGER PRIMARY KEY, name TEXT NOT NULL,
	category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
	color TEXT NOT NULL, due_date TEXT, hourly_rate REAL, planned_budget REAL, planned_minutes INTEGER,
	tracking_mode TEXT CHECK (tracking_mode IN ('slot', 'cluster')),
	copy_tasks_from INTEGER REFERENCES projects(id) ON DELETE SET NULL);
CREATE TABLE tasks (
	id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
	name TEXT NOT NULL, due_date TEXT, hourly_rate REAL, planned_minutes INTEGER, rounding_minutes INTEGER,
	rounding_method TEXT CHECK (rounding_method IN ('down', 'nearest', 'up')), billable INTEGER NOT NULL DEFAULT 0);
CREATE TABLE time_entries (
	id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
	start_at INTEGER NOT NULL, end_at INTEGER NOT NULL,
	duration INTEGER NOT NULL DEFAULT 0 CHECK (duration >= 0), note TEXT NOT NULL DEFAULT '');
CREATE TABLE timer (
	id INTEGER PRIMARY KEY CHECK (id = 1),
	task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, started_at INTEGER NOT NULL);
INSERT INTO categories (id, name) VALUES (1, 'Clients');
INSERT INTO projects (id, name, category_id, color) VALUES (1, 'Web', 1, '#123456');
INSERT INTO tasks (id, project_id, name) VALUES (1, 1, 'Design');
INSERT INTO time_entries (task_id, start_at, end_at, duration) VALUES (1, 1000, 4600, 60);
`

// latestMigration is the highest version among the embedded migration files.
func latestMigration(t *testing.T) int {
	t.Helper()
	entries, err := migrationFiles.ReadDir("migrations")
	if err != nil {
		t.Fatal(err)
	}
	latest := 0
	for _, e := range entries {
		if v, err := strconv.Atoi(strings.SplitN(e.Name(), "_", 2)[0]); err == nil && v > latest {
			latest = v
		}
	}
	return latest
}

func migrationVersion(t *testing.T, db *sql.DB) int {
	t.Helper()
	var v int
	var dirty bool
	if err := db.QueryRow(`SELECT version, dirty FROM schema_migrations`).Scan(&v, &dirty); err != nil {
		t.Fatal(err)
	}
	if dirty {
		t.Fatal("schema_migrations is dirty")
	}
	return v
}

func TestMigrations(t *testing.T) {
	cases := []struct {
		name  string
		setup string // SQL run on an empty database before openDB
	}{
		{"fresh", ""},
		{"first release", legacySchema},
		{"user_version build", legacySchema + `
			ALTER TABLE categories ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
			ALTER TABLE projects ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
			ALTER TABLE tasks ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
			PRAGMA user_version = 1;`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "z.db")
			if c.setup != "" {
				old, err := sql.Open("sqlite", "file:"+path)
				if err != nil {
					t.Fatal(err)
				}
				if _, err := old.Exec(c.setup); err != nil {
					t.Fatal(err)
				}
				old.Close()
			}
			for i := 0; i < 2; i++ { // the second open must be a no-op
				db, err := openDB(path)
				if err != nil {
					t.Fatalf("open %d: %v", i, err)
				}
				if v, want := migrationVersion(t, db), latestMigration(t); v != want {
					t.Fatalf("version = %d, want %d", v, want)
				}
				var archived, entries int
				if err := db.QueryRow(`SELECT COUNT(*) FROM categories WHERE archived = 0`).Scan(&archived); err != nil {
					t.Fatal(err)
				}
				db.QueryRow(`SELECT COUNT(*) FROM time_entries`).Scan(&entries)
				if c.setup != "" && (archived != 1 || entries != 1) {
					t.Fatalf("data lost: categories=%d entries=%d", archived, entries)
				}
				db.Close()
			}
		})
	}
}

func TestMigrationsDown(t *testing.T) {
	// Every down migration must cleanly undo its up migration.
	path := filepath.Join(t.TempDir(), "z.db")
	db, err := openDB(path)
	if err != nil {
		t.Fatal(err)
	}
	db.Close()
	raw, _ := sql.Open("sqlite", dsn(path))
	driver, err := migratesqlite.WithInstance(raw, &migratesqlite.Config{})
	if err != nil {
		t.Fatal(err)
	}
	src, _ := iofs.New(migrationFiles, "migrations")
	m, err := migrate.NewWithInstance("iofs", src, "sqlite", driver)
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	if err := m.Down(); err != nil {
		t.Fatalf("down: %v", err)
	}
	if err := m.Up(); err != nil {
		t.Fatalf("up again: %v", err)
	}
}

func TestArchiving(t *testing.T) {
	_, srv := newTestServer(t)
	var cat Category
	call(t, srv, "POST", "/api/categories", map[string]any{"name": "C"}, &cat)
	var p Project
	call(t, srv, "POST", "/api/projects", map[string]any{"name": "P", "color": "#123456", "category_id": cat.ID}, &p)
	var t1, t2 Task
	call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": p.ID, "name": "Active"}, &t1)
	call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": p.ID, "name": "Old", "archived": true}, &t2)
	if t1.EffectivelyArchived || !t2.Archived || !t2.EffectivelyArchived {
		t.Fatalf("tasks = %+v %+v", t1, t2)
	}

	// Copy tasks skips archived ones.
	var cp Project
	call(t, srv, "POST", "/api/projects", map[string]any{"name": "Copy", "color": "#123456", "copy_tasks_from": p.ID}, &cp)
	var copied []Task
	call(t, srv, "GET", "/api/tasks?project_id="+strconv.FormatInt(cp.ID, 10), nil, &copied)
	if len(copied) != 1 || copied[0].Name != "Active" {
		t.Fatalf("copied = %+v", copied)
	}

	// Archiving the category archives its projects and tasks effectively, not their own flag.
	cat.Archived = true
	call(t, srv, "PUT", "/api/categories/"+strconv.FormatInt(cat.ID, 10), cat, &cat) // &cat: the new version
	var projects []Project
	call(t, srv, "GET", "/api/projects", nil, &projects)
	for _, pr := range projects {
		if pr.ID == p.ID && (pr.Archived || !pr.EffectivelyArchived) {
			t.Fatalf("project = %+v", pr)
		}
	}
	var tasks []Task
	call(t, srv, "GET", "/api/tasks?project_id="+strconv.FormatInt(p.ID, 10), nil, &tasks)
	for _, tk := range tasks {
		if !tk.EffectivelyArchived {
			t.Fatalf("task not effectively archived: %+v", tk)
		}
	}
	if code := call(t, srv, "POST", "/api/timer/start", map[string]any{"task_id": t1.ID}, nil); code != 400 {
		t.Fatalf("timer on archived task: %d", code)
	}

	// Unarchiving the category restores the active task.
	cat.Archived = false
	call(t, srv, "PUT", "/api/categories/"+strconv.FormatInt(cat.ID, 10), cat, nil)
	call(t, srv, "GET", "/api/tasks?project_id="+strconv.FormatInt(p.ID, 10), nil, &tasks)
	if tasks[0].Name != "Active" || tasks[0].EffectivelyArchived || !tasks[1].EffectivelyArchived {
		t.Fatalf("tasks after unarchive = %+v", tasks)
	}
	if code := call(t, srv, "POST", "/api/timer/start", map[string]any{"task_id": t1.ID}, nil); code != 200 {
		t.Fatalf("timer on active task: %d", code)
	}
}

// fixture creates a category, a project and two tasks and returns their ids.
func fixture(t *testing.T, srv *httptest.Server, mode string) (cat Category, p Project, design, meetings Task) {
	t.Helper()
	call(t, srv, "POST", "/api/categories", map[string]any{"name": "Clients"}, &cat)
	call(t, srv, "POST", "/api/projects", map[string]any{"name": "Web", "color": "#123456", "category_id": cat.ID, "tracking_mode": mode}, &p)
	call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": p.ID, "name": "Design"}, &design)
	call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": p.ID, "name": "Meetings"}, &meetings)
	return
}

func TestTimerNote(t *testing.T) {
	app, srv := newTestServer(t)
	_, _, design, _ := fixture(t, srv, "slot")
	var st TimerState
	var stopped struct{ Entry *Entry }

	// Note given at start is used when stop sends none.
	call(t, srv, "POST", "/api/timer/start", map[string]any{"task_id": design.ID, "note": " Daily standup "}, &st)
	if st.Note != "Daily standup" {
		t.Fatalf("start note = %q", st.Note)
	}
	call(t, srv, "POST", "/api/timer/stop", map[string]any{}, &stopped)
	if stopped.Entry.Note != "Daily standup" {
		t.Fatalf("entry note = %q", stopped.Entry.Note)
	}

	// PATCH changes it while running; a note sent at stop replaces it.
	call(t, srv, "POST", "/api/timer/start", map[string]any{"task_id": design.ID, "note": "a"}, nil)
	call(t, srv, "PATCH", "/api/timer", map[string]any{"note": "b"}, &st)
	if st.Note != "b" {
		t.Fatalf("patched note = %q", st.Note)
	}
	call(t, srv, "POST", "/api/timer/stop", nil, &stopped)
	if stopped.Entry.Note != "b" {
		t.Fatalf("entry note after patch = %q", stopped.Entry.Note)
	}
	call(t, srv, "POST", "/api/timer/start", map[string]any{"task_id": design.ID, "note": "a"}, nil)
	call(t, srv, "POST", "/api/timer/stop", map[string]any{"note": "c"}, &stopped)
	if stopped.Entry.Note != "c" {
		t.Fatalf("stop note did not replace: %q", stopped.Entry.Note)
	}

	if code := call(t, srv, "PATCH", "/api/timer", map[string]any{"note": "x"}, nil); code != 409 {
		t.Fatalf("PATCH without timer = %d, want 409", code)
	}
	if code := call(t, srv, "PATCH", "/api/timer", map[string]any{}, nil); code != 400 {
		t.Fatalf("PATCH without note = %d, want 400", code)
	}

	// Switching tasks records the running timer with its note.
	call(t, srv, "POST", "/api/timer/start", map[string]any{"task_id": design.ID, "note": "first"}, nil)
	call(t, srv, "POST", "/api/timer/start", map[string]any{"task_id": design.ID, "note": "second"}, nil)
	var n int
	app.db.QueryRow(`SELECT COUNT(*) FROM time_entries WHERE note = 'first'`).Scan(&n)
	if n != 1 {
		t.Fatalf("switching lost the running note: %d", n)
	}
}

func TestTimerNoteClusterMerge(t *testing.T) {
	_, srv := newTestServer(t)
	_, _, design, _ := fixture(t, srv, "cluster")
	var stopped struct{ Entry *Entry }
	call(t, srv, "POST", "/api/timer/start", map[string]any{"task_id": design.ID, "note": "x"}, nil)
	call(t, srv, "POST", "/api/timer/stop", nil, nil)
	call(t, srv, "POST", "/api/timer/start", map[string]any{"task_id": design.ID, "note": "y"}, nil)
	call(t, srv, "POST", "/api/timer/stop", nil, &stopped)
	if stopped.Entry.Note != "x\ny" {
		t.Fatalf("merged note = %q", stopped.Entry.Note)
	}
}

func TestSearch(t *testing.T) {
	_, srv := newTestServer(t)
	_, p, design, meetings := fixture(t, srv, "slot")
	entry := func(task Task, start int64, note string) Entry {
		var e Entry
		call(t, srv, "POST", "/api/entries", map[string]any{"task_id": task.ID, "start": start, "end": start + 3600, "note": note}, &e)
		return e
	}
	old := entry(design, 1000000, "Größenänderung der Übersicht")
	newer := entry(design, 2000000, "Größenänderung der Übersicht")
	entry(design, 3000000, "")
	entry(meetings, 4000000, "Daily standup")
	review := entry(meetings, 5000000, "Design review 50% done")

	search := func(q string) []NoteMatch {
		t.Helper()
		var out []NoteMatch
		if code := call(t, srv, "GET", "/api/search?q="+url.QueryEscape(q), nil, &out); code != 200 {
			t.Fatalf("search %q: %d", q, code)
		}
		return out
	}
	notes := func(ms []NoteMatch) []string {
		var out []string
		for _, m := range ms {
			out = append(out, m.Note)
		}
		return out
	}

	// Substring inside a compound word, ignoring case and diacritics; identical notes grouped.
	got := search("ANDERUNG ubersicht")
	if len(got) != 1 || got[0].Count != 2 || got[0].TotalMinutes != 120 || got[0].TaskName != "Design" ||
		len(got[0].EntryIDs) != 2 || got[0].EntryIDs[0] != newer.ID || got[0].EntryIDs[1] != old.ID {
		t.Fatalf("compound search = %+v", got)
	}
	// Matching a task name does not return that task's entries: only notes are searched.
	if got := notes(search("design")); len(got) != 1 || got[0] != "Design review 50% done" {
		t.Fatalf("task-name query = %v", got)
	}
	if got := search("Meetings"); len(got) != 0 {
		t.Fatalf("task-name-only query returned entries: %+v", got)
	}
	// Short words use LIKE; LIKE wildcards and FTS operators in the query are literal.
	if got := notes(search("da")); len(got) != 1 || got[0] != "Daily standup" {
		t.Fatalf("short word = %v", got)
	}
	if got := notes(search("50%")); len(got) != 1 {
		t.Fatalf("percent = %v", got)
	}
	for _, q := range []string{`"`, `stand*`, `NOT OR AND`, `(`, `%_\`} {
		search(q) // must not error
	}
	// Results are newest first.
	if got := notes(search("e")); len(got) < 2 || got[0] != "Design review 50% done" {
		t.Fatalf("order = %v", got)
	}

	// The index follows edits and deletes.
	call(t, srv, "PUT", "/api/entries/"+strconv.FormatInt(review.ID, 10),
		map[string]any{"task_id": meetings.ID, "start": review.Start, "end": review.End, "note": "Kickoff"}, nil)
	if len(search("review")) != 0 || len(search("kickoff")) != 1 {
		t.Fatal("index not updated after edit")
	}

	// Archived items are hidden unless include_archived=1.
	p.Archived = true
	call(t, srv, "PUT", "/api/projects/"+strconv.FormatInt(p.ID, 10), p, nil)
	if len(search("standup")) != 0 {
		t.Fatal("archived project still found")
	}
	var archived []NoteMatch
	call(t, srv, "GET", "/api/search?include_archived=1&q=standup", nil, &archived)
	if len(archived) != 1 || !archived[0].EffectivelyArchived {
		t.Fatalf("include_archived = %+v", archived)
	}

	// Deleting a task cascades to its entries and their index rows.
	call(t, srv, "DELETE", "/api/tasks/"+strconv.FormatInt(design.ID, 10), nil, nil)
	call(t, srv, "GET", "/api/search?include_archived=1&q=anderung", nil, &archived)
	if len(archived) != 0 {
		t.Fatalf("cascade-deleted entries still found: %+v", archived)
	}

	if got := search("   "); len(got) != 0 {
		t.Fatal("empty query returned results")
	}
	if code := call(t, srv, "GET", "/api/search?q=x&limit=0", nil, nil); code != 400 {
		t.Fatalf("limit=0: %d", code)
	}
}

func TestGetEntry(t *testing.T) {
	_, srv := newTestServer(t)
	_, _, design, _ := fixture(t, srv, "slot")
	var e, got Entry
	call(t, srv, "POST", "/api/entries", map[string]any{"task_id": design.ID, "start": 1000, "end": 4600, "note": "n"}, &e)
	if code := call(t, srv, "GET", "/api/entries/"+strconv.FormatInt(e.ID, 10), nil, &got); code != 200 || got.Note != "n" || got.ProjectName != "Web" {
		t.Fatalf("get entry: %d %+v", code, got)
	}
	if code := call(t, srv, "GET", "/api/entries/999", nil, nil); code != 404 {
		t.Fatalf("missing entry: %d", code)
	}
}

func TestEntriesMultiProjectFilter(t *testing.T) {
	_, srv := newTestServer(t)
	ids := make([]int64, 3)
	for i, name := range []string{"A", "B", "C"} {
		var p Project
		var task Task
		call(t, srv, "POST", "/api/projects", map[string]any{"name": name, "color": "#123456"}, &p)
		call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": p.ID, "name": "T"}, &task)
		call(t, srv, "POST", "/api/entries", map[string]any{"task_id": task.ID, "start": 1000 + i, "end": 4600, "note": name}, nil)
		ids[i] = p.ID
	}
	notes := func(query string) string {
		t.Helper()
		var list []Entry
		if code := call(t, srv, "GET", "/api/entries"+query, nil, &list); code != 200 {
			t.Fatalf("%s: %d", query, code)
		}
		var out []string
		for _, e := range list {
			out = append(out, e.Note)
		}
		sort.Strings(out)
		return strings.Join(out, ",")
	}
	a, b, c := strconv.FormatInt(ids[0], 10), strconv.FormatInt(ids[1], 10), strconv.FormatInt(ids[2], 10)
	for query, want := range map[string]string{
		"":                                      "A,B,C",
		"?project_id=" + a:                      "A",
		"?project_id=" + a + "," + c:            "A,C",
		"?project_id=" + a + "&project_id=" + b: "A,B",
		"?project_id=" + b + ",&project_id=":    "B",
	} {
		if got := notes(query); got != want {
			t.Errorf("entries%s = %s, want %s", query, got, want)
		}
	}
	if code := call(t, srv, "GET", "/api/entries?project_id=1,x", nil, nil); code != 400 {
		t.Errorf("invalid project_id: %d", code)
	}
	var csv string
	call(t, srv, "GET", "/api/export?project_id="+a+","+c, nil, &csv)
	if lines := strings.Split(strings.TrimSpace(csv), "\n"); len(lines) != 3 {
		t.Errorf("export with two projects: %d lines", len(lines))
	}
}

func TestCustomers(t *testing.T) {
	_, srv := newTestServer(t)
	var acme Customer
	if code := call(t, srv, "POST", "/api/customers", map[string]any{"name": " ACME "}, &acme); code != 201 || acme.Name != "ACME" {
		t.Fatalf("create: %d %+v", code, acme)
	}
	if code := call(t, srv, "POST", "/api/customers", map[string]any{"name": ""}, nil); code != 400 {
		t.Errorf("empty name: %d", code)
	}
	var bad map[string]string
	if code := call(t, srv, "POST", "/api/customers", map[string]any{"name": "X", "invoice_template": "{{#lines}}unclosed"}, &bad); code != 400 || !strings.Contains(bad["error"], "invoice template") {
		t.Errorf("invalid template: %d %v", code, bad)
	}
	var defaults map[string]string
	call(t, srv, "GET", "/api/customers/default-templates", nil, &defaults)
	if !strings.Contains(defaults["invoice_template"], "{{invoice.number}}") || !strings.Contains(defaults["timesheet_template"], "{{#days}}") {
		t.Errorf("defaults = %v", defaults)
	}

	// Projects reference customers; unknown ids are rejected, deleting a customer unassigns.
	var p Project
	call(t, srv, "POST", "/api/projects", map[string]any{"name": "Web", "color": "#123456", "customer_id": acme.ID}, &p)
	if p.CustomerID == nil || *p.CustomerID != acme.ID {
		t.Fatalf("project customer = %v", p.CustomerID)
	}
	if code := call(t, srv, "POST", "/api/projects", map[string]any{"name": "X", "color": "#123456", "customer_id": 999}, nil); code != 400 {
		t.Errorf("unknown customer on create: %d", code)
	}
	p.CustomerID = ptr(int64(999))
	if code := call(t, srv, "PUT", "/api/projects/"+strconv.FormatInt(p.ID, 10), p, nil); code != 400 {
		t.Errorf("unknown customer on update: %d", code)
	}
	var list []Customer
	call(t, srv, "GET", "/api/customers", nil, &list)
	if len(list) != 1 || list[0].ProjectCount != 1 {
		t.Fatalf("list = %+v", list)
	}
	call(t, srv, "DELETE", "/api/customers/"+strconv.FormatInt(acme.ID, 10), nil, nil)
	var projects []Project
	call(t, srv, "GET", "/api/projects", nil, &projects)
	if projects[0].CustomerID != nil {
		t.Fatalf("customer not cleared: %v", projects[0].CustomerID)
	}
}

func ptr[T any](v T) *T { return &v }

func TestDocuments(t *testing.T) {
	_, srv := newTestServer(t)
	var acme, other Customer
	call(t, srv, "POST", "/api/customers", map[string]any{"name": "ACME <GmbH>"}, &acme)
	call(t, srv, "POST", "/api/customers", map[string]any{"name": "Other",
		"invoice_template": "{{customer.name}}|{{#billable_lines}}{{task}}={{hours}}h*{{rate}}={{amount}};{{/billable_lines}}|{{totals.net}}+{{totals.tax}}={{totals.gross}}|{{invoice.number}} {{invoice.date}} {{invoice.due_date}}"}, &other)
	project := func(name string, customer *int64, mode string) Project {
		var p Project
		call(t, srv, "POST", "/api/projects", map[string]any{"name": name, "color": "#123456", "customer_id": customer, "hourly_rate": 80, "tracking_mode": mode}, &p)
		return p
	}
	task := func(p Project, name string, billable bool, rate *float64) Task {
		var tk Task
		call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": p.ID, "name": name, "billable": billable, "hourly_rate": rate}, &tk)
		return tk
	}
	entry := func(tk Task, start, minutes int64, note string) int64 {
		var e Entry
		call(t, srv, "POST", "/api/entries", map[string]any{"task_id": tk.ID, "start": start, "end": start + minutes*60, "duration": minutes, "note": note}, &e)
		return e.ID
	}
	web := project("Web", &acme.ID, "slot")
	retainer := project("Retainer", &acme.ID, "cluster")
	design := task(web, "Design", true, nil)        // project rate 80
	dev := task(web, "Dev", true, ptr(100.0))       // own rate: ignored, the project rate (80) is billed
	meetings := task(web, "Meetings", false, nil)   // not billable
	support := task(retainer, "Support", true, nil) // cluster mode
	day := int64(1790838000)                        // 2026-10-01 09:00 Europe/Berlin
	ids := []int64{
		entry(design, day, 90, "<script>alert(1)</script>"),
		entry(design, day+86400, 30, ""),
		entry(dev, day+3600*2, 45, "API"),
		entry(meetings, day+3600*4, 60, "Weekly"),
		entry(support, day+86400, 120, "Tickets"),
	}

	render := func(kind string, body map[string]any) (int, string) {
		t.Helper()
		var out string
		return call(t, srv, "POST", "/api/documents/"+kind, body, &out), out
	}

	// Default timesheet: escaped values, days, cluster entries without clock times.
	code, html := render("timesheet", map[string]any{"entry_ids": ids})
	if code != 200 {
		t.Fatalf("timesheet: %d %s", code, html)
	}
	for _, want := range []string{"ACME &lt;GmbH&gt;", "&lt;script&gt;alert(1)&lt;/script&gt;", "Thursday, 01.10.2026", "09:00–10:30", "Total · 5 entries · 5.75 hours", "5:45"} {
		if !strings.Contains(html, want) {
			t.Errorf("timesheet lacks %q", want)
		}
	}
	if strings.Contains(html, "<script>alert") {
		t.Error("note was not escaped")
	}

	// Default invoice: billable lines grouped by task, VAT, invoice fields.
	code, html = render("invoice", map[string]any{"entry_ids": ids, "invoice": map[string]any{"number": "2026-007", "date": "2026-10-04", "tax_rate": 19}})
	if code != 200 {
		t.Fatalf("invoice: %d %s", code, html)
	}
	// Every selected entry with a rate is charged (the billable flag doesn't filter), at the
	// project's rate: Design 2h×80=160, Dev 0.75h×80=60, Meetings 1h×80=80, Support 2h×80=160
	// → net 460, VAT 87.40, gross 547.40.
	for _, want := range []string{"Invoice 2026-007", "04.10.2026", "18.10.2026", "Web – Design", "Web – Meetings", "160.00 EUR", "60.00 EUR", "80.00 EUR", "460.00 EUR", "VAT 19 %", "87.40 EUR", "547.40 EUR"} {
		if !strings.Contains(html, want) {
			t.Errorf("invoice lacks %q", want)
		}
	}

	// A custom template sees the same data.
	var o Project
	call(t, srv, "POST", "/api/projects", map[string]any{"name": "O", "color": "#123456", "customer_id": other.ID}, &o)
	ot := task(o, "Work", true, ptr(50.0))
	oid := entry(ot, day, 90, "")
	code, html = render("invoice", map[string]any{"entry_ids": []int64{oid}, "invoice": map[string]any{"date": "2026-10-04", "due_date": "2026-10-31"}})
	if code != 200 || html != "Other|Work=1.50h*50.00=75.00;|75.00+0.00=75.00|2026-10-04 04.10.2026 31.10.2026" {
		t.Fatalf("custom invoice: %d %q", code, html)
	}

	// Errors.
	var none Project
	call(t, srv, "POST", "/api/projects", map[string]any{"name": "Internal", "color": "#123456"}, &none)
	nid := entry(task(none, "Admin", false, nil), day, 10, "")
	for name, tc := range map[string]struct {
		kind string
		body map[string]any
		want string
	}{
		"several customers": {"timesheet", map[string]any{"entry_ids": []int64{ids[0], oid}}, "several customers (ACME <GmbH>, Other)"},
		"no customer":       {"timesheet", map[string]any{"entry_ids": []int64{ids[0], nid}}, "projects have no customer: Internal"},
		"missing entry":     {"timesheet", map[string]any{"entry_ids": []int64{ids[0], 99999}}, "no longer exist"},
		"nothing selected":  {"invoice", map[string]any{"entry_ids": []int64{}}, "at least one"},
		"bad kind":          {"receipt", map[string]any{"entry_ids": ids}, "timesheet or invoice"},
		"bad date":          {"invoice", map[string]any{"entry_ids": ids, "invoice": map[string]any{"date": "4.10.2026"}}, "YYYY-MM-DD"},
		"bad tax":           {"invoice", map[string]any{"entry_ids": ids, "invoice": map[string]any{"tax_rate": 150}}, "tax_rate"},
	} {
		var resp map[string]string
		code := call(t, srv, "POST", "/api/documents/"+tc.kind, tc.body, &resp)
		if code != 400 || !strings.Contains(resp["error"], tc.want) {
			t.Errorf("%s: %d %v", name, code, resp)
		}
	}
}

func TestTimesheetAccounts(t *testing.T) {
	_, srv := newTestServer(t)
	var c Customer
	call(t, srv, "POST", "/api/customers", map[string]any{"name": "ACME"}, &c)
	var p Project
	call(t, srv, "POST", "/api/projects", map[string]any{"name": "Web", "color": "#123456", "customer_id": c.ID, "hourly_rate": 80}, &p)
	entry := func(name, account string, minutes int64) (Task, int64) {
		var tk Task
		call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": p.ID, "name": name, "customer_account": account}, &tk)
		var e Entry
		call(t, srv, "POST", "/api/entries", map[string]any{"task_id": tk.ID, "start": 1790838000, "end": 1790838000 + minutes*60, "duration": minutes}, &e)
		return tk, e.ID
	}
	admin, noAccount := entry("Admin", "", 30)
	_, b := entry("Ops", "KST-2 <x>", 45)
	_, a1 := entry("Design", "KST-1", 60)
	_, a2 := entry("Dev", "KST-1", 90)
	render := func(ids ...int64) string {
		t.Helper()
		var out string
		if code := call(t, srv, "POST", "/api/documents/timesheet", map[string]any{"entry_ids": ids}, &out); code != 200 {
			t.Fatalf("timesheet: %d %s", code, out)
		}
		return out
	}

	// Default template: no section without accounts, otherwise all accounts and the rest.
	if html := render(noAccount); strings.Contains(html, "per account") {
		t.Error("account section shown although no task has an account")
	}
	html := render(noAccount, b, a1, a2)
	for _, want := range []string{"Time per account", "KST-1", "2:30", "KST-2 &lt;x&gt;", "No account"} {
		if !strings.Contains(html, want) {
			t.Errorf("timesheet lacks %q", want)
		}
	}

	// Sums, sorted by account with "" last.
	c.TimesheetTemplate = "{{has_accounts}}|{{#accounts}}{{account}}={{duration}},{{de.hours}},{{amount}};{{/accounts}}|{{#entries}}{{customer_account}},{{/entries}}"
	if code := call(t, srv, "PUT", "/api/customers/"+strconv.FormatInt(c.ID, 10), c, nil); code != 200 {
		t.Fatalf("update customer: %d", code)
	}
	if got, want := render(noAccount, a1, a2), "true|KST-1=2:30,2,50,200.00;=0:30,0,50,40.00;|,KST-1,KST-1,"; got != want {
		t.Errorf("accounts = %q, want %q", got, want)
	}

	// An update changes the account.
	admin.CustomerAccount = "KST-9"
	call(t, srv, "PUT", "/api/tasks/"+strconv.FormatInt(admin.ID, 10), admin, &admin)
	if got := render(noAccount); admin.CustomerAccount != "KST-9" || !strings.HasPrefix(got, "true|KST-9=0:30") {
		t.Errorf("after update: %q, %q", admin.CustomerAccount, got)
	}
}

// The hours per account add up to the total shown, although each one is rounded.
func TestSplitHours(t *testing.T) {
	for _, tc := range []struct {
		minutes []int64
		want    string
	}{
		{[]int64{5218, 2841, 549, 1366}, "[86.97 47.35 9.15 22.76]"}, // 166.23; rounded alone: 166.24
		{[]int64{20, 20, 20}, "[0.34 0.33 0.33]"},                    // 1.00; rounded alone: 0.99
		{[]int64{150, 30}, "[2.5 0.5]"},
		{[]int64{50}, "[0.83]"},
		{nil, "[]"},
	} {
		got := splitHours(tc.minutes)
		if s := fmt.Sprint(got); s != tc.want {
			t.Errorf("splitHours(%v) = %s, want %s", tc.minutes, s, tc.want)
		}
		var total int64
		sum := 0.0
		for i, m := range tc.minutes {
			total += m
			sum += got[i]
		}
		if round2(sum) != hours(total) {
			t.Errorf("splitHours(%v) adds up to %v, want %v", tc.minutes, round2(sum), hours(total))
		}
	}
}

func TestStorageHint(t *testing.T) {
	err := withStorageHint(errors.New("migrate: disk I/O error (4874)"), "/data/zeitify.db")
	if !strings.Contains(err.Error(), "free space") || !strings.Contains(err.Error(), "/data/zeitify.db") {
		t.Fatalf("no hint: %v", err)
	}
	if plain := withStorageHint(errors.New("no such table"), "x"); plain.Error() != "no such table" {
		t.Fatalf("unrelated error changed: %v", plain)
	}

	// A fresh install whose data directory is missing or not writable (bind mount owned by root).
	missing := filepath.Join(t.TempDir(), "nope", "zeitify.db")
	if _, err := openDB(missing); err == nil || !strings.Contains(err.Error(), "does not exist") || !strings.Contains(err.Error(), "chown") {
		t.Fatalf("missing directory: %v", err)
	}
	if os.Getuid() != 0 { // root can write anywhere
		dir := t.TempDir()
		os.Chmod(dir, 0o555)
		defer os.Chmod(dir, 0o755)
		if _, err := openDB(filepath.Join(dir, "zeitify.db")); err == nil || !strings.Contains(err.Error(), "not writable") {
			t.Fatalf("read-only directory: %v", err)
		}
	}
}

func TestDocumentHelpers(t *testing.T) {
	for in, want := range map[string]string{"11601.70": "11.601,70", "105.47": "105,47", "0.42": "0,42", "1234567.00": "1.234.567,00", "-1500.50": "-1.500,50", "19": "19", "7.5": "7,5", "": ""} {
		if got := deNumber(in); got != want {
			t.Errorf("deNumber(%q) = %q, want %q", in, got, want)
		}
	}
	for _, c := range []struct{ note, task, key, summary string }{
		{"BWEBMK-6775: WSDL für Änderung Leitweg ID anpassen", "Ad-Hoc", "BWEBMK-6775", "WSDL für Änderung Leitweg ID anpassen"},
		{"QS", "BWEBMK-6721: Anlage neuer KK-Client", "BWEBMK-6721", "Anlage neuer KK-Client"},
		{"Daily", "INT-6", "INT-6", "Daily"},
		{"WEB-ISO Änderungsformular", "Ad-Hoc", "", "WEB-ISO Änderungsformular"}, // no digits: not a key
		{"", "Design", "", "Design"},
	} {
		if k, s := issue(c.note, c.task); k != c.key || s != c.summary {
			t.Errorf("issue(%q, %q) = %q, %q; want %q, %q", c.note, c.task, k, s, c.key, c.summary)
		}
	}
}

func TestDocumentRatesAndGerman(t *testing.T) {
	_, srv := newTestServer(t)
	var cu Customer
	call(t, srv, "POST", "/api/customers", map[string]any{"name": "BayWa AG",
		"invoice_template":   "{{period.from}}-{{period.to}}|{{period.month_start}}-{{period.month_end}}|{{#rates}}{{pos}}|{{de.hours}}|{{de.rate}}|{{de.amount}};{{/rates}}{{rate_totals.de.net}}+{{rate_totals.de.tax}}={{rate_totals.de.gross}}",
		"timesheet_template": "{{period.month_de}}|{{#entries}}{{weekday_de_short}} {{date_short}} {{de.hours}} {{issue_key}} {{issue_summary}};{{/entries}}{{#days}}{{weekday_de}};{{/days}}{{totals.de.hours}}"}, &cu)
	var p Project
	call(t, srv, "POST", "/api/projects", map[string]any{"name": "Freelance", "color": "#123456", "customer_id": cu.ID, "hourly_rate": 110}, &p)
	var adhoc, daily Task
	call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": p.ID, "name": "Ad-Hoc", "billable": true}, &adhoc)
	call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": p.ID, "name": "INT-6", "billable": true}, &daily)
	start := int64(1775026800) // 2026-04-01 09:00 Europe/Berlin
	var ids []int64
	// 6328 minutes in total = 105.4667 h, shown as 105.47 h; 105.47 × 110 = 11,601.70.
	for i, e := range []struct {
		task    Task
		minutes int64
		note    string
	}{{adhoc, 6000, "BWEBMK-6775: WSDL anpassen"}, {daily, 328, "Daily"}} {
		var out Entry
		call(t, srv, "POST", "/api/entries", map[string]any{"task_id": e.task.ID, "start": start + int64(i)*86400, "end": start + int64(i)*86400 + e.minutes*60, "duration": e.minutes, "note": e.note}, &out)
		ids = append(ids, out.ID)
	}
	var html string
	call(t, srv, "POST", "/api/documents/invoice", map[string]any{"entry_ids": ids, "invoice": map[string]any{"tax_rate": 19}}, &html)
	// period.from/to are the entries' days; month_start/month_end round out to whole months.
	if html != "01.04.2026-02.04.2026|01.04.2026-30.04.2026|1|105,47|110,00|11.601,70;11.601,70+2.204,32=13.806,02" {
		t.Errorf("rates invoice = %q", html)
	}
	call(t, srv, "POST", "/api/documents/timesheet", map[string]any{"entry_ids": ids}, &html)
	if html != "April 2026|Mi 01.04.26 100,00 BWEBMK-6775 WSDL anpassen;Do 02.04.26 5,47 INT-6 Daily;Mittwoch;Donnerstag;105,47" {
		t.Errorf("german timesheet = %q", html)
	}
}

// Regression: a project with a default hourly rate and tasks left at billable=false (the default)
// produced invoices without hours and with amount 0, while the timesheet was fine.
func TestInvoiceUsesProjectRateWithoutBillableFlag(t *testing.T) {
	_, srv := newTestServer(t)
	var cu Customer
	call(t, srv, "POST", "/api/customers", map[string]any{"name": "BayWa AG",
		"invoice_template": "{{#rates}}{{de.hours}}x{{de.rate}}={{de.amount}};{{/rates}}{{rate_totals.de.gross}}"}, &cu)
	var p Project
	call(t, srv, "POST", "/api/projects", map[string]any{"name": "Freelance", "color": "#123456", "customer_id": cu.ID, "hourly_rate": 110}, &p)
	var task Task
	call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": p.ID, "name": "Ad-Hoc"}, &task) // billable not set
	var e Entry
	call(t, srv, "POST", "/api/entries", map[string]any{"task_id": task.ID, "start": 1775026800, "end": 1775026800 + 5400, "duration": 90}, &e)
	var html string
	call(t, srv, "POST", "/api/documents/invoice", map[string]any{"entry_ids": []int64{e.ID}, "invoice": map[string]any{"tax_rate": 19}}, &html)
	if html != "1,50x110,00=165,00;196,35" {
		t.Errorf("invoice = %q", html)
	}
}

func TestCustomerRateFallback(t *testing.T) {
	_, srv := newTestServer(t)
	if code := call(t, srv, "POST", "/api/customers", map[string]any{"name": "X", "hourly_rate": -1}, nil); code != 400 {
		t.Errorf("negative rate: %d", code)
	}
	var cu Customer
	call(t, srv, "POST", "/api/customers", map[string]any{"name": "ACME", "hourly_rate": 90,
		"invoice_template": "{{#billable_lines}}{{task}}={{de.rate}};{{/billable_lines}}"}, &cu)
	if cu.HourlyRate == nil || *cu.HourlyRate != 90 {
		t.Fatalf("created rate = %v", cu.HourlyRate)
	}
	project := func(rate any) int64 {
		var p Project
		call(t, srv, "POST", "/api/projects", map[string]any{"name": fmt.Sprint("P", rate), "color": "#123456", "customer_id": cu.ID, "hourly_rate": rate}, &p)
		return p.ID
	}
	var ids []int64
	start := int64(1775026800)
	entry := func(projectID int64, name string, rate any) {
		var task Task
		call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": projectID, "name": name, "billable": true, "hourly_rate": rate}, &task)
		var e Entry
		call(t, srv, "POST", "/api/entries", map[string]any{"task_id": task.ID, "start": start, "end": start + 3600, "duration": 60}, &e)
		ids = append(ids, e.ID)
		start += 3600
	}
	bare, rated := project(nil), project(110)
	entry(bare, "customer", nil) // neither project nor task: the customer's rate
	entry(bare, "task", 70)      // the task's rate wins over the customer's
	entry(rated, "project", nil) // the project's rate wins over both

	var html string
	call(t, srv, "POST", "/api/documents/invoice", map[string]any{"entry_ids": ids, "invoice": map[string]any{"tax_rate": 19}}, &html)
	for _, want := range []string{"customer=90,00;", "task=70,00;", "project=110,00;"} {
		if !strings.Contains(html, want) {
			t.Errorf("invoice %q lacks %q", html, want)
		}
	}
	res, err := http.Get(srv.URL + "/api/export")
	if err != nil {
		t.Fatal(err)
	}
	csvBody, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if !strings.Contains(string(csvBody), ";customer;;1:00;1.00;90.00;90.00;") {
		t.Errorf("export lacks the customer rate:\n%s", csvBody)
	}

	// Clearing the customer's rate leaves the entry without one.
	cu.HourlyRate = nil
	var updated Customer
	call(t, srv, "PUT", "/api/customers/"+strconv.FormatInt(cu.ID, 10), cu, &updated)
	if updated.HourlyRate != nil {
		t.Fatalf("rate not cleared: %v", *updated.HourlyRate)
	}
	call(t, srv, "POST", "/api/documents/invoice", map[string]any{"entry_ids": ids, "invoice": map[string]any{"tax_rate": 19}}, &html)
	if strings.Contains(html, "customer=") {
		t.Errorf("entry without any rate is still billed: %q", html)
	}
}

func TestInvoiceNumbers(t *testing.T) {
	date := time.Date(2026, 8, 17, 0, 0, 0, 0, time.UTC)
	for format, want := range map[string]string{
		"{n}/{yyyy}":       "17/2026",
		"{yyyy}-{nnn}":     "2026-017",
		"RE-{yy}{mm}-{nn}": "RE-2608-17",
		"{nnnn}":           "0017",
	} {
		if got := formatInvoiceNumber(format, 17, date); got != want {
			t.Errorf("formatInvoiceNumber(%q) = %q, want %q", format, got, want)
		}
	}

	_, srv := newTestServer(t)
	var cu Customer
	call(t, srv, "POST", "/api/customers", map[string]any{"name": "BayWa AG", "invoice_number_format": "{n}/{yyyy}", "next_invoice_number": 17}, &cu)
	if code := call(t, srv, "POST", "/api/customers", map[string]any{"name": "X", "invoice_number_format": "INV-{yyyy}"}, nil); code != 400 {
		t.Errorf("format without counter: %d", code)
	}
	var defaults Customer
	call(t, srv, "POST", "/api/customers", map[string]any{"name": "Defaults"}, &defaults)
	if defaults.InvoiceNumberFormat != "{yyyy}-{nnn}" || defaults.NextInvoiceNumber != 1 {
		t.Errorf("defaults = %+v", defaults)
	}
	idPath := "/api/customers/" + strconv.FormatInt(cu.ID, 10)
	var next struct {
		Number  string
		Counter int64
	}
	call(t, srv, "GET", idPath+"/next-invoice-number?date=2026-08-17", nil, &next)
	if next.Number != "17/2026" || next.Counter != 17 {
		t.Fatalf("next = %+v", next)
	}

	var p Project
	call(t, srv, "POST", "/api/projects", map[string]any{"name": "P", "color": "#123456", "customer_id": cu.ID, "hourly_rate": 100}, &p)
	var task Task
	call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": p.ID, "name": "T"}, &task)
	var e Entry
	call(t, srv, "POST", "/api/entries", map[string]any{"task_id": task.ID, "start": 1775026800, "end": 1775030400}, &e)
	invoice := func(number string, counter int64) {
		t.Helper()
		var html string
		if code := call(t, srv, "POST", "/api/documents/invoice", map[string]any{"entry_ids": []int64{e.ID},
			"invoice": map[string]any{"number": number, "counter": counter}}, &html); code != 200 {
			t.Fatalf("invoice: %d %s", code, html)
		}
	}
	// Using the suggestion advances the counter; a hand-typed number (reprint) doesn't.
	invoice("17/2026", 17)
	call(t, srv, "GET", idPath+"/next-invoice-number?date=2026-09-01", nil, &next)
	if next.Number != "18/2026" {
		t.Errorf("after invoice: %+v", next)
	}
	invoice("12/2026", 0)
	invoice("17/2026", 17) // reprinting with an old counter never moves it back
	call(t, srv, "GET", idPath+"/next-invoice-number?date=2026-09-01", nil, &next)
	if next.Number != "18/2026" {
		t.Errorf("after reprints: %+v", next)
	}
}

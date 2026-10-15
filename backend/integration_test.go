package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"

	"zeitify/integration"
	_ "zeitify/integration/jiracloud"
	_ "zeitify/integration/jiraserver"
)

// fakeJira serves GET /rest/api/2/issue/{key} for the issues in its map.
type fakeJira struct {
	mu     sync.Mutex
	issues map[string]map[string]any // key → fields
}

func (f *fakeJira) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if r.Header.Get("Authorization") != "Bearer test-token" {
		w.WriteHeader(401)
		return
	}
	key := strings.TrimPrefix(r.URL.Path, "/rest/api/2/issue/")
	fields, ok := f.issues[key]
	if !ok {
		w.WriteHeader(404)
		return
	}
	json.NewEncoder(w).Encode(map[string]any{"key": key, "fields": fields})
}

func (f *fakeJira) set(key, summary, status string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.issues[key] = map[string]any{"summary": summary, "status": map[string]any{"name": status}}
}

func TestJiraIntegration(t *testing.T) {
	jira := &fakeJira{issues: map[string]map[string]any{}}
	jira.set("BWEBMK-6775", "WSDL für Änderung Leitweg ID anpassen", "In Progress")
	jira.set("INT-6", "Daily", "Open")
	jsrv := httptest.NewServer(jira)
	defer jsrv.Close()

	manager, err := integration.Parse([]byte(`
integrations:
  jira-baywa:
    type: jira-server
    url: `+jsrv.URL+`
    auth: {type: token, token: "${TOKEN}"}
    metadata:
      summary: fields.summary
      status: fields.status.name
projects:
  - project: Freelance
    integration: jira-baywa
`), func(k string) (string, bool) { return "test-token", k == "TOKEN" })
	if err != nil {
		t.Fatal(err)
	}
	db, err := openDB(filepath.Join(t.TempDir(), "z.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	mux := http.NewServeMux()
	(&App{db: db, integrations: manager}).routes(mux)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	var cu Customer
	call(t, srv, "POST", "/api/customers", map[string]any{"name": "BayWa AG",
		"timesheet_template": "{{#entries}}{{issue_key}}|{{issue_summary}}|{{meta.status}};{{/entries}}"}, &cu)
	var bound, other Project
	call(t, srv, "POST", "/api/projects", map[string]any{"name": "Freelance", "color": "#123456", "customer_id": cu.ID, "hourly_rate": 110}, &bound)
	call(t, srv, "POST", "/api/projects", map[string]any{"name": "Internal", "color": "#123456"}, &other)
	if bound.Integration == nil || bound.Integration.Name != "jira-baywa" || bound.Integration.ReferenceLabel != "Jira issue" || other.Integration != nil {
		t.Fatalf("project integrations: %+v / %+v", bound.Integration, other.Integration)
	}

	// Creating a task with a reference normalizes it and fetches the metadata.
	var task Task
	if code := call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": bound.ID, "name": "Ad-Hoc", "billable": true, "reference": " bwebmk-6775 "}, &task); code != 201 {
		t.Fatalf("create: %d", code)
	}
	if task.Reference != "BWEBMK-6775" || task.Metadata["summary"] != "WSDL für Änderung Leitweg ID anpassen" ||
		task.Metadata["status"] != "In Progress" || task.MetadataSyncedAt == nil || task.SyncError != "" ||
		task.ReferenceURL != jsrv.URL+"/browse/BWEBMK-6775" {
		t.Fatalf("created task = %+v", task)
	}
	if code := call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": bound.ID, "name": "Bad", "reference": "not a key"}, nil); code != 400 {
		t.Errorf("invalid key: %d", code)
	}
	// Unbound projects keep references as typed, without fetching.
	var plain Task
	call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": other.ID, "name": "Admin", "reference": "whatever-1"}, &plain)
	if plain.Reference != "whatever-1" || plain.MetadataSyncedAt != nil || plain.SyncError != "" || plain.ReferenceURL != "" {
		t.Errorf("unbound task = %+v", plain)
	}

	taskURL := "/api/tasks/" + strconv.FormatInt(task.ID, 10)
	update := func(ref string) Task {
		t.Helper()
		var out Task
		body := map[string]any{"project_id": bound.ID, "name": "Ad-Hoc", "billable": true, "reference": ref}
		if code := call(t, srv, "PUT", taskURL, body, &out); code != 200 {
			t.Fatalf("update %q: %d", ref, code)
		}
		return out
	}
	// Changing the reference to a missing issue saves it, reports the problem, drops old metadata.
	got := update("NOPE-1")
	if got.Reference != "NOPE-1" || !strings.Contains(got.SyncError, "NOPE-1 not found in jira-baywa") || len(got.Metadata) != 0 {
		t.Errorf("missing issue: %+v", got)
	}
	got = update("BWEBMK-6775")
	if got.Metadata["status"] != "In Progress" {
		t.Errorf("back to the real issue: %+v", got)
	}
	// Saving other fields does not refetch (the metadata is fresh).
	syncedAt := *got.MetadataSyncedAt
	jira.set("BWEBMK-6775", "WSDL für Änderung Leitweg ID anpassen", "Done")
	if got = update("BWEBMK-6775"); got.Metadata["status"] != "In Progress" || *got.MetadataSyncedAt != syncedAt {
		t.Errorf("unchanged reference refetched: %+v", got)
	}
	// An explicit sync does.
	call(t, srv, "POST", taskURL+"/sync", nil, &got)
	if got.Metadata["status"] != "Done" {
		t.Errorf("sync: %+v", got)
	}

	// Project-wide sync, with one failure.
	var daily, broken Task
	call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": bound.ID, "name": "Daily", "billable": true, "reference": "INT-6"}, &daily)
	call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": bound.ID, "name": "Gone", "reference": "OLD-9"}, &broken)
	jira.set("INT-6", "Daily standup", "Open")
	var result struct {
		Synced int
		Failed []struct {
			Task  string
			Error string
		}
	}
	call(t, srv, "POST", "/api/projects/"+strconv.FormatInt(bound.ID, 10)+"/sync", nil, &result)
	if result.Synced != 2 || len(result.Failed) != 1 || result.Failed[0].Task != "Gone" {
		t.Errorf("project sync = %+v", result)
	}
	if code := call(t, srv, "POST", "/api/projects/"+strconv.FormatInt(other.ID, 10)+"/sync", nil, nil); code != 400 {
		t.Errorf("sync of unbound project: %d", code)
	}

	// Documents use the reference and the fetched summary.
	var entries []int64
	for i, tk := range []Task{task, daily} {
		var e Entry
		start := int64(1775026800 + i*3600)
		call(t, srv, "POST", "/api/entries", map[string]any{"task_id": tk.ID, "start": start, "end": start + 1800, "note": "typed note"}, &e)
		entries = append(entries, e.ID)
	}
	var html string
	call(t, srv, "POST", "/api/documents/timesheet", map[string]any{"entry_ids": entries}, &html)
	if html != "BWEBMK-6775|WSDL für Änderung Leitweg ID anpassen|Done;INT-6|Daily standup|Open;" {
		t.Errorf("timesheet = %q", html)
	}

	// Copying tasks keeps references and metadata; removing a reference clears the metadata.
	var copied Project
	call(t, srv, "POST", "/api/projects", map[string]any{"name": "Freelance 2027", "color": "#123456", "copy_tasks_from": bound.ID}, &copied)
	var copiedTasks []Task
	call(t, srv, "GET", "/api/tasks?project_id="+strconv.FormatInt(copied.ID, 10), nil, &copiedTasks)
	if len(copiedTasks) != 3 || copiedTasks[0].Reference == "" || copiedTasks[0].Metadata["summary"] == "" {
		t.Errorf("copied tasks = %+v", copiedTasks)
	}
	if got = update(""); got.Reference != "" || len(got.Metadata) != 0 || got.MetadataSyncedAt != nil {
		t.Errorf("removed reference: %+v", got)
	}

	// Jira unreachable: the save still works and the error is reported.
	jsrv.Close()
	if got = update("INT-6"); got.Reference != "INT-6" || !strings.Contains(got.SyncError, "not reachable") {
		t.Errorf("Jira down: %+v", got)
	}
	var status map[string]any
	call(t, srv, "GET", "/api/integrations", nil, &status)
	if !strings.Contains(strings.Join(func() []string {
		var s []string
		for _, v := range status["types"].([]any) {
			s = append(s, v.(string))
		}
		return s
	}(), ","), "jira") {
		t.Errorf("integrations = %v", status)
	}
}

func TestReferenceFromTaskName(t *testing.T) {
	jira := &fakeJira{issues: map[string]map[string]any{}}
	jira.set("MYC-111", "Attachments bei Ticketsystem", "Open")
	jira.set("MYC-222", "Login", "Done")
	jira.set("BWEBMK-6775", "WSDL anpassen", "In Progress")
	jsrv := httptest.NewServer(jira)
	defer jsrv.Close()
	manager, err := integration.Parse([]byte(`
integrations:
  j: {type: jira-server, url: "`+jsrv.URL+`", auth: {type: token, token: test-token}, metadata: {summary: fields.summary}}
projects:
  - {project: myCARE, integration: j}
`), func(string) (string, bool) { return "", false })
	if err != nil {
		t.Fatal(err)
	}
	db, err := openDB(filepath.Join(t.TempDir(), "z.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	mux := http.NewServeMux()
	(&App{db: db, integrations: manager}).routes(mux)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	var bound, other Project
	call(t, srv, "POST", "/api/projects", map[string]any{"name": "myCARE", "color": "#123456"}, &bound)
	call(t, srv, "POST", "/api/projects", map[string]any{"name": "Internal", "color": "#123456"}, &other)

	// Creating: the key before ":" becomes the reference and is fetched.
	var task Task
	call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": bound.ID, "name": "myc-111: Attachments bei Ticketsystem"}, &task)
	if task.Reference != "MYC-111" || task.Metadata["summary"] != "Attachments bei Ticketsystem" {
		t.Fatalf("inferred on create: %+v", task)
	}
	// An explicit reference wins over the name.
	var explicit Task
	call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": bound.ID, "name": "MYC-111: x", "reference": "MYC-222"}, &explicit)
	if explicit.Reference != "MYC-222" {
		t.Errorf("explicit reference: %q", explicit.Reference)
	}
	// Names without a leading key, and projects without an integration, get nothing.
	var plain, unbound Task
	call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": bound.ID, "name": "Meeting: Planning"}, &plain)
	call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": other.ID, "name": "MYC-111: Attachments"}, &unbound)
	if plain.Reference != "" || unbound.Reference != "" {
		t.Errorf("unexpected references: %q %q", plain.Reference, unbound.Reference)
	}

	taskURL := "/api/tasks/" + strconv.FormatInt(task.ID, 10)
	update := func(name, ref string) Task {
		t.Helper()
		var out Task
		call(t, srv, "PUT", taskURL, map[string]any{"project_id": bound.ID, "name": name, "reference": ref}, &out)
		return out
	}
	// Clearing the reference and keeping the name keeps it cleared …
	if got := update("myc-111: Attachments bei Ticketsystem", ""); got.Reference != "" {
		t.Errorf("cleared reference came back: %q", got.Reference)
	}
	// … a new name with a key sets it again.
	if got := update("MYC-222: Login", ""); got.Reference != "MYC-222" || got.Metadata["summary"] != "Login" {
		t.Errorf("renamed: %+v", got)
	}

	// Existing tasks without a reference (e.g. from before the integration) get one on refresh.
	if _, err := db.Exec(`INSERT INTO tasks (project_id, name) VALUES (?, 'BWEBMK-6775: WSDL')`, bound.ID); err != nil {
		t.Fatal(err)
	}
	var result struct {
		Synced, Inferred int
		Failed           []any
	}
	call(t, srv, "POST", "/api/projects/"+strconv.FormatInt(bound.ID, 10)+"/sync", nil, &result)
	if result.Inferred != 1 || result.Synced != 3 || len(result.Failed) != 0 {
		t.Errorf("project sync = %+v", result)
	}
	var tasks []Task
	call(t, srv, "GET", "/api/tasks?project_id="+strconv.FormatInt(bound.ID, 10), nil, &tasks)
	found := false
	for _, tk := range tasks {
		if tk.Name == "BWEBMK-6775: WSDL" {
			found = tk.Reference == "BWEBMK-6775" && tk.Metadata["summary"] == "WSDL anpassen"
		}
	}
	if !found {
		t.Errorf("refresh did not infer and fetch: %+v", tasks)
	}

	// CSV import sets references for imported tasks of bound projects (fetched on the next refresh).
	csv := "type;date;unix_start;unix_end;day;start;end;category;project;task;subtask;amount;amount_decimal;rate;sum;rounding_minutes;rounding_method;note\n" +
		"time;2026-09-28;1790578800;1790582400;Mon;09:00;10:00;;myCARE;MYC-1042: Attachments;;1:00;1,00;;;;;\n" +
		"time;2026-09-28;1790582400;1790586000;Mon;10:00;11:00;;Internal;MYC-1043: Other;;1:00;1,00;;;;;\n"
	var imported ImportResult
	call(t, srv, "POST", "/api/import", csv, &imported)
	if imported.ReferencesInferred != 1 {
		t.Errorf("import inferred %d references", imported.ReferencesInferred)
	}
	var refs []string
	rows, _ := db.Query(`SELECT name || '=' || reference FROM tasks WHERE name LIKE 'MYC-104%' ORDER BY name`)
	for rows.Next() {
		var s string
		rows.Scan(&s)
		refs = append(refs, s)
	}
	rows.Close()
	if strings.Join(refs, ",") != "MYC-1042: Attachments=MYC-1042,MYC-1043: Other=" {
		t.Errorf("imported references = %v", refs)
	}
}

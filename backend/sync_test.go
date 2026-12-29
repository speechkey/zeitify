package main

import (
	"fmt"
	"testing"
	"time"
)

// Replays from offline clients: repeated creates, outdated versions and timer actions.
func TestOfflineSync(t *testing.T) {
	_, srv := newTestServer(t)
	var p Project
	call(t, srv, "POST", "/api/projects", map[string]any{"name": "P", "color": "#123456", "client_id": "c-p"}, &p)
	var task Task
	call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": p.ID, "name": "T", "client_id": "c-t"}, &task)

	// A create sent twice with the same client_id creates one row and returns it both times.
	body := map[string]any{"task_id": task.ID, "start": 1775026800, "end": 1775030400, "note": "a", "client_id": "c-e1"}
	var e1, again Entry
	if code := call(t, srv, "POST", "/api/entries", body, &e1); code != 201 || e1.Version != 1 {
		t.Fatalf("create: %d %+v", code, e1)
	}
	if code := call(t, srv, "POST", "/api/entries", body, &again); code != 200 || again.ID != e1.ID {
		t.Fatalf("repeated create: %d %+v", code, again)
	}
	for _, c := range []struct{ path, kind string }{{"/api/projects", "project"}, {"/api/tasks", "task"}} {
		in := map[string]any{"name": "P", "color": "#123456", "project_id": p.ID, "client_id": "c-" + c.kind[:1]}
		code := call(t, srv, "POST", c.path, in, nil)
		var list []map[string]any
		call(t, srv, "GET", c.path, nil, &list)
		if code != 200 || len(list) != 1 {
			t.Fatalf("repeated %s create: %d, %d rows", c.kind, code, len(list))
		}
	}

	// An update based on the current version wins and moves the version on; one based on an
	// older version is refused with the current row and changes nothing.
	path := fmt.Sprintf("/api/entries/%d", e1.ID)
	edit := map[string]any{"task_id": task.ID, "start": e1.Start, "end": e1.End, "note": "mine", "version": 1}
	var updated Entry
	if code := call(t, srv, "PUT", path, edit, &updated); code != 200 || updated.Version != 2 {
		t.Fatalf("update: %d %+v", code, updated)
	}
	edit["note"] = "stale"
	var conflict struct {
		Conflict bool  `json:"conflict"`
		Current  Entry `json:"current"`
	}
	if code := call(t, srv, "PUT", path, edit, &conflict); code != 409 || !conflict.Conflict || conflict.Current.Note != "mine" {
		t.Fatalf("stale update: %d %+v", code, conflict)
	}
	delete(edit, "version") // clients without versions still overwrite
	if code := call(t, srv, "PUT", path, edit, &updated); code != 200 || updated.Note != "stale" || updated.Version != 3 {
		t.Fatalf("unversioned update: %d %+v", code, updated)
	}

	// Deletes: an old version is refused, the current one deletes, a repeat is 404.
	if code := call(t, srv, "DELETE", path+"?version=2", nil, nil); code != 409 {
		t.Fatalf("stale delete: %d", code)
	}
	if code := call(t, srv, "DELETE", path+"?version=3", nil, nil); code != 204 {
		t.Fatalf("delete: %d", code)
	}
	if code := call(t, srv, "DELETE", path+"?version=3", nil, nil); code != 404 {
		t.Fatalf("repeated delete: %d", code)
	}
	// An update of a deleted row is 404, so the client can tell "gone" from "changed".
	if code := call(t, srv, "PUT", path, edit, nil); code != 404 {
		t.Fatalf("update of deleted: %d", code)
	}

	// The same holds for the other kinds, e.g. projects: the second PUT with the old version is refused.
	var p2 Project
	in := map[string]any{"name": "P2", "color": "#123456", "version": p.Version}
	call(t, srv, "PUT", fmt.Sprintf("/api/projects/%d", p.ID), in, &p2)
	if code := call(t, srv, "PUT", fmt.Sprintf("/api/projects/%d", p.ID), in, nil); code != 409 || p2.Version != p.Version+1 {
		t.Fatalf("project versions: %d %+v", code, p2)
	}
}

func TestOfflineTimer(t *testing.T) {
	_, srv := newTestServer(t)
	var p Project
	call(t, srv, "POST", "/api/projects", map[string]any{"name": "P", "color": "#123456"}, &p)
	var task Task
	call(t, srv, "POST", "/api/tasks", map[string]any{"project_id": p.ID, "name": "T"}, &task)
	started := time.Now().Add(-2 * time.Hour).Unix()
	stopped := started + 90*60

	// A start made offline keeps its time; sent twice it is still one timer.
	start := map[string]any{"task_id": task.ID, "at": started, "expect_started_at": 0}
	var s TimerState
	if code := call(t, srv, "POST", "/api/timer/start", start, &s); code != 200 || s.StartedAt != started {
		t.Fatalf("start: %d %+v", code, s)
	}
	if code := call(t, srv, "POST", "/api/timer/start", start, &s); code != 200 || s.StartedAt != started {
		t.Fatalf("repeated start: %d %+v", code, s)
	}
	// A stop that expects another timer (started elsewhere) is refused.
	if code := call(t, srv, "POST", "/api/timer/stop", map[string]any{"at": stopped, "expect_started_at": started - 60}, nil); code != 409 {
		t.Fatalf("stop of another timer: %d", code)
	}
	// The stop records the offline times; repeated with its client_id it returns the same entry.
	stop := map[string]any{"at": stopped, "expect_started_at": started, "client_id": "stop-1"}
	var first, second struct{ Entry *Entry }
	call(t, srv, "POST", "/api/timer/stop", stop, &first)
	if first.Entry == nil || first.Entry.Start != started || first.Entry.End != stopped || *first.Entry.Duration != 90 {
		t.Fatalf("stop: %+v", first.Entry)
	}
	if code := call(t, srv, "POST", "/api/timer/stop", stop, &second); code != 200 || second.Entry == nil || second.Entry.ID != first.Entry.ID {
		t.Fatalf("repeated stop: %d %+v", code, second.Entry)
	}
	var entries []Entry
	call(t, srv, "GET", "/api/entries", nil, &entries)
	if len(entries) != 1 {
		t.Fatalf("entries = %d", len(entries))
	}
	// A note for a timer that no longer runs is refused when it names that timer.
	if code := call(t, srv, "PATCH", "/api/timer", map[string]any{"note": "x", "expect_started_at": started}, nil); code != 409 {
		t.Fatalf("note on stopped timer: %d", code)
	}
	// A client clock running ahead counts as now.
	if code := call(t, srv, "POST", "/api/timer/start", map[string]any{"task_id": task.ID, "at": time.Now().Unix() + 3600}, &s); code != 200 || s.StartedAt > time.Now().Unix() {
		t.Fatalf("start in the future: %d %+v", code, s)
	}
}

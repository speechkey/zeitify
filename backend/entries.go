package main

import (
	"database/sql"
	"net/http"
	"strconv"
	"strings"
	"time"
)

type Entry struct {
	ID       int64  `json:"id"`
	TaskID   int64  `json:"task_id"`
	Start    int64  `json:"start"`    // unix seconds
	End      int64  `json:"end"`      // unix seconds
	Duration *int64 `json:"duration"` // minutes; computed from start/end when omitted
	Note     string `json:"note"`

	// Joined, read-only.
	TaskName     string  `json:"task_name"`
	ProjectID    int64   `json:"project_id"`
	ProjectName  string  `json:"project_name"`
	ProjectColor string  `json:"project_color"`
	TrackingMode string  `json:"tracking_mode"`
	CategoryName *string `json:"category_name"`
	CustomerID   *int64  `json:"customer_id"` // the project's customer
	CustomerName *string `json:"customer_name"`

	// Offline sync (sync.go): the row's version, sent back with updates; a create's client id.
	Version  int64   `json:"version"`
	ClientID *string `json:"client_id,omitempty"`
}

const entrySelect = `
	SELECT e.id, e.task_id, e.start_at, e.end_at, e.duration, e.note,
	       t.name, p.id, p.name, p.color, COALESCE(p.tracking_mode, 'slot'), c.name, p.customer_id, cu.name, e.version
	FROM time_entries e
	JOIN tasks t ON t.id = e.task_id
	JOIN projects p ON p.id = t.project_id
	LEFT JOIN categories c ON c.id = p.category_id
	LEFT JOIN customers cu ON cu.id = p.customer_id`

func scanEntry(s interface{ Scan(...any) error }) (Entry, error) {
	var e Entry
	err := s.Scan(&e.ID, &e.TaskID, &e.Start, &e.End, &e.Duration, &e.Note,
		&e.TaskName, &e.ProjectID, &e.ProjectName, &e.ProjectColor, &e.TrackingMode, &e.CategoryName,
		&e.CustomerID, &e.CustomerName, &e.Version)
	return e, err
}

func getEntry(q queryer, id int64) (Entry, error) {
	return scanEntry(q.QueryRow(entrySelect+` WHERE e.id = ?`, id))
}

// entryFilter holds the shared filters of the entries list and the CSV export.
type entryFilter struct {
	from, to, taskID *int64
	projectIDs       []int64 // any of these projects; empty = all
}

// parseEntryFilter reads from, to, task_id and project_id. project_id may list several
// projects, comma-separated and/or repeated: project_id=1,2&project_id=3.
func parseEntryFilter(r *http.Request) (entryFilter, error) {
	var f entryFilter
	var err error
	for name, dst := range map[string]**int64{"from": &f.from, "to": &f.to, "task_id": &f.taskID} {
		if *dst, err = queryInt(r, name); err != nil {
			return f, err
		}
	}
	for _, value := range r.URL.Query()["project_id"] {
		for _, part := range strings.Split(value, ",") {
			if part = strings.TrimSpace(part); part == "" {
				continue
			}
			id, err := strconv.ParseInt(part, 10, 64)
			if err != nil {
				return f, badRequest("invalid project_id")
			}
			f.projectIDs = append(f.projectIDs, id)
		}
	}
	return f, nil
}

// where returns the SQL conditions (for an entrySelect-style join with aliases e, t, p) and args.
func (f entryFilter) where() (string, []any) {
	var conds []string
	var args []any
	if f.from != nil {
		conds = append(conds, "e.start_at >= ?")
		args = append(args, *f.from)
	}
	if f.to != nil {
		conds = append(conds, "e.start_at < ?")
		args = append(args, *f.to)
	}
	if len(f.projectIDs) > 0 {
		conds = append(conds, "p.id IN (?"+strings.Repeat(", ?", len(f.projectIDs)-1)+")")
		for _, id := range f.projectIDs {
			args = append(args, id)
		}
	}
	if f.taskID != nil {
		conds = append(conds, "t.id = ?")
		args = append(args, *f.taskID)
	}
	if len(conds) == 0 {
		return "", nil
	}
	return " WHERE " + strings.Join(conds, " AND "), args
}

func (a *App) queryEntries(f entryFilter, order string) ([]Entry, error) {
	where, args := f.where()
	rows, err := a.db.Query(entrySelect+where+" ORDER BY e.start_at "+order+", e.id "+order, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Entry{}
	for rows.Next() {
		e, err := scanEntry(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

func (a *App) listEntries(w http.ResponseWriter, r *http.Request) {
	f, err := parseEntryFilter(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	out, err := a.queryEntries(f, "DESC")
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func decodeEntry(r *http.Request) (Entry, error) {
	var e Entry
	if err := readJSON(r, &e); err != nil {
		return e, err
	}
	if e.TaskID == 0 {
		return e, badRequest("task_id is required")
	}
	if e.Start == 0 || e.End == 0 {
		return e, badRequest("start and end are required")
	}
	if e.End < e.Start {
		return e, badRequest("end must not be before start")
	}
	if e.Duration == nil {
		d := (e.End - e.Start) / 60
		e.Duration = &d
	}
	if *e.Duration < 0 {
		return e, badRequest("duration must not be negative")
	}
	e.Note = strings.TrimSpace(e.Note)
	e.ClientID = normClientID(e.ClientID)
	return e, nil
}

func (a *App) getEntryHandler(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	e, err := getEntry(a.db, id)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, e)
}

func (a *App) createEntry(w http.ResponseWriter, r *http.Request) {
	e, err := decodeEntry(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	get := func(id int64) (any, error) { return getEntry(a.db, id) }
	if answerReplayedCreate(w, a.db, "time_entries", e.ClientID, get) {
		return
	}
	res, err := a.db.Exec(`INSERT INTO time_entries (task_id, start_at, end_at, duration, note, client_id) VALUES (?, ?, ?, ?, ?, ?)`,
		e.TaskID, e.Start, e.End, *e.Duration, e.Note, e.ClientID)
	if isUniqueClientID(err) && answerReplayedCreate(w, a.db, "time_entries", e.ClientID, get) {
		return
	}
	if err != nil {
		writeErr(w, err)
		return
	}
	id, _ := res.LastInsertId()
	out, err := getEntry(a.db, id)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, out)
}

func (a *App) updateEntry(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	e, err := decodeEntry(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	res, err := a.db.Exec(`UPDATE time_entries SET task_id = ?, start_at = ?, end_at = ?, duration = ?, note = ? WHERE id = ?`+versionCond,
		e.TaskID, e.Start, e.End, *e.Duration, e.Note, id, e.Version, e.Version)
	if err := checkVersioned(a.db, "time_entries", id, res, err); err != nil {
		writeChangeErr(w, err, func() (any, error) { return getEntry(a.db, id) })
		return
	}
	out, err := getEntry(a.db, id)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *App) deleteEntry(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	version, err := queryVersion(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	res, err := a.db.Exec(`DELETE FROM time_entries WHERE id = ?`+versionCond, id, version, version)
	if err := checkVersioned(a.db, "time_entries", id, res, err); err != nil {
		writeChangeErr(w, err, func() (any, error) { return getEntry(a.db, id) })
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// ---------- timer ----------

type TimerState struct {
	Running      bool   `json:"running"`
	TaskID       int64  `json:"task_id,omitempty"`
	StartedAt    int64  `json:"started_at,omitempty"`
	TaskName     string `json:"task_name,omitempty"`
	ProjectID    int64  `json:"project_id,omitempty"`
	ProjectName  string `json:"project_name,omitempty"`
	ProjectColor string `json:"project_color,omitempty"`
	Note         string `json:"note"` // becomes the entry's note on stop unless stop sends its own
	// Only in the reply to a start that stopped a running timer: the entry recorded for it.
	Stopped *Entry `json:"stopped,omitempty"`
}

func timerState(q queryer) (TimerState, error) {
	var s TimerState
	err := q.QueryRow(`
		SELECT tm.task_id, tm.started_at, t.name, p.id, p.name, p.color, tm.note
		FROM timer tm JOIN tasks t ON t.id = tm.task_id JOIN projects p ON p.id = t.project_id
		WHERE tm.id = 1`).Scan(&s.TaskID, &s.StartedAt, &s.TaskName, &s.ProjectID, &s.ProjectName, &s.ProjectColor, &s.Note)
	if err == sql.ErrNoRows {
		return TimerState{}, nil
	}
	s.Running = err == nil
	return s, err
}

// timerExpectation is sent by offline clients replaying timer actions (sync.go): the time of the
// action ("at", unix seconds; default now) and the start time of the timer they saw running
// ("expect_started_at"; 0 = none running, absent = don't check). A mismatch means the timer was
// started or stopped elsewhere meanwhile, and the action is refused with 409 and the timer state.
type timerExpectation struct {
	At              *int64 `json:"at"`
	ExpectStartedAt *int64 `json:"expect_started_at"`
}

// when returns the action's time: "at" if given, else now. A time in the future (the client's
// clock runs ahead) counts as now.
func (x timerExpectation) when() (int64, error) {
	now := time.Now().Unix()
	if x.At == nil {
		return now, nil
	}
	if *x.At <= 0 {
		return 0, badRequest("at must be unix seconds")
	}
	return min(*x.At, now), nil
}

// check compares the expectation with the timer state; on a mismatch it writes the 409 reply.
func (x timerExpectation) check(w http.ResponseWriter, s TimerState) bool {
	if x.ExpectStartedAt == nil || *x.ExpectStartedAt == s.StartedAt {
		return true
	}
	writeJSON(w, http.StatusConflict, map[string]any{"error": "the timer was started or stopped elsewhere meanwhile", "conflict": true, "current": s})
	return false
}

func (a *App) getTimer(w http.ResponseWriter, r *http.Request) {
	s, err := timerState(a.db)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, s)
}

func (a *App) startTimer(w http.ResponseWriter, r *http.Request) {
	var body struct {
		TaskID int64  `json:"task_id"`
		Note   string `json:"note"`
		timerExpectation
	}
	if err := readJSON(r, &body); err != nil {
		writeErr(w, err)
		return
	}
	if body.TaskID == 0 {
		writeErr(w, badRequest("task_id is required"))
		return
	}
	now, err := body.when()
	if err != nil {
		writeErr(w, err)
		return
	}
	tx, err := a.db.Begin()
	if err != nil {
		writeErr(w, err)
		return
	}
	defer tx.Rollback()
	current, err := timerState(tx)
	if err != nil {
		writeErr(w, err)
		return
	}
	// The same start sent again (its reply got lost): it is already running.
	if body.At != nil && current.Running && current.TaskID == body.TaskID && current.StartedAt == *body.At {
		writeJSON(w, http.StatusOK, current)
		return
	}
	if !body.check(w, current) {
		return
	}
	var archived bool
	err = tx.QueryRow(`
		SELECT t.archived OR p.archived OR COALESCE(c.archived, 0)
		FROM tasks t JOIN projects p ON p.id = t.project_id LEFT JOIN categories c ON c.id = p.category_id
		WHERE t.id = ?`, body.TaskID).Scan(&archived)
	if err == sql.ErrNoRows {
		writeErr(w, badRequest("task does not exist"))
		return
	}
	if err != nil {
		writeErr(w, err)
		return
	}
	if archived {
		writeErr(w, badRequest("cannot start a timer on an archived task"))
		return
	}
	// Starting a timer while another runs stops (and records) the running one.
	stopped, err := stopRunningTimer(tx, now, "", location(r))
	if err != nil {
		writeErr(w, err)
		return
	}
	if _, err := tx.Exec(`INSERT INTO timer (id, task_id, started_at, note) VALUES (1, ?, ?, ?)`,
		body.TaskID, now, strings.TrimSpace(body.Note)); err != nil {
		writeErr(w, err)
		return
	}
	s, err := timerState(tx)
	if err != nil {
		writeErr(w, err)
		return
	}
	if err := tx.Commit(); err != nil {
		writeErr(w, err)
		return
	}
	s.Stopped = stopped
	writeJSON(w, http.StatusOK, s)
}

func (a *App) stopTimer(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Note     string  `json:"note"`
		ClientID *string `json:"client_id"` // repeats of this stop return the first result
		timerExpectation
	}
	if r.ContentLength != 0 {
		if err := readJSON(r, &body); err != nil {
			writeErr(w, err)
			return
		}
	}
	now, err := body.when()
	if err != nil {
		writeErr(w, err)
		return
	}
	clientID := normClientID(body.ClientID)
	tx, err := a.db.Begin()
	if err != nil {
		writeErr(w, err)
		return
	}
	defer tx.Rollback()
	if clientID != nil {
		var entryID *int64
		err := tx.QueryRow(`SELECT entry_id FROM timer_stops WHERE client_id = ?`, *clientID).Scan(&entryID)
		if err == nil {
			var entry *Entry
			if entryID != nil {
				if e, err := getEntry(tx, *entryID); err == nil { // nil when deleted since
					entry = &e
				}
			}
			writeJSON(w, http.StatusOK, map[string]any{"entry": entry})
			return
		}
		if err != sql.ErrNoRows {
			writeErr(w, err)
			return
		}
	}
	current, err := timerState(tx)
	if err != nil {
		writeErr(w, err)
		return
	}
	if !body.check(w, current) {
		return
	}
	entry, err := stopRunningTimer(tx, now, strings.TrimSpace(body.Note), location(r))
	if err != nil {
		writeErr(w, err)
		return
	}
	if clientID != nil {
		var entryID *int64
		if entry != nil {
			entryID = &entry.ID
		}
		if _, err := tx.Exec(`INSERT INTO timer_stops (client_id, entry_id, stopped_at) VALUES (?, ?, ?)`, *clientID, entryID, now); err != nil {
			writeErr(w, err)
			return
		}
	}
	if err := tx.Commit(); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"entry": entry})
}

// setTimerNote changes the note of the running timer (PATCH /api/timer {note}).
func (a *App) setTimerNote(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Note *string `json:"note"`
		timerExpectation
	}
	if err := readJSON(r, &body); err != nil {
		writeErr(w, err)
		return
	}
	if body.Note == nil {
		writeErr(w, badRequest("note is required"))
		return
	}
	if body.ExpectStartedAt != nil {
		current, err := timerState(a.db)
		if err != nil {
			writeErr(w, err)
			return
		}
		if !body.check(w, current) {
			return
		}
	}
	res, err := a.db.Exec(`UPDATE timer SET note = ? WHERE id = 1`, strings.TrimSpace(*body.Note))
	if err := checkAffected(res, err); err != nil {
		if err == sql.ErrNoRows {
			err = &httpError{http.StatusConflict, "no timer is running"}
		}
		writeErr(w, err)
		return
	}
	s, err := timerState(a.db)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, s)
}

// stopRunningTimer records the running timer (if any) as a time entry and clears it.
// A non-empty note replaces the note stored on the timer. Returns nil when no timer was running.
func stopRunningTimer(tx *sql.Tx, now int64, note string, loc *time.Location) (*Entry, error) {
	var taskID, startedAt int64
	var roundMin *int64
	var roundMethod *string
	var mode, timerNote string
	err := tx.QueryRow(`
		SELECT tm.task_id, tm.started_at, t.rounding_minutes, t.rounding_method, COALESCE(p.tracking_mode, 'slot'), tm.note
		FROM timer tm JOIN tasks t ON t.id = tm.task_id JOIN projects p ON p.id = t.project_id
		WHERE tm.id = 1`).Scan(&taskID, &startedAt, &roundMin, &roundMethod, &mode, &timerNote)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(`DELETE FROM timer WHERE id = 1`); err != nil {
		return nil, err
	}
	if now < startedAt {
		now = startedAt
	}
	if note == "" {
		note = timerNote
	}
	minutes := roundDuration(now-startedAt, roundMin, roundMethod)
	id, err := recordTime(tx, taskID, startedAt, now, minutes, note, mode, loc)
	if err != nil {
		return nil, err
	}
	e, err := getEntry(tx, id)
	return &e, err
}

// recordTime stores tracked time. In slot mode every recording is its own entry; in cluster
// mode it is merged into the task's existing entry for the same day (one sum per task per day).
func recordTime(q queryer, taskID, start, end, minutes int64, note, mode string, loc *time.Location) (int64, error) {
	if mode == "cluster" {
		t := time.Unix(start, 0).In(loc)
		dayStart := time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, loc)
		dayEnd := dayStart.AddDate(0, 0, 1)
		var id int64
		err := q.QueryRow(`SELECT id FROM time_entries WHERE task_id = ? AND start_at >= ? AND start_at < ? ORDER BY id LIMIT 1`,
			taskID, dayStart.Unix(), dayEnd.Unix()).Scan(&id)
		if err == nil {
			_, err = q.Exec(`
				UPDATE time_entries SET
					duration = duration + ?,
					start_at = MIN(start_at, ?),
					end_at = MAX(end_at, ?),
					note = CASE WHEN ? = '' THEN note WHEN note = '' THEN ? ELSE note || char(10) || ? END
				WHERE id = ?`, minutes, start, end, note, note, note, id)
			return id, err
		}
		if err != sql.ErrNoRows {
			return 0, err
		}
	}
	res, err := q.Exec(`INSERT INTO time_entries (task_id, start_at, end_at, duration, note) VALUES (?, ?, ?, ?, ?)`,
		taskID, start, end, minutes, note)
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

// roundDuration converts elapsed seconds to minutes, applying the task's rounding rule
// (step in minutes; method down, nearest or up). Without a rule it rounds to the nearest minute.
func roundDuration(secs int64, step *int64, method *string) int64 {
	if secs < 0 {
		secs = 0
	}
	stepMin := int64(1)
	m := "nearest"
	if step != nil && *step > 0 {
		stepMin = *step
		if method != nil {
			m = *method
		}
	}
	stepSec := stepMin * 60
	switch m {
	case "up":
		return (secs + stepSec - 1) / stepSec * stepMin
	case "down":
		return secs / stepSec * stepMin
	default:
		return (secs + stepSec/2) / stepSec * stepMin
	}
}

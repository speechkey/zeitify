package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"
)

var colorRe = regexp.MustCompile(`^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$`)

// emptyToNil normalises optional string fields: "" means "not set".
func emptyToNil(s *string) *string {
	if s == nil {
		return nil
	}
	t := strings.TrimSpace(*s)
	if t == "" {
		return nil
	}
	return &t
}

func validDate(s *string) error {
	if s == nil {
		return nil
	}
	if _, err := time.Parse("2006-01-02", *s); err != nil {
		return badRequest("due_date must be YYYY-MM-DD")
	}
	return nil
}

func nonNegative(name string, f *float64) error {
	if f != nil && *f < 0 {
		return badRequest(name + " must not be negative")
	}
	return nil
}

func nonNegativeInt(name string, n *int64) error {
	if n != nil && *n < 0 {
		return badRequest(name + " must not be negative")
	}
	return nil
}

// ---------- categories ----------

type Category struct {
	ID           int64  `json:"id"`
	Name         string `json:"name"`
	Archived     bool   `json:"archived"`
	ProjectCount int64  `json:"project_count"` // non-archived projects
	// Offline sync (sync.go): the row's version, sent back with updates; a create's client id.
	Version  int64   `json:"version"`
	ClientID *string `json:"client_id,omitempty"`
}

const categorySelect = `
	SELECT c.id, c.name, c.archived,
	       (SELECT COUNT(*) FROM projects p WHERE p.category_id = c.id AND p.archived = 0), c.version
	FROM categories c`

func scanCategory(s interface{ Scan(...any) error }) (Category, error) {
	var c Category
	err := s.Scan(&c.ID, &c.Name, &c.Archived, &c.ProjectCount, &c.Version)
	return c, err
}

func (a *App) getCategory(id int64) (any, error) {
	return scanCategory(a.db.QueryRow(categorySelect+` WHERE c.id = ?`, id))
}

func (a *App) listCategories(w http.ResponseWriter, r *http.Request) {
	rows, err := a.db.Query(categorySelect + ` ORDER BY c.name COLLATE NOCASE`)
	if err != nil {
		writeErr(w, err)
		return
	}
	defer rows.Close()
	out := []Category{}
	for rows.Next() {
		c, err := scanCategory(rows)
		if err != nil {
			writeErr(w, err)
			return
		}
		out = append(out, c)
	}
	if err := rows.Err(); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func decodeCategory(r *http.Request) (Category, error) {
	var c Category
	if err := readJSON(r, &c); err != nil {
		return c, err
	}
	c.Name = strings.TrimSpace(c.Name)
	if c.Name == "" {
		return c, badRequest("name is required")
	}
	c.ClientID = normClientID(c.ClientID)
	return c, nil
}

func (a *App) createCategory(w http.ResponseWriter, r *http.Request) {
	c, err := decodeCategory(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	if answerReplayedCreate(w, a.db, "categories", c.ClientID, a.getCategory) {
		return
	}
	res, err := a.db.Exec(`INSERT INTO categories (name, archived, client_id) VALUES (?, ?, ?)`, c.Name, c.Archived, c.ClientID)
	if isUniqueClientID(err) && answerReplayedCreate(w, a.db, "categories", c.ClientID, a.getCategory) {
		return
	}
	if err != nil {
		writeErr(w, err)
		return
	}
	id, _ := res.LastInsertId()
	out, err := a.getCategory(id)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, out)
}

func (a *App) updateCategory(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	c, err := decodeCategory(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	res, err := a.db.Exec(`UPDATE categories SET name = ?, archived = ? WHERE id = ?`+versionCond, c.Name, c.Archived, id, c.Version, c.Version)
	if err := checkVersioned(a.db, "categories", id, res, err); err != nil {
		writeChangeErr(w, err, func() (any, error) { return a.getCategory(id) })
		return
	}
	out, err := a.getCategory(id)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *App) deleteCategory(w http.ResponseWriter, r *http.Request) {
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
	res, err := a.db.Exec(`DELETE FROM categories WHERE id = ?`+versionCond, id, version, version)
	if err := checkVersioned(a.db, "categories", id, res, err); err != nil {
		writeChangeErr(w, err, func() (any, error) { return a.getCategory(id) })
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// ---------- projects ----------

type Project struct {
	ID             int64    `json:"id"`
	Name           string   `json:"name"`
	CategoryID     *int64   `json:"category_id"`
	Color          string   `json:"color"`
	DueDate        *string  `json:"due_date"`
	HourlyRate     *float64 `json:"hourly_rate"`
	PlannedBudget  *float64 `json:"planned_budget"`
	PlannedMinutes *int64   `json:"planned_minutes"`
	TrackingMode   *string  `json:"tracking_mode"`
	CopyTasksFrom  *int64   `json:"copy_tasks_from"`
	CustomerID     *int64   `json:"customer_id"`
	Archived       bool     `json:"archived"`

	// Computed, read-only.
	EffectivelyArchived bool   `json:"effectively_archived"` // archived itself or via its category
	LastWorked          *int64 `json:"last_worked"`          // unix seconds of the latest entry end
	TotalMinutes        int64  `json:"total_minutes"`

	// Offline sync (sync.go): the row's version, sent back with updates; a create's client id.
	Version  int64   `json:"version"`
	ClientID *string `json:"client_id,omitempty"`

	// The integration bound to this project in zeitify.yaml, if any.
	Integration *ProjectIntegration `json:"integration"`
}

// ProjectIntegration describes a project's integration for the UI.
type ProjectIntegration struct {
	Name           string `json:"name"`            // instance name in zeitify.yaml
	Type           string `json:"type"`            // plugin, e.g. "jira"
	ReferenceLabel string `json:"reference_label"` // e.g. "Jira issue"
}

func (a *App) withIntegration(p Project) Project {
	if in := a.integrationsOrEmpty().ForProject(p.ID, p.Name); in != nil {
		p.Integration = &ProjectIntegration{Name: in.Name, Type: in.Type, ReferenceLabel: in.ReferenceLabel()}
	}
	return p
}

const projectSelect = `
	SELECT p.id, p.name, p.category_id, p.color, p.due_date, p.hourly_rate, p.planned_budget,
	       p.planned_minutes, p.tracking_mode, p.copy_tasks_from, p.customer_id, p.archived,
	       p.archived OR COALESCE((SELECT c.archived FROM categories c WHERE c.id = p.category_id), 0),
	       (SELECT MAX(e.end_at) FROM time_entries e JOIN tasks t ON t.id = e.task_id WHERE t.project_id = p.id),
	       (SELECT COALESCE(SUM(e.duration), 0) FROM time_entries e JOIN tasks t ON t.id = e.task_id WHERE t.project_id = p.id),
	       p.version
	FROM projects p`

func scanProject(s interface{ Scan(...any) error }) (Project, error) {
	var p Project
	err := s.Scan(&p.ID, &p.Name, &p.CategoryID, &p.Color, &p.DueDate, &p.HourlyRate, &p.PlannedBudget,
		&p.PlannedMinutes, &p.TrackingMode, &p.CopyTasksFrom, &p.CustomerID, &p.Archived, &p.EffectivelyArchived,
		&p.LastWorked, &p.TotalMinutes, &p.Version)
	return p, err
}

func (a *App) getProject(id int64) (Project, error) {
	p, err := scanProject(a.db.QueryRow(projectSelect+` WHERE p.id = ?`, id))
	return a.withIntegration(p), err
}

func (a *App) listProjects(w http.ResponseWriter, r *http.Request) {
	rows, err := a.db.Query(projectSelect + ` ORDER BY p.name COLLATE NOCASE`)
	if err != nil {
		writeErr(w, err)
		return
	}
	defer rows.Close()
	out := []Project{}
	for rows.Next() {
		p, err := scanProject(rows)
		if err != nil {
			writeErr(w, err)
			return
		}
		out = append(out, a.withIntegration(p))
	}
	if err := rows.Err(); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func decodeProject(r *http.Request) (Project, error) {
	var p Project
	if err := readJSON(r, &p); err != nil {
		return p, err
	}
	p.Name = strings.TrimSpace(p.Name)
	if p.Name == "" {
		return p, badRequest("name is required")
	}
	if !colorRe.MatchString(p.Color) {
		return p, badRequest("color must be a hex color like #3366ff")
	}
	p.DueDate = emptyToNil(p.DueDate)
	p.TrackingMode = emptyToNil(p.TrackingMode)
	if err := validDate(p.DueDate); err != nil {
		return p, err
	}
	if p.TrackingMode != nil && *p.TrackingMode != "slot" && *p.TrackingMode != "cluster" {
		return p, badRequest("tracking_mode must be 'slot' or 'cluster'")
	}
	p.ClientID = normClientID(p.ClientID)
	for _, err := range []error{
		nonNegative("hourly_rate", p.HourlyRate),
		nonNegative("planned_budget", p.PlannedBudget),
		nonNegativeInt("planned_minutes", p.PlannedMinutes),
	} {
		if err != nil {
			return p, err
		}
	}
	return p, nil
}

func (a *App) createProject(w http.ResponseWriter, r *http.Request) {
	p, err := decodeProject(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	if answerReplayedCreate(w, a.db, "projects", p.ClientID, func(id int64) (any, error) { return a.getProject(id) }) {
		return
	}
	tx, err := a.db.Begin()
	if err != nil {
		writeErr(w, err)
		return
	}
	defer tx.Rollback()
	if err := checkCustomer(tx, p.CustomerID); err != nil {
		writeErr(w, err)
		return
	}
	res, err := tx.Exec(`
		INSERT INTO projects (name, category_id, color, due_date, hourly_rate, planned_budget,
		                      planned_minutes, tracking_mode, copy_tasks_from, customer_id, archived, client_id)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		p.Name, p.CategoryID, p.Color, p.DueDate, p.HourlyRate, p.PlannedBudget,
		p.PlannedMinutes, p.TrackingMode, p.CopyTasksFrom, p.CustomerID, p.Archived, p.ClientID)
	if err != nil {
		writeErr(w, err)
		return
	}
	id, _ := res.LastInsertId()
	if p.CopyTasksFrom != nil {
		if _, err := tx.Exec(`
			INSERT INTO tasks (project_id, name, due_date, hourly_rate, planned_minutes,
			                   rounding_minutes, rounding_method, billable, reference, metadata, metadata_synced_at,
			                   customer_account)
			SELECT ?, name, due_date, hourly_rate, planned_minutes, rounding_minutes, rounding_method, billable,
			       reference, metadata, metadata_synced_at, customer_account
			FROM tasks WHERE project_id = ? AND archived = 0 ORDER BY id`, id, *p.CopyTasksFrom); err != nil {
			writeErr(w, err)
			return
		}
	}
	if err := tx.Commit(); err != nil {
		writeErr(w, err)
		return
	}
	out, err := a.getProject(id)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, out)
}

func (a *App) updateProject(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	p, err := decodeProject(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	if p.CopyTasksFrom != nil && *p.CopyTasksFrom == id {
		writeErr(w, badRequest("a project cannot copy tasks from itself"))
		return
	}
	if err := checkCustomer(a.db, p.CustomerID); err != nil {
		writeErr(w, err)
		return
	}
	// copy_tasks_from only takes effect on creation; it is stored for reference.
	res, err := a.db.Exec(`
		UPDATE projects SET name = ?, category_id = ?, color = ?, due_date = ?, hourly_rate = ?,
		       planned_budget = ?, planned_minutes = ?, tracking_mode = ?, copy_tasks_from = ?, customer_id = ?, archived = ?
		WHERE id = ?`+versionCond,
		p.Name, p.CategoryID, p.Color, p.DueDate, p.HourlyRate, p.PlannedBudget,
		p.PlannedMinutes, p.TrackingMode, p.CopyTasksFrom, p.CustomerID, p.Archived, id, p.Version, p.Version)
	if err := checkVersioned(a.db, "projects", id, res, err); err != nil {
		writeChangeErr(w, err, func() (any, error) { return a.getProject(id) })
		return
	}
	out, err := a.getProject(id)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *App) deleteProject(w http.ResponseWriter, r *http.Request) {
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
	res, err := a.db.Exec(`DELETE FROM projects WHERE id = ?`+versionCond, id, version, version)
	if err := checkVersioned(a.db, "projects", id, res, err); err != nil {
		writeChangeErr(w, err, func() (any, error) { return a.getProject(id) })
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// ---------- tasks ----------

type Task struct {
	ID              int64    `json:"id"`
	ProjectID       int64    `json:"project_id"`
	Name            string   `json:"name"`
	DueDate         *string  `json:"due_date"`
	HourlyRate      *float64 `json:"hourly_rate"`
	PlannedMinutes  *int64   `json:"planned_minutes"`
	RoundingMinutes *int64   `json:"rounding_minutes"`
	RoundingMethod  *string  `json:"rounding_method"`
	Billable        bool     `json:"billable"`
	Archived        bool     `json:"archived"`
	// Reference to an item of the project's integration, e.g. a Jira issue key ("" = none).
	Reference string `json:"reference"`
	// The customer's account the task is booked on, e.g. a cost center ("" = none).
	CustomerAccount string `json:"customer_account"`

	// Computed, read-only.
	EffectivelyArchived bool              `json:"effectively_archived"` // archived itself or via its project/category
	LastWorked          *int64            `json:"last_worked"`
	TotalMinutes        int64             `json:"total_minutes"`
	Metadata            map[string]string `json:"metadata"`           // fetched from the referenced item
	MetadataSyncedAt    *int64            `json:"metadata_synced_at"` // unix seconds of the last fetch
	ReferenceURL        string            `json:"reference_url"`      // link to the item, if the integration has one
	SyncError           string            `json:"sync_error,omitempty"`

	// Offline sync (sync.go): the row's version, sent back with updates; a create's client id.
	Version  int64   `json:"version"`
	ClientID *string `json:"client_id,omitempty"`

	projectName string
}

const taskSelect = `
	SELECT t.id, t.project_id, t.name, t.due_date, t.hourly_rate, t.planned_minutes,
	       t.rounding_minutes, t.rounding_method, t.billable, t.archived,
	       t.archived OR p.archived OR COALESCE(c.archived, 0),
	       (SELECT MAX(e.end_at) FROM time_entries e WHERE e.task_id = t.id),
	       (SELECT COALESCE(SUM(e.duration), 0) FROM time_entries e WHERE e.task_id = t.id),
	       t.reference, t.metadata, t.metadata_synced_at, p.name, t.version, t.customer_account
	FROM tasks t
	JOIN projects p ON p.id = t.project_id
	LEFT JOIN categories c ON c.id = p.category_id`

func scanTask(s interface{ Scan(...any) error }) (Task, error) {
	var t Task
	var metadata string
	err := s.Scan(&t.ID, &t.ProjectID, &t.Name, &t.DueDate, &t.HourlyRate, &t.PlannedMinutes,
		&t.RoundingMinutes, &t.RoundingMethod, &t.Billable, &t.Archived, &t.EffectivelyArchived,
		&t.LastWorked, &t.TotalMinutes, &t.Reference, &metadata, &t.MetadataSyncedAt, &t.projectName, &t.Version,
		&t.CustomerAccount)
	if err != nil {
		return t, err
	}
	t.Metadata = map[string]string{}
	if err := json.Unmarshal([]byte(metadata), &t.Metadata); err != nil {
		return t, fmt.Errorf("task %d: invalid metadata: %w", t.ID, err)
	}
	return t, nil
}

// withReferenceURL links the task's reference through its project's integration.
func (a *App) withReferenceURL(t Task) Task {
	if t.Reference != "" {
		if in := a.integrationsOrEmpty().ForProject(t.ProjectID, t.projectName); in != nil {
			t.ReferenceURL = in.URL(t.Reference)
		}
	}
	return t
}

func (a *App) getTask(id int64) (Task, error) {
	t, err := scanTask(a.db.QueryRow(taskSelect+` WHERE t.id = ?`, id))
	return a.withReferenceURL(t), err
}

func (a *App) listTasks(w http.ResponseWriter, r *http.Request) {
	projectID, err := queryInt(r, "project_id")
	if err != nil {
		writeErr(w, err)
		return
	}
	q := taskSelect
	var args []any
	if projectID != nil {
		q += ` WHERE t.project_id = ?`
		args = append(args, *projectID)
	}
	rows, err := a.db.Query(q+` ORDER BY t.name COLLATE NOCASE`, args...)
	if err != nil {
		writeErr(w, err)
		return
	}
	defer rows.Close()
	out := []Task{}
	for rows.Next() {
		t, err := scanTask(rows)
		if err != nil {
			writeErr(w, err)
			return
		}
		out = append(out, a.withReferenceURL(t))
	}
	if err := rows.Err(); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func decodeTask(r *http.Request) (Task, error) {
	var t Task
	if err := readJSON(r, &t); err != nil {
		return t, err
	}
	t.Name = strings.TrimSpace(t.Name)
	if t.Name == "" {
		return t, badRequest("name is required")
	}
	if t.ProjectID == 0 {
		return t, badRequest("project_id is required")
	}
	t.DueDate = emptyToNil(t.DueDate)
	t.RoundingMethod = emptyToNil(t.RoundingMethod)
	t.Reference = strings.TrimSpace(t.Reference)
	t.CustomerAccount = strings.TrimSpace(t.CustomerAccount)
	t.ClientID = normClientID(t.ClientID)
	if err := validDate(t.DueDate); err != nil {
		return t, err
	}
	if m := t.RoundingMethod; m != nil && *m != "down" && *m != "nearest" && *m != "up" {
		return t, badRequest("rounding_method must be 'down', 'nearest' or 'up'")
	}
	for _, err := range []error{
		nonNegative("hourly_rate", t.HourlyRate),
		nonNegativeInt("planned_minutes", t.PlannedMinutes),
		nonNegativeInt("rounding_minutes", t.RoundingMinutes),
	} {
		if err != nil {
			return t, err
		}
	}
	return t, nil
}

func (a *App) createTask(w http.ResponseWriter, r *http.Request) {
	t, err := decodeTask(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	if t.Reference, err = a.normalizeReference(t.ProjectID, t.Reference); err != nil {
		writeErr(w, err)
		return
	}
	if t.Reference == "" {
		t.Reference = a.inferReference(t.ProjectID, t.Name) // "MYC-111: Attachments" → MYC-111
	}
	getTask := func(id int64) (any, error) { return a.getTask(id) }
	if answerReplayedCreate(w, a.db, "tasks", t.ClientID, getTask) {
		return
	}
	res, err := a.db.Exec(`
		INSERT INTO tasks (project_id, name, due_date, hourly_rate, planned_minutes,
		                   rounding_minutes, rounding_method, billable, archived, reference, customer_account, client_id)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		t.ProjectID, t.Name, t.DueDate, t.HourlyRate, t.PlannedMinutes,
		t.RoundingMinutes, t.RoundingMethod, t.Billable, t.Archived, t.Reference, t.CustomerAccount, t.ClientID)
	if isUniqueClientID(err) && answerReplayedCreate(w, a.db, "tasks", t.ClientID, getTask) {
		return
	}
	if err != nil {
		writeErr(w, err)
		return
	}
	id, _ := res.LastInsertId()
	// Fetch metadata right away. A failed fetch keeps the task (and reference) and is reported.
	var syncErr error
	if t.Reference != "" && a.hasIntegration(t.ProjectID) {
		syncErr = a.syncTask(r.Context(), id)
	}
	out, err := a.getTask(id)
	if err != nil {
		writeErr(w, err)
		return
	}
	out.SyncError = errText(syncErr)
	writeJSON(w, http.StatusCreated, out)
}

func (a *App) updateTask(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	t, err := decodeTask(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	if t.Reference, err = a.normalizeReference(t.ProjectID, t.Reference); err != nil {
		writeErr(w, err)
		return
	}
	old, err := a.getTask(id)
	if err != nil {
		writeErr(w, err)
		return
	}
	// An empty reference is taken from the name, except when the user just removed the
	// reference and kept the name.
	if t.Reference == "" && (old.Reference == "" || t.Name != old.Name) {
		t.Reference = a.inferReference(t.ProjectID, t.Name)
	}
	res, err := a.db.Exec(`
		UPDATE tasks SET project_id = ?, name = ?, due_date = ?, hourly_rate = ?, planned_minutes = ?,
		       rounding_minutes = ?, rounding_method = ?, billable = ?, archived = ?, reference = ?,
		       customer_account = ?
		WHERE id = ?`+versionCond,
		t.ProjectID, t.Name, t.DueDate, t.HourlyRate, t.PlannedMinutes,
		t.RoundingMinutes, t.RoundingMethod, t.Billable, t.Archived, t.Reference, t.CustomerAccount, id, t.Version, t.Version)
	if err := checkVersioned(a.db, "tasks", id, res, err); err != nil {
		writeChangeErr(w, err, func() (any, error) { return a.getTask(id) })
		return
	}
	// A changed or removed reference drops the old item's metadata; a new reference (or one never
	// fetched) gets its metadata now.
	if t.Reference != old.Reference {
		if _, err := a.db.Exec(`UPDATE tasks SET metadata = '{}', metadata_synced_at = NULL WHERE id = ?`, id); err != nil {
			writeErr(w, err)
			return
		}
	}
	var syncErr error
	if t.Reference != "" && a.hasIntegration(t.ProjectID) &&
		(t.Reference != old.Reference || old.MetadataSyncedAt == nil || t.ProjectID != old.ProjectID) {
		syncErr = a.syncTask(r.Context(), id)
	}
	out, err := a.getTask(id)
	if err != nil {
		writeErr(w, err)
		return
	}
	out.SyncError = errText(syncErr)
	writeJSON(w, http.StatusOK, out)
}

func (a *App) deleteTask(w http.ResponseWriter, r *http.Request) {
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
	res, err := a.db.Exec(`DELETE FROM tasks WHERE id = ?`+versionCond, id, version, version)
	if err := checkVersioned(a.db, "tasks", id, res, err); err != nil {
		writeChangeErr(w, err, func() (any, error) { return a.getTask(id) })
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// queryer is satisfied by both *sql.DB and *sql.Tx.
type queryer interface {
	Exec(query string, args ...any) (sql.Result, error)
	Query(query string, args ...any) (*sql.Rows, error)
	QueryRow(query string, args ...any) *sql.Row
}

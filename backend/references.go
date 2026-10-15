package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	"zeitify/integration"
)

// Task references: a task of a project bound to an integration (zeitify.yaml) can reference an
// item of that system, and the item's metadata is fetched and stored on the task.

const fetchTimeout = 20 * time.Second

func (a *App) integrationsOrEmpty() *integration.Manager {
	if a.integrations == nil {
		return integration.Empty()
	}
	return a.integrations
}

// projectIntegration returns the integration bound to a project (nil if none).
func (a *App) projectIntegration(q queryer, projectID int64) (*integration.Instance, error) {
	var name string
	if err := q.QueryRow(`SELECT name FROM projects WHERE id = ?`, projectID).Scan(&name); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, badRequest("project does not exist")
		}
		return nil, err
	}
	return a.integrationsOrEmpty().ForProject(projectID, name), nil
}

// inferReference finds a reference in a task name through the project's integration, e.g. the
// Jira key in "MYC-111: Attachments" ("" when there is none or no integration can tell).
func (a *App) inferReference(projectID int64, name string) string {
	in, err := a.projectIntegration(a.db, projectID)
	if err != nil || in == nil {
		return ""
	}
	ref, _ := integration.InferReference(in.Integration, name)
	return ref
}

// inferMissingReferences gives the project's tasks without a reference the one found in their
// name. It returns how many tasks got one; nothing is fetched here.
func (a *App) inferMissingReferences(projectID int64) (int, error) {
	in, err := a.projectIntegration(a.db, projectID)
	if err != nil || in == nil {
		return 0, err
	}
	rows, err := a.db.Query(`SELECT id, name FROM tasks WHERE project_id = ? AND reference = ''`, projectID)
	if err != nil {
		return 0, err
	}
	type found struct {
		id  int64
		ref string
	}
	var updates []found
	for rows.Next() {
		var id int64
		var name string
		if err := rows.Scan(&id, &name); err != nil {
			rows.Close()
			return 0, err
		}
		if ref, ok := integration.InferReference(in.Integration, name); ok {
			updates = append(updates, found{id, ref})
		}
	}
	rows.Close()
	for _, u := range updates {
		if _, err := a.db.Exec(`UPDATE tasks SET reference = ? WHERE id = ?`, u.ref, u.id); err != nil {
			return 0, err
		}
	}
	return len(updates), nil
}

// hasIntegration reports whether a project is bound to an integration.
func (a *App) hasIntegration(projectID int64) bool {
	in, err := a.projectIntegration(a.db, projectID)
	return err == nil && in != nil
}

// normalizeReference checks a task reference with the project's integration. Without an
// integration the reference is kept as typed (so tasks stay editable if the config changes).
func (a *App) normalizeReference(projectID int64, ref string) (string, error) {
	if ref == "" {
		return "", nil
	}
	in, err := a.projectIntegration(a.db, projectID)
	if err != nil || in == nil {
		return ref, err
	}
	norm, err := in.NormalizeReference(ref)
	if err != nil {
		return "", badRequest(err.Error())
	}
	return norm, nil
}

// syncTask fetches the metadata of a task's reference and stores it.
func (a *App) syncTask(ctx context.Context, taskID int64) error {
	t, err := a.getTask(taskID)
	if err != nil {
		return err
	}
	if t.Reference == "" {
		return badRequest("the task has no reference")
	}
	in := a.integrationsOrEmpty().ForProject(t.ProjectID, t.projectName)
	if in == nil {
		return badRequest(fmt.Sprintf("project %q has no integration in the configuration", t.projectName))
	}
	ctx, cancel := context.WithTimeout(ctx, fetchTimeout)
	defer cancel()
	item, err := in.Fetch(ctx, t.Reference)
	if err != nil {
		var nf *integration.NotFoundError
		if errors.As(err, &nf) {
			return badRequest(fmt.Sprintf("%s not found in %s", t.Reference, in.Name))
		}
		return &httpError{http.StatusBadGateway, fmt.Sprintf("%s: %v", in.Name, err)}
	}
	if item.Metadata == nil {
		item.Metadata = map[string]string{}
	}
	metadata, err := json.Marshal(item.Metadata)
	if err != nil {
		return err
	}
	_, err = a.db.Exec(`UPDATE tasks SET metadata = ?, metadata_synced_at = ? WHERE id = ?`,
		string(metadata), time.Now().Unix(), taskID)
	return err
}

func errText(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

// syncTaskHandler refreshes one task's metadata (POST /api/tasks/{id}/sync).
func (a *App) syncTaskHandler(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	if err := a.syncTask(r.Context(), id); err != nil {
		writeErr(w, err)
		return
	}
	t, err := a.getTask(id)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, t)
}

// syncProject refreshes the metadata of all referencing tasks of a project
// (POST /api/projects/{id}/sync). Failures are listed; the others are still updated.
func (a *App) syncProject(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	in, err := a.projectIntegration(a.db, id)
	if err != nil {
		writeErr(w, err)
		return
	}
	if in == nil {
		writeErr(w, badRequest("this project has no integration in the configuration"))
		return
	}
	// Tasks without a reference first get the one in their name ("MYC-111: …"), then everything is fetched.
	inferred, err := a.inferMissingReferences(id)
	if err != nil {
		writeErr(w, err)
		return
	}
	rows, err := a.db.Query(`SELECT id, name FROM tasks WHERE project_id = ? AND reference <> '' ORDER BY name`, id)
	if err != nil {
		writeErr(w, err)
		return
	}
	type task struct {
		ID   int64
		Name string
	}
	var tasks []task
	for rows.Next() {
		var t task
		if err := rows.Scan(&t.ID, &t.Name); err != nil {
			rows.Close()
			writeErr(w, err)
			return
		}
		tasks = append(tasks, t)
	}
	rows.Close()

	type failure struct {
		TaskID int64  `json:"task_id"`
		Task   string `json:"task"`
		Error  string `json:"error"`
	}
	result := struct {
		Synced   int       `json:"synced"`
		Inferred int       `json:"inferred"` // references taken from task names
		Failed   []failure `json:"failed"`
	}{Inferred: inferred, Failed: []failure{}}
	for _, t := range tasks {
		if err := a.syncTask(r.Context(), t.ID); err != nil {
			result.Failed = append(result.Failed, failure{t.ID, t.Name, err.Error()})
			continue
		}
		result.Synced++
	}
	writeJSON(w, http.StatusOK, result)
}

// listIntegrations shows what is configured (GET /api/integrations).
func (a *App) listIntegrations(w http.ResponseWriter, r *http.Request) {
	m := a.integrationsOrEmpty()
	type instance struct {
		Name           string `json:"name"`
		Type           string `json:"type"`
		ReferenceLabel string `json:"reference_label"`
	}
	out := struct {
		Types     []string              `json:"types"`
		Instances []instance            `json:"instances"`
		Projects  []integration.Binding `json:"projects"`
	}{Types: integration.Types(), Instances: []instance{}, Projects: m.Bindings()}
	if out.Projects == nil {
		out.Projects = []integration.Binding{}
	}
	for _, in := range m.Instances() {
		out.Instances = append(out.Instances, instance{in.Name, in.Type, in.ReferenceLabel()})
	}
	writeJSON(w, http.StatusOK, out)
}

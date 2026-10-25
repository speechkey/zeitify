package main

import (
	"database/sql"
	"encoding/csv"
	"fmt"
	"io"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
)

var csvColumns = []string{
	"type", "date", "unix_start", "unix_end", "day", "start", "end", "category", "project", "task",
	"subtask", "amount", "amount_decimal", "rate", "sum", "rounding_minutes", "rounding_method", "note",
}

var importPalette = []string{
	"#e6194b", "#3cb44b", "#4363d8", "#f58231", "#911eb4", "#46a5a5",
	"#f032e6", "#9a6324", "#808000", "#000075", "#d4a017", "#2f4f4f",
}

// nextColor picks the palette color used by the fewest projects, so imported projects stay distinguishable.
func nextColor(q queryer) (string, error) {
	used := map[string]int{}
	rows, err := q.Query(`SELECT LOWER(color), COUNT(*) FROM projects GROUP BY LOWER(color)`)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	for rows.Next() {
		var c string
		var n int
		if err := rows.Scan(&c, &n); err != nil {
			return "", err
		}
		used[c] = n
	}
	best := importPalette[0]
	for _, c := range importPalette {
		if used[c] < used[best] {
			best = c
		}
	}
	return best, rows.Err()
}

type ImportResult struct {
	Imported          int `json:"imported"`
	Skipped           int `json:"skipped"` // duplicates
	CategoriesCreated int `json:"categories_created"`
	ProjectsCreated   int `json:"projects_created"`
	TasksCreated      int `json:"tasks_created"`
	// Tasks of projects with an integration that got a reference from their name ("MYC-111: …").
	ReferencesInferred int      `json:"references_inferred"`
	Errors             []string `json:"errors"`

	projects map[int64]bool // projects the import touched
}

// importCSV accepts the semicolon-separated export format (see csvColumns), either as the raw
// request body or as a multipart "file" field. Columns are matched by header name.
func (a *App) importCSV(w http.ResponseWriter, r *http.Request) {
	var src io.Reader = r.Body
	if strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/") {
		f, _, err := r.FormFile("file")
		if err != nil {
			writeErr(w, badRequest("missing file"))
			return
		}
		defer f.Close()
		src = f
	}
	tx, err := a.db.Begin()
	if err != nil {
		writeErr(w, err)
		return
	}
	defer tx.Rollback()
	res, err := importRows(tx, src, location(r))
	if err != nil {
		writeErr(w, err)
		return
	}
	if err := tx.Commit(); err != nil {
		writeErr(w, err)
		return
	}
	for projectID := range res.projects {
		n, err := a.inferMissingReferences(projectID)
		if err != nil {
			writeErr(w, err)
			return
		}
		res.ReferencesInferred += n
	}
	writeJSON(w, http.StatusOK, res)
}

type importer struct {
	tx         *sql.Tx
	loc        *time.Location
	res        *ImportResult
	categories map[string]int64
	projects   map[string]int64
	tasks      map[string]int64
}

func importRows(tx *sql.Tx, src io.Reader, loc *time.Location) (*ImportResult, error) {
	cr := csv.NewReader(src)
	cr.Comma = ';'
	cr.LazyQuotes = true
	cr.FieldsPerRecord = -1
	records, err := cr.ReadAll()
	if err != nil {
		return nil, badRequest("cannot parse CSV: " + err.Error())
	}
	res := &ImportResult{Errors: []string{}, projects: map[int64]bool{}}
	if len(records) == 0 {
		return res, nil
	}

	// Map column name -> index. Fall back to the documented order if there is no header row.
	idx := map[string]int{}
	first := records[0]
	if len(first) > 0 {
		first[0] = strings.TrimPrefix(first[0], "\ufeff")
	}
	for i, h := range first {
		idx[strings.ToLower(strings.TrimSpace(h))] = i
	}
	_, hasProject := idx["project"]
	_, hasStart := idx["unix_start"]
	if hasProject || hasStart {
		records = records[1:]
	} else {
		idx = map[string]int{}
		for i, c := range csvColumns {
			idx[c] = i
		}
	}

	im := &importer{tx: tx, loc: loc, res: res,
		categories: map[string]int64{}, projects: map[string]int64{}, tasks: map[string]int64{}}
	for n, rec := range records {
		get := func(col string) string {
			if i, ok := idx[col]; ok && i < len(rec) {
				return strings.TrimSpace(rec[i])
			}
			return ""
		}
		if len(rec) == 1 && strings.TrimSpace(rec[0]) == "" {
			continue
		}
		if err := im.row(get); err != nil {
			res.Errors = append(res.Errors, fmt.Sprintf("row %d: %v", n+2, err))
		}
	}
	return res, nil
}

func (im *importer) row(get func(string) string) error {
	project := get("project")
	if project == "" {
		return fmt.Errorf("project is empty")
	}
	task := get("task")
	if sub := get("subtask"); sub != "" {
		if task == "" {
			task = sub
		} else {
			task += " / " + sub
		}
	}
	if task == "" {
		task = project
	}

	start, err := im.parseTime(get("unix_start"), get("date"), get("start"))
	if err != nil {
		return fmt.Errorf("start: %w", err)
	}
	end, err := im.parseTime(get("unix_end"), get("date"), get("end"))
	if err != nil {
		end = start
	}
	if end < start { // e.g. an entry crossing midnight given only as date + times
		end += 24 * 3600
	}
	minutes, ok := parseAmount(get("amount_decimal"), get("amount"))
	if !ok {
		minutes = (end - start + 30) / 60
	}

	catID, err := im.category(get("category"))
	if err != nil {
		return err
	}
	projID, err := im.project(project, catID)
	if err != nil {
		return err
	}
	taskID, err := im.task(projID, task, get("rate"), get("rounding_minutes"), get("rounding_method"))
	if err != nil {
		return err
	}

	var dup int
	if err := im.tx.QueryRow(`SELECT COUNT(*) FROM time_entries WHERE task_id = ? AND start_at = ? AND end_at = ?`,
		taskID, start, end).Scan(&dup); err != nil {
		return err
	}
	if dup > 0 {
		im.res.Skipped++
		return nil
	}
	if _, err := im.tx.Exec(`INSERT INTO time_entries (task_id, start_at, end_at, duration, note) VALUES (?, ?, ?, ?, ?)`,
		taskID, start, end, minutes, get("note")); err != nil {
		return err
	}
	im.res.Imported++
	return nil
}

func (im *importer) category(name string) (*int64, error) {
	if name == "" {
		return nil, nil
	}
	key := strings.ToLower(name)
	if id, ok := im.categories[key]; ok {
		return &id, nil
	}
	var id int64
	err := im.tx.QueryRow(`SELECT id FROM categories WHERE name = ? COLLATE NOCASE LIMIT 1`, name).Scan(&id)
	if err == sql.ErrNoRows {
		res, err := im.tx.Exec(`INSERT INTO categories (name) VALUES (?)`, name)
		if err != nil {
			return nil, err
		}
		id, _ = res.LastInsertId()
		im.res.CategoriesCreated++
	} else if err != nil {
		return nil, err
	}
	im.categories[key] = id
	return &id, nil
}

func (im *importer) project(name string, catID *int64) (int64, error) {
	key := fmt.Sprintf("%v|%s", ptrVal(catID), strings.ToLower(name))
	if id, ok := im.projects[key]; ok {
		return id, nil
	}
	var id int64
	err := im.tx.QueryRow(`SELECT id FROM projects WHERE name = ? COLLATE NOCASE AND category_id IS ? LIMIT 1`,
		name, catID).Scan(&id)
	if err == sql.ErrNoRows {
		color, err := nextColor(im.tx)
		if err != nil {
			return 0, err
		}
		res, err := im.tx.Exec(`INSERT INTO projects (name, category_id, color, tracking_mode) VALUES (?, ?, ?, 'slot')`,
			name, catID, color)
		if err != nil {
			return 0, err
		}
		id, _ = res.LastInsertId()
		im.res.ProjectsCreated++
	} else if err != nil {
		return 0, err
	}
	im.projects[key] = id
	im.res.projects[id] = true
	return id, nil
}

func (im *importer) task(projectID int64, name, rate, roundMin, roundMethod string) (int64, error) {
	key := fmt.Sprintf("%d|%s", projectID, strings.ToLower(name))
	if id, ok := im.tasks[key]; ok {
		return id, nil
	}
	var id int64
	err := im.tx.QueryRow(`SELECT id FROM tasks WHERE project_id = ? AND name = ? COLLATE NOCASE LIMIT 1`,
		projectID, name).Scan(&id)
	if err == sql.ErrNoRows {
		var hourly *float64
		if f, err := parseFloat(rate); err == nil && f > 0 {
			hourly = &f
		}
		var rMin *int64
		if n, err := strconv.ParseInt(roundMin, 10, 64); err == nil && n > 0 {
			rMin = &n
		}
		rMethod := normalizeRounding(roundMethod)
		res, err := im.tx.Exec(`
			INSERT INTO tasks (project_id, name, hourly_rate, rounding_minutes, rounding_method, billable)
			VALUES (?, ?, ?, ?, ?, ?)`, projectID, name, hourly, rMin, rMethod, hourly != nil)
		if err != nil {
			return 0, err
		}
		id, _ = res.LastInsertId()
		im.res.TasksCreated++
	} else if err != nil {
		return 0, err
	}
	im.tasks[key] = id
	return id, nil
}

// parseTime prefers the unix timestamp (seconds or milliseconds) and falls back to date + clock time.
func (im *importer) parseTime(unix, date, clock string) (int64, error) {
	if unix != "" {
		if f, err := parseFloat(unix); err == nil {
			n := int64(f)
			if n > 1e11 { // milliseconds
				n /= 1000
			}
			return n, nil
		}
	}
	if date == "" {
		return 0, fmt.Errorf("no unix timestamp and no date")
	}
	dateLayouts := []string{"2006-01-02", "02.01.2006", "01/02/2006", "2006/01/02", "02.01.06"}
	clockLayouts := []string{"15:04", "15:04:05", "3:04 PM", "3:04PM"}
	if clock == "" {
		clock = "00:00"
	}
	for _, dl := range dateLayouts {
		for _, cl := range clockLayouts {
			if t, err := time.ParseInLocation(dl+" "+cl, date+" "+clock, im.loc); err == nil {
				return t.Unix(), nil
			}
		}
	}
	return 0, fmt.Errorf("cannot parse %q %q", date, clock)
}

// parseAmount returns minutes from a decimal hour value ("1.5" / "1,5") or a duration ("1:30", "01:30:00").
func parseAmount(decimal, amount string) (int64, bool) {
	if f, err := parseFloat(decimal); err == nil && decimal != "" {
		return int64(math.Round(f * 60)), true
	}
	if amount == "" {
		return 0, false
	}
	parts := strings.Split(amount, ":")
	if len(parts) >= 2 {
		h, err1 := strconv.ParseInt(parts[0], 10, 64)
		m, err2 := strconv.ParseInt(parts[1], 10, 64)
		if err1 == nil && err2 == nil {
			total := h*60 + m
			if len(parts) == 3 {
				if s, err := strconv.ParseInt(parts[2], 10, 64); err == nil && s >= 30 {
					total++
				}
			}
			return total, true
		}
	}
	if f, err := parseFloat(amount); err == nil {
		return int64(math.Round(f * 60)), true
	}
	return 0, false
}

func parseFloat(s string) (float64, error) {
	s = strings.TrimSpace(strings.ReplaceAll(s, ",", "."))
	return strconv.ParseFloat(s, 64)
}

func normalizeRounding(s string) *string {
	s = strings.ToLower(strings.TrimSpace(s))
	var v string
	switch {
	case s == "":
		return nil
	case strings.Contains(s, "up") || strings.Contains(s, "auf") || strings.Contains(s, "ceil"):
		v = "up"
	case strings.Contains(s, "down") || strings.Contains(s, "ab") || strings.Contains(s, "floor"):
		v = "down"
	case strings.Contains(s, "near") || strings.Contains(s, "round") || strings.Contains(s, "kaufm") || strings.Contains(s, "nächst"):
		v = "nearest"
	default:
		return nil
	}
	return &v
}

func ptrVal(p *int64) any {
	if p == nil {
		return "nil"
	}
	return *p
}

// exportCSV writes entries matching the entry filters in the import format.
func (a *App) exportCSV(w http.ResponseWriter, r *http.Request) {
	f, err := parseEntryFilter(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	loc := location(r)
	where, args := f.where()
	rows, err := a.db.Query(`
		SELECT e.start_at, e.end_at, e.duration, e.note, COALESCE(c.name, ''), p.name, t.name,
		       COALESCE(t.hourly_rate, p.hourly_rate, cu.hourly_rate), t.rounding_minutes, t.rounding_method, t.billable,
		       COALESCE(p.tracking_mode, 'slot')
		FROM time_entries e
		JOIN tasks t ON t.id = e.task_id
		JOIN projects p ON p.id = t.project_id
		LEFT JOIN categories c ON c.id = p.category_id
		LEFT JOIN customers cu ON cu.id = p.customer_id`+where+`
		ORDER BY e.start_at, e.id`, args...)
	if err != nil {
		writeErr(w, err)
		return
	}
	defer rows.Close()

	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="zeitify-%s.csv"`, time.Now().In(loc).Format("2006-01-02")))
	cw := csv.NewWriter(w)
	cw.Comma = ';'
	cw.Write(csvColumns)
	for rows.Next() {
		var start, end, dur int64
		var note, cat, proj, task, mode string
		var rate *float64
		var roundMin *int64
		var roundMethod *string
		var billable bool
		if err := rows.Scan(&start, &end, &dur, &note, &cat, &proj, &task, &rate, &roundMin, &roundMethod, &billable, &mode); err != nil {
			writeErr(w, err)
			return
		}
		st, en := time.Unix(start, 0).In(loc), time.Unix(end, 0).In(loc)
		hours := float64(dur) / 60
		rateS, sumS := "", ""
		if rate != nil {
			rateS = strconv.FormatFloat(*rate, 'f', 2, 64)
			if billable {
				sumS = strconv.FormatFloat(*rate*hours, 'f', 2, 64)
			}
		}
		startS, endS := st.Format("15:04"), en.Format("15:04")
		if mode == "cluster" {
			startS, endS = "", ""
		}
		roundMinS, roundMethodS := "", ""
		if roundMin != nil {
			roundMinS = strconv.FormatInt(*roundMin, 10)
		}
		if roundMethod != nil {
			roundMethodS = *roundMethod
		}
		cw.Write([]string{
			"time", st.Format("2006-01-02"), strconv.FormatInt(start, 10), strconv.FormatInt(end, 10),
			st.Format("Mon"), startS, endS, cat, proj, task, "",
			fmt.Sprintf("%d:%02d", dur/60, dur%60), strconv.FormatFloat(hours, 'f', 2, 64),
			rateS, sumS, roundMinS, roundMethodS, note,
		})
	}
	cw.Flush()
}

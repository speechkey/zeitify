package main

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"
)

// NoteMatch is one search result: all entries of a task that share the same note text.
type NoteMatch struct {
	Note                string  `json:"note"`
	TaskID              int64   `json:"task_id"`
	TaskName            string  `json:"task_name"`
	ProjectID           int64   `json:"project_id"`
	ProjectName         string  `json:"project_name"`
	ProjectColor        string  `json:"project_color"`
	CategoryName        *string `json:"category_name"`
	EffectivelyArchived bool    `json:"effectively_archived"`
	Count               int64   `json:"count"`         // entries in the group
	TotalMinutes        int64   `json:"total_minutes"` // their summed duration
	LastUsed            int64   `json:"last_used"`     // newest entry end (unix seconds)
	EntryIDs            []int64 `json:"entry_ids"`     // newest first, at most maxEntryIDs
}

const (
	defaultSearchLimit = 50
	maxSearchLimit     = 200
	maxEntryIDs        = 50
	minTrigramRunes    = 3 // the trigram index cannot match shorter terms
)

// search finds time entries by their note (GET /api/search?q=&include_archived=0&limit=50).
// Only notes are searched: a query matching a task, project or category name returns nothing
// here; clients search those names themselves. Every whitespace-separated word must occur in
// the note as a substring, ignoring case and diacritics ("anderung" finds "Größenänderung").
// Results are grouped by note text and task, most recently used first.
func (a *App) search(w http.ResponseWriter, r *http.Request) {
	words := strings.Fields(r.URL.Query().Get("q"))
	if len(words) == 0 {
		writeJSON(w, http.StatusOK, []NoteMatch{})
		return
	}
	limit := defaultSearchLimit
	if s := r.URL.Query().Get("limit"); s != "" {
		n, err := strconv.Atoi(s)
		if err != nil || n < 1 {
			writeErr(w, badRequest("invalid limit"))
			return
		}
		limit = min(n, maxSearchLimit)
	}
	includeArchived := r.URL.Query().Get("include_archived") == "1"

	var long, short []string
	for _, word := range words {
		if utf8.RuneCountInString(word) >= minTrigramRunes {
			long = append(long, word)
		} else {
			short = append(short, word)
		}
	}

	var where []string
	var args []any
	from := `time_entries e`
	if len(long) > 0 {
		// Each word becomes a quoted FTS5 phrase (quotes doubled), so operators in the query are literal.
		phrases := make([]string, len(long))
		for i, word := range long {
			phrases[i] = `"` + strings.ReplaceAll(word, `"`, `""`) + `"`
		}
		from = `entry_notes_fts f JOIN time_entries e ON e.id = f.rowid`
		where = append(where, `entry_notes_fts MATCH ?`)
		args = append(args, strings.Join(phrases, " AND "))
	}
	for _, word := range short {
		// Too short for the trigram index; LIKE folds ASCII case only.
		where = append(where, `e.note LIKE ? ESCAPE '\'`)
		args = append(args, "%"+escapeLike(word)+"%")
	}
	where = append(where, `e.note <> ''`)
	if !includeArchived {
		where = append(where, `t.archived = 0 AND p.archived = 0 AND COALESCE(c.archived, 0) = 0`)
	}
	args = append(args, limit)

	rows, err := a.db.Query(`
		SELECT e.note, t.id, t.name, p.id, p.name, p.color, c.name,
		       MAX(t.archived OR p.archived OR COALESCE(c.archived, 0)),
		       COUNT(*), SUM(e.duration), MAX(e.end_at),
		       json_group_array(e.id ORDER BY e.end_at DESC, e.id DESC)
		FROM `+from+`
		JOIN tasks t ON t.id = e.task_id
		JOIN projects p ON p.id = t.project_id
		LEFT JOIN categories c ON c.id = p.category_id
		WHERE `+strings.Join(where, " AND ")+`
		GROUP BY e.note, t.id
		ORDER BY MAX(e.end_at) DESC
		LIMIT ?`, args...)
	if err != nil {
		writeErr(w, err)
		return
	}
	defer rows.Close()
	out := []NoteMatch{}
	for rows.Next() {
		var m NoteMatch
		var ids string
		if err := rows.Scan(&m.Note, &m.TaskID, &m.TaskName, &m.ProjectID, &m.ProjectName, &m.ProjectColor,
			&m.CategoryName, &m.EffectivelyArchived, &m.Count, &m.TotalMinutes, &m.LastUsed, &ids); err != nil {
			writeErr(w, err)
			return
		}
		if err := json.Unmarshal([]byte(ids), &m.EntryIDs); err != nil {
			writeErr(w, err)
			return
		}
		if len(m.EntryIDs) > maxEntryIDs {
			m.EntryIDs = m.EntryIDs[:maxEntryIDs]
		}
		out = append(out, m)
	}
	if err := rows.Err(); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func escapeLike(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}

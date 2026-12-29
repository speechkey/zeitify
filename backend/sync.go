package main

import (
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"strings"
)

/*
 * Support for offline clients (migration 9, README "Offline"). The browser queues changes made
 * while the server is unreachable and sends them later, so the API makes them safe to replay:
 *
 *   - Updates and deletes may carry the version they are based on ("version" in the body, or
 *     ?version= for DELETE). When the row has changed since, nothing is written and the reply is
 *     409 with the current row ({"error", "conflict": true, "current": …}). Version 0 (or none)
 *     skips the check, so older clients keep working.
 *   - Creates may carry a "client_id". A create repeated with the same client_id (the reply to
 *     the first one got lost) returns the row created the first time instead of a duplicate.
 */

// errConflict reports an update or delete based on an outdated version.
var errConflict = errors.New("changed elsewhere since you loaded it")

// versionCond is appended to the WHERE clause of versioned updates and deletes; its two
// arguments are the base version (0 = no check).
const versionCond = ` AND (? = 0 OR version = ?)`

// checkVersioned interprets the result of a versioned update or delete: no affected row means
// the row is gone (sql.ErrNoRows → 404) or has a newer version (errConflict → 409).
func checkVersioned(q queryer, table string, id int64, res sql.Result, err error) error {
	if err := checkAffected(res, err); !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	var n int
	if err := q.QueryRow(`SELECT COUNT(*) FROM `+table+` WHERE id = ?`, id).Scan(&n); err != nil {
		return err
	}
	if n == 0 {
		return sql.ErrNoRows
	}
	return errConflict
}

// queryVersion reads the base version of a DELETE (?version=N; 0 when absent).
func queryVersion(r *http.Request) (int64, error) {
	s := r.URL.Query().Get("version")
	if s == "" {
		return 0, nil
	}
	v, err := strconv.ParseInt(s, 10, 64)
	if err != nil || v < 0 {
		return 0, badRequest("invalid version")
	}
	return v, nil
}

// normClientID trims a create's client_id; "" means none (stored as NULL).
func normClientID(s *string) *string {
	s = emptyToNil(s)
	if s != nil && len(*s) > 100 {
		t := (*s)[:100]
		s = &t
	}
	return s
}

// createdBefore returns the id of the row created earlier with this client_id, or 0.
func createdBefore(q queryer, table string, clientID *string) (int64, error) {
	if clientID == nil {
		return 0, nil
	}
	var id int64
	err := q.QueryRow(`SELECT id FROM `+table+` WHERE client_id = ?`, *clientID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	return id, err
}

// isUniqueClientID tells whether an insert failed because another request with the same
// client_id was faster.
func isUniqueClientID(err error) bool {
	return err != nil && strings.Contains(err.Error(), "UNIQUE constraint failed") && strings.Contains(err.Error(), "client_id")
}

// writeChangeErr writes the error of an update or delete; a conflict includes the current row,
// loaded with `current`, so the client can show both versions.
func writeChangeErr(w http.ResponseWriter, err error, current func() (any, error)) {
	if !errors.Is(err, errConflict) {
		writeErr(w, err)
		return
	}
	row, cerr := current()
	if cerr != nil {
		writeErr(w, cerr)
		return
	}
	writeJSON(w, http.StatusConflict, map[string]any{"error": errConflict.Error(), "conflict": true, "current": row})
}

// answerReplayedCreate answers a create repeated with a known client_id with the row created
// the first time (200). It reports whether it answered.
func answerReplayedCreate(w http.ResponseWriter, q queryer, table string, clientID *string, get func(int64) (any, error)) bool {
	id, err := createdBefore(q, table, clientID)
	if err == nil && id == 0 {
		return false
	}
	var row any
	if err == nil {
		row, err = get(id)
	}
	if err != nil {
		writeErr(w, err)
		return true
	}
	writeJSON(w, http.StatusOK, row)
	return true
}

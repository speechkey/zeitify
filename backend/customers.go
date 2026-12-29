package main

import (
	_ "embed"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"
)

//go:embed templates/default_timesheet.html
var defaultTimesheetTemplate string

//go:embed templates/default_invoice.html
var defaultInvoiceTemplate string

// Customer owns the HTML templates used to render timesheets and invoices for its projects'
// time entries. An empty template means "use the built-in default".
type Customer struct {
	ID                int64  `json:"id"`
	Name              string `json:"name"`
	TimesheetTemplate string `json:"timesheet_template"`
	InvoiceTemplate   string `json:"invoice_template"`
	// Invoice numbering: format with {n}/{nn}/{nnn}… (counter) and {yyyy}/{yy}/{mm} (invoice
	// date), and the counter of the next invoice.
	InvoiceNumberFormat string `json:"invoice_number_format"`
	NextInvoiceNumber   int64  `json:"next_invoice_number"`
	// Used when neither the project nor the task has a rate; nil means none.
	HourlyRate *float64 `json:"hourly_rate"`

	ProjectCount int64 `json:"project_count"` // computed, read-only

	// Offline sync (sync.go): the row's version, sent back with updates; a create's client id.
	Version  int64   `json:"version"`
	ClientID *string `json:"client_id,omitempty"`
}

const customerSelect = `
	SELECT c.id, c.name, c.timesheet_template, c.invoice_template, c.invoice_number_format, c.next_invoice_number,
	       c.hourly_rate, (SELECT COUNT(*) FROM projects p WHERE p.customer_id = c.id), c.version
	FROM customers c`

func scanCustomer(s interface{ Scan(...any) error }) (Customer, error) {
	var c Customer
	err := s.Scan(&c.ID, &c.Name, &c.TimesheetTemplate, &c.InvoiceTemplate, &c.InvoiceNumberFormat,
		&c.NextInvoiceNumber, &c.HourlyRate, &c.ProjectCount, &c.Version)
	return c, err
}

func (a *App) getCustomer(id int64) (any, error) {
	return scanCustomer(a.db.QueryRow(customerSelect+` WHERE c.id = ?`, id))
}

func (a *App) listCustomers(w http.ResponseWriter, r *http.Request) {
	rows, err := a.db.Query(customerSelect + ` ORDER BY c.name COLLATE NOCASE`)
	if err != nil {
		writeErr(w, err)
		return
	}
	defer rows.Close()
	out := []Customer{}
	for rows.Next() {
		c, err := scanCustomer(rows)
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

func decodeCustomer(r *http.Request) (Customer, error) {
	var c Customer
	if err := readJSON(r, &c); err != nil {
		return c, err
	}
	c.Name = strings.TrimSpace(c.Name)
	if c.Name == "" {
		return c, badRequest("name is required")
	}
	c.InvoiceNumberFormat = strings.TrimSpace(c.InvoiceNumberFormat)
	if c.InvoiceNumberFormat == "" {
		c.InvoiceNumberFormat = "{yyyy}-{nnn}"
	}
	if !counterToken.MatchString(c.InvoiceNumberFormat) {
		return c, badRequest("invoice number format needs a counter placeholder: {n}, {nn}, {nnn} …")
	}
	if c.NextInvoiceNumber == 0 {
		c.NextInvoiceNumber = 1
	}
	if c.NextInvoiceNumber < 1 {
		return c, badRequest("next invoice number must be 1 or more")
	}
	if err := nonNegative("hourly_rate", c.HourlyRate); err != nil {
		return c, err
	}
	c.ClientID = normClientID(c.ClientID)
	// Reject templates that don't parse, so mistakes show up when saving, not when rendering.
	for label, tmpl := range map[string]string{"timesheet": c.TimesheetTemplate, "invoice": c.InvoiceTemplate} {
		if _, err := parseTemplate(tmpl, ""); err != nil {
			return c, badRequest(label + " template: " + err.Error())
		}
	}
	return c, nil
}

func (a *App) createCustomer(w http.ResponseWriter, r *http.Request) {
	c, err := decodeCustomer(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	if answerReplayedCreate(w, a.db, "customers", c.ClientID, a.getCustomer) {
		return
	}
	res, err := a.db.Exec(`
		INSERT INTO customers (name, timesheet_template, invoice_template, invoice_number_format, next_invoice_number,
		                       hourly_rate, client_id)
		VALUES (?, ?, ?, ?, ?, ?, ?)`,
		c.Name, c.TimesheetTemplate, c.InvoiceTemplate, c.InvoiceNumberFormat, c.NextInvoiceNumber, c.HourlyRate, c.ClientID)
	if isUniqueClientID(err) && answerReplayedCreate(w, a.db, "customers", c.ClientID, a.getCustomer) {
		return
	}
	if err != nil {
		writeErr(w, err)
		return
	}
	id, _ := res.LastInsertId()
	out, err := a.getCustomer(id)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, out)
}

func (a *App) updateCustomer(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	c, err := decodeCustomer(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	res, err := a.db.Exec(`
		UPDATE customers SET name = ?, timesheet_template = ?, invoice_template = ?, invoice_number_format = ?,
		       next_invoice_number = ?, hourly_rate = ?
		WHERE id = ?`+versionCond,
		c.Name, c.TimesheetTemplate, c.InvoiceTemplate, c.InvoiceNumberFormat, c.NextInvoiceNumber, c.HourlyRate, id, c.Version, c.Version)
	if err := checkVersioned(a.db, "customers", id, res, err); err != nil {
		writeChangeErr(w, err, func() (any, error) { return a.getCustomer(id) })
		return
	}
	out, err := a.getCustomer(id)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// deleteCustomer removes the customer; its projects stay and lose the assignment.
func (a *App) deleteCustomer(w http.ResponseWriter, r *http.Request) {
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
	tx, err := a.db.Begin()
	if err != nil {
		writeErr(w, err)
		return
	}
	defer tx.Rollback()
	res, err := tx.Exec(`DELETE FROM customers WHERE id = ?`+versionCond, id, version, version)
	if err := checkVersioned(tx, "customers", id, res, err); err != nil {
		tx.Rollback() // getCustomer needs the (only) connection
		writeChangeErr(w, err, func() (any, error) { return a.getCustomer(id) })
		return
	}
	if _, err := tx.Exec(`UPDATE projects SET customer_id = NULL WHERE customer_id = ?`, id); err != nil {
		writeErr(w, err)
		return
	}
	if err := tx.Commit(); err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// defaultTemplates returns the built-in templates (GET /api/customers/default-templates), so
// the UI can start new customers from them and offer "reset to default".
func (a *App) defaultTemplates(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{
		"timesheet_template": defaultTimesheetTemplate,
		"invoice_template":   defaultInvoiceTemplate,
	})
}

// checkCustomer validates a project's customer_id (there is no foreign key, see migration 5).
func checkCustomer(q queryer, id *int64) error {
	if id == nil {
		return nil
	}
	var n int
	if err := q.QueryRow(`SELECT COUNT(*) FROM customers WHERE id = ?`, *id).Scan(&n); err != nil {
		return err
	}
	if n == 0 {
		return badRequest("customer does not exist")
	}
	return nil
}

// counterToken matches the counter placeholder of an invoice number format: {n}, {nn}, {nnn} …
var counterToken = regexp.MustCompile(`\{(n+)\}`)

// formatInvoiceNumber fills an invoice number format: {n} the counter, {nn}/{nnn}/… the counter
// zero-padded to that width, {yyyy}/{yy}/{mm} the invoice date's year and month.
func formatInvoiceNumber(format string, counter int64, date time.Time) string {
	out := counterToken.ReplaceAllStringFunc(format, func(tok string) string {
		return fmt.Sprintf("%0*d", len(tok)-2, counter)
	})
	return strings.NewReplacer(
		"{yyyy}", date.Format("2006"),
		"{yy}", date.Format("06"),
		"{mm}", date.Format("01"),
	).Replace(out)
}

// nextInvoiceNumber suggests the number of the customer's next invoice
// (GET /api/customers/{id}/next-invoice-number?date=YYYY-MM-DD, default today).
func (a *App) nextInvoiceNumber(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	loc := location(r)
	date, err := parseDocDate(r.URL.Query().Get("date"), time.Now().In(loc), loc)
	if err != nil {
		writeErr(w, err)
		return
	}
	var format string
	var counter int64
	if err := a.db.QueryRow(`SELECT invoice_number_format, next_invoice_number FROM customers WHERE id = ?`, id).
		Scan(&format, &counter); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"number": formatInvoiceNumber(format, counter, date), "counter": counter})
}

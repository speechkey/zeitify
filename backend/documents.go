package main

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/cbroglie/mustache"
)

// Documents: a timesheet or an invoice rendered from selected time entries with the customer's
// Mustache template (POST /api/documents/{kind}). Nothing is stored. The placeholders are
// documented in the README ("Timesheets and invoices") and in the customer form.

const maxDocumentEntries = 5000

type documentRequest struct {
	EntryIDs []int64 `json:"entry_ids"`
	Invoice  struct {
		Number  string  `json:"number"`
		Date    string  `json:"date"`     // YYYY-MM-DD, default today
		DueDate string  `json:"due_date"` // YYYY-MM-DD, default date + 14 days
		TaxRate float64 `json:"tax_rate"` // percent, e.g. 19
		// The customer counter this invoice used (from the suggested number); after rendering,
		// the customer's next number moves past it. 0 = the number was entered by hand.
		Counter int64 `json:"counter"`
	} `json:"invoice"`
}

// docEntry is a selected entry with what rendering needs.
type docEntry struct {
	start, end    int64
	minutes       int64
	note          string
	task, project string
	category      string
	cluster       bool
	billable      bool
	rate          *float64
	customerID    *int64
	customerName  string
	reference     string            // the task's integration reference, e.g. a Jira key
	metadata      map[string]string // fetched for the reference
	account       string            // the task's customer account
}

func parseTemplate(tmpl, fallback string) (*mustache.Template, error) {
	if strings.TrimSpace(tmpl) == "" {
		tmpl = fallback
	}
	return mustache.ParseString(tmpl)
}

func (a *App) renderDocument(w http.ResponseWriter, r *http.Request) {
	kind := r.PathValue("kind")
	if kind != "timesheet" && kind != "invoice" {
		writeErr(w, badRequest("kind must be timesheet or invoice"))
		return
	}
	var req documentRequest
	if err := readJSON(r, &req); err != nil {
		writeErr(w, err)
		return
	}
	ids := uniqueIDs(req.EntryIDs)
	if len(ids) == 0 {
		writeErr(w, badRequest("select at least one time entry"))
		return
	}
	if len(ids) > maxDocumentEntries {
		writeErr(w, badRequest(fmt.Sprintf("at most %d entries per document", maxDocumentEntries)))
		return
	}
	loc := location(r)

	entries, err := a.documentEntries(ids)
	if err != nil {
		writeErr(w, err)
		return
	}
	if len(entries) != len(ids) {
		writeErr(w, badRequest(fmt.Sprintf("%d of the selected time entries no longer exist; reload and select again", len(ids)-len(entries))))
		return
	}
	customerID, err := singleCustomer(entries)
	if err != nil {
		writeErr(w, err)
		return
	}

	var c Customer
	if err := a.db.QueryRow(`SELECT id, name, timesheet_template, invoice_template FROM customers WHERE id = ?`, customerID).
		Scan(&c.ID, &c.Name, &c.TimesheetTemplate, &c.InvoiceTemplate); err != nil {
		writeErr(w, err)
		return
	}
	source, fallback := c.TimesheetTemplate, defaultTimesheetTemplate
	if kind == "invoice" {
		source, fallback = c.InvoiceTemplate, defaultInvoiceTemplate
	}
	tmpl, err := parseTemplate(source, fallback)
	if err != nil {
		writeErr(w, badRequest(kind+" template of "+c.Name+": "+err.Error()))
		return
	}

	data, err := documentData(c, entries, req, time.Now().In(loc), loc)
	if err != nil {
		writeErr(w, err)
		return
	}
	html, err := tmpl.Render(data)
	if err != nil {
		writeErr(w, badRequest(kind+" template of "+c.Name+": "+err.Error()))
		return
	}
	if kind == "invoice" && req.Invoice.Counter > 0 {
		if _, err := a.db.Exec(`UPDATE customers SET next_invoice_number = MAX(next_invoice_number, ?) WHERE id = ?`,
			req.Invoice.Counter+1, c.ID); err != nil {
			writeErr(w, err)
			return
		}
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	fmt.Fprint(w, html)
}

func uniqueIDs(ids []int64) []int64 {
	seen := map[int64]bool{}
	out := []int64{}
	for _, id := range ids {
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}

func (a *App) documentEntries(ids []int64) ([]docEntry, error) {
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	rows, err := a.db.Query(`
		SELECT e.start_at, e.end_at, e.duration, e.note, t.name, p.name, COALESCE(c.name, ''),
		       COALESCE(p.tracking_mode, 'slot') = 'cluster', t.billable,
		       -- Documents bill the project's hourly rate; a task's own rate only when the project has
		       -- none, and the customer's when neither has one.
		       COALESCE(p.hourly_rate, t.hourly_rate, cu.hourly_rate),
		       p.customer_id, COALESCE(cu.name, ''), t.reference, t.metadata, t.customer_account
		FROM time_entries e
		JOIN tasks t ON t.id = e.task_id
		JOIN projects p ON p.id = t.project_id
		LEFT JOIN categories c ON c.id = p.category_id
		LEFT JOIN customers cu ON cu.id = p.customer_id
		WHERE e.id IN (?`+strings.Repeat(", ?", len(ids)-1)+`)
		ORDER BY e.start_at, e.id`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []docEntry
	for rows.Next() {
		var d docEntry
		var metadata string
		if err := rows.Scan(&d.start, &d.end, &d.minutes, &d.note, &d.task, &d.project, &d.category,
			&d.cluster, &d.billable, &d.rate, &d.customerID, &d.customerName, &d.reference, &metadata, &d.account); err != nil {
			return nil, err
		}
		d.metadata = map[string]string{}
		if err := json.Unmarshal([]byte(metadata), &d.metadata); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// singleCustomer returns the one customer all entries belong to, or explains why there isn't one.
func singleCustomer(entries []docEntry) (int64, error) {
	customers := map[int64]string{}
	var without []string
	for _, e := range entries {
		if e.customerID == nil {
			if !contains(without, e.project) {
				without = append(without, e.project)
			}
			continue
		}
		customers[*e.customerID] = e.customerName
	}
	if len(without) > 0 {
		return 0, badRequest("these projects have no customer: " + strings.Join(without, ", ") + ". Assign one in the project's settings.")
	}
	if len(customers) > 1 {
		var names []string
		for _, n := range customers {
			names = append(names, n)
		}
		sort.Strings(names)
		return 0, badRequest("the selected entries belong to several customers (" + strings.Join(names, ", ") + "); select entries of one customer")
	}
	for id := range customers {
		return id, nil
	}
	return 0, badRequest("select at least one time entry")
}

func contains(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}

// Formatting used in templates: dates dd.mm.yyyy, durations h:mm, hours and money with two decimals.
const docDate = "02.01.2006"

func fmtDuration(minutes int64) string { return fmt.Sprintf("%d:%02d", minutes/60, minutes%60) }
func fmtHours(minutes int64) string    { return fmt.Sprintf("%.2f", hours(minutes)) }
func fmtMoney(v float64) string        { return fmt.Sprintf("%.2f", v) }
func round2(v float64) float64         { return math.Round(v*100) / 100 }

// hours as shown on documents (two decimals). Amounts are computed from these rounded hours, so
// "hours × rate = amount" always checks out on paper.
func hours(minutes int64) float64 { return round2(float64(minutes) / 60) }

// splitHours rounds parts of a total to two decimals so that they add up to hours(total). Rounding
// each part alone can miss it by a few hundredths; here the parts with the largest remainders are
// rounded up (the first ones on a tie) and the others down.
func splitHours(parts []int64) []float64 {
	var total, sum int64
	cents := make([]int64, len(parts))
	order := make([]int, len(parts))
	for i, m := range parts {
		cents[i], order[i] = m*100/60, i
		total += m
		sum += cents[i]
	}
	sort.SliceStable(order, func(a, b int) bool { return parts[order[a]]*100%60 > parts[order[b]]*100%60 })
	missing := int64(math.Round(hours(total)*100)) - sum
	out := make([]float64, len(parts))
	for n, i := range order {
		if int64(n) < missing {
			cents[i]++
		}
		out[i] = float64(cents[i]) / 100
	}
	return out
}

// deNumber turns "11601.70" into the German "11.601,70" (thousands ".", decimals ",").
func deNumber(s string) string {
	if s == "" {
		return ""
	}
	sign := ""
	if strings.HasPrefix(s, "-") {
		sign, s = "-", s[1:]
	}
	whole, frac, hasFrac := strings.Cut(s, ".")
	var b strings.Builder
	for i, r := range whole {
		if i > 0 && (len(whole)-i)%3 == 0 {
			b.WriteByte('.')
		}
		b.WriteRune(r)
	}
	if hasFrac {
		return sign + b.String() + "," + frac
	}
	return sign + b.String()
}

// withDE adds m["de"] with German-formatted copies of the given numeric fields, for templates
// written in German ({{de.amount}}, {{totals.de.gross}}).
func withDE(m map[string]any, keys ...string) map[string]any {
	de := map[string]any{}
	for _, k := range keys {
		if v, ok := m[k].(string); ok {
			de[k] = deNumber(v)
		}
	}
	m["de"] = de
	return m
}

var germanWeekdays = [...]string{"Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"}

var germanMonths = [...]string{"Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"}

// issueKeyRe finds ticket keys such as "BWEBMK-6775" or "INT-6".
var issueKeyRe = regexp.MustCompile(`\b([A-Z][A-Z0-9]+-\d+)\b`)

// issue splits "BWEBMK-6775: WSDL anpassen" into key and summary, looking at the note first,
// then the task name. Without a key, the summary is the note (or the task name).
func issue(note, task string) (key, summary string) {
	for i, text := range []string{note, task} {
		loc := issueKeyRe.FindStringSubmatchIndex(text)
		if loc == nil {
			continue
		}
		key = text[loc[2]:loc[3]]
		summary = strings.TrimSpace(strings.TrimLeft(text[loc[1]:], ":–- "))
		if summary == "" {
			summary = strings.TrimSpace(text[:loc[0]])
		}
		if summary == "" { // only a key here: describe it with the other text
			summary = []string{task, note}[i]
		}
		return key, summary
	}
	if strings.TrimSpace(note) != "" {
		return "", note
	}
	return "", task
}

func parseDocDate(s string, fallback time.Time, loc *time.Location) (time.Time, error) {
	if s == "" {
		return fallback, nil
	}
	t, err := time.ParseInLocation("2006-01-02", s, loc)
	if err != nil {
		return t, badRequest("dates must be YYYY-MM-DD")
	}
	return t, nil
}

// documentData builds the template context. Every value is a string, bool or list, so templates
// only display; the arithmetic (rates × hours, totals, VAT) happens here.
func documentData(c Customer, entries []docEntry, req documentRequest, now time.Time, loc *time.Location) (map[string]any, error) {
	type line struct {
		project, task string
		rate          *float64
		billable      bool
		minutes       int64
	}
	var (
		list       []map[string]any
		days       []map[string]any
		dayIndex   = map[string]int{}
		lines      []*line
		lineIndex  = map[string]*line{}
		projects   []map[string]any
		projectMin = map[string]int64{}
		projectAmt = map[string]float64{}
		accountMin = map[string]int64{}
		accountAmt = map[string]float64{}
		total      int64
	)
	for _, e := range entries {
		start := time.Unix(e.start, 0).In(loc)
		end := time.Unix(e.end, 0).In(loc)
		amount := 0.0
		// Selecting entries for a document is the decision to bill them: every entry with a rate is
		// charged. The task's billable flag is passed to templates but doesn't filter.
		if e.rate != nil {
			amount = round2(hours(e.minutes) * *e.rate)
		}
		issueKey, issueSummary := issue(e.note, e.task)
		// A task reference (e.g. a Jira issue) wins over keys parsed from the text; its fetched
		// summary is the issue summary when there is one.
		if e.reference != "" {
			issueKey = e.reference
			if s := e.metadata["summary"]; s != "" {
				issueSummary = s
			}
		}
		item := map[string]any{
			"date":             start.Format(docDate),
			"date_short":       start.Format("02.01.06"),
			"iso_date":         start.Format("2006-01-02"),
			"weekday":          start.Format("Monday"),
			"weekday_de":       germanWeekdays[start.Weekday()],
			"weekday_de_short": germanWeekdays[start.Weekday()][:2],
			"issue_key":        issueKey,
			"issue_summary":    issueSummary,
			"reference":        e.reference,
			"meta":             e.metadata,
			"customer_account": e.account,
			"start":            "",
			"end":              "",
			"duration":         fmtDuration(e.minutes),
			"hours":            fmtHours(e.minutes),
			"project":          e.project,
			"category":         e.category,
			"task":             e.task,
			"note":             e.note,
			"billable":         e.billable,
			"rate":             "",
			"amount":           fmtMoney(amount),
		}
		if !e.cluster { // cluster-mode entries have no meaningful clock times
			item["start"] = start.Format("15:04")
			item["end"] = end.Format("15:04")
		}
		if e.rate != nil {
			item["rate"] = fmtMoney(*e.rate)
		}
		withDE(item, "hours", "rate", "amount")
		list = append(list, item)

		dayKey := start.Format("2006-01-02")
		if _, ok := dayIndex[dayKey]; !ok {
			dayIndex[dayKey] = len(days)
			days = append(days, map[string]any{
				"date": start.Format(docDate), "date_short": start.Format("02.01.06"), "iso_date": dayKey,
				"weekday": start.Format("Monday"), "weekday_de": germanWeekdays[start.Weekday()],
				"weekday_de_short": germanWeekdays[start.Weekday()][:2],
				"minutes":          int64(0), "entries": []map[string]any{},
			})
		}
		day := days[dayIndex[dayKey]]
		day["minutes"] = day["minutes"].(int64) + e.minutes
		day["entries"] = append(day["entries"].([]map[string]any), item)

		rateKey := "-"
		if e.rate != nil {
			rateKey = fmtMoney(*e.rate)
		}
		key := fmt.Sprintf("%s\x00%s\x00%s\x00%t", e.project, e.task, rateKey, e.billable)
		l, ok := lineIndex[key]
		if !ok {
			l = &line{project: e.project, task: e.task, rate: e.rate, billable: e.billable}
			lineIndex[key] = l
			lines = append(lines, l)
		}
		l.minutes += e.minutes

		if _, ok := projectMin[e.project]; !ok {
			projects = append(projects, map[string]any{"name": e.project})
		}
		projectMin[e.project] += e.minutes
		projectAmt[e.project] += amount
		accountMin[e.account] += e.minutes
		accountAmt[e.account] += amount
		total += e.minutes
	}
	for _, d := range days {
		d["duration"] = fmtDuration(d["minutes"].(int64))
		d["hours"] = fmtHours(d["minutes"].(int64))
		delete(d, "minutes")
		withDE(d, "hours")
	}
	for _, p := range projects {
		name := p["name"].(string)
		p["duration"] = fmtDuration(projectMin[name])
		p["hours"] = fmtHours(projectMin[name])
		p["amount"] = fmtMoney(round2(projectAmt[name]))
		withDE(p, "hours", "amount")
	}

	// Time per customer account, by name; entries without one come last as account "".
	// Their hours add up to the total hours shown.
	var accountNames []string
	for name := range accountMin {
		accountNames = append(accountNames, name)
	}
	sort.Slice(accountNames, func(i, j int) bool {
		a, b := accountNames[i], accountNames[j]
		if (a == "") != (b == "") {
			return b == ""
		}
		return a < b
	})
	minutes := make([]int64, len(accountNames))
	for i, name := range accountNames {
		minutes[i] = accountMin[name]
	}
	accountHours := splitHours(minutes)
	var accounts []map[string]any
	for i, name := range accountNames {
		accounts = append(accounts, withDE(map[string]any{
			"account": name, "duration": fmtDuration(minutes[i]), "hours": fmtMoney(accountHours[i]),
			"amount": fmtMoney(round2(accountAmt[name])),
		}, "hours", "amount"))
	}
	_, withoutAccount := accountMin[""]
	hasAccounts := len(accounts) > 1 || !withoutAccount

	taxRate := req.Invoice.TaxRate
	if taxRate < 0 || taxRate > 100 {
		return nil, badRequest("tax_rate must be between 0 and 100")
	}
	taxRateText := strings.TrimSuffix(strings.TrimRight(fmt.Sprintf("%.2f", taxRate), "0"), ".")
	// Net, VAT and gross for a set of invoice lines (the total is always the sum of the lines shown).
	sums := func(net float64, minutes int64) map[string]any {
		net = round2(net)
		tax := round2(net * taxRate / 100)
		return withDE(map[string]any{
			"hours": fmtHours(minutes), "net": fmtMoney(net), "tax_rate": taxRateText, "has_tax": taxRate > 0,
			"tax": fmtMoney(tax), "gross": fmtMoney(round2(net + tax)),
		}, "hours", "net", "tax_rate", "tax", "gross")
	}

	// Invoice lines: one per project, task and rate; amount = shown hours × rate.
	var allLines, billableLines []map[string]any
	net := 0.0
	var billableMinutes int64
	type rateGroup struct {
		rate    float64
		minutes int64
	}
	var rateGroups []*rateGroup
	rateIndex := map[float64]*rateGroup{}
	for _, l := range lines {
		amount := 0.0
		billable := l.rate != nil // charged: has a rate (project's, else task's)
		if billable {
			amount = round2(hours(l.minutes) * *l.rate)
			net += amount
			billableMinutes += l.minutes
			g, ok := rateIndex[*l.rate]
			if !ok {
				g = &rateGroup{rate: *l.rate}
				rateIndex[*l.rate] = g
				rateGroups = append(rateGroups, g)
			}
			g.minutes += l.minutes
		}
		m := map[string]any{
			"project": l.project, "task": l.task, "duration": fmtDuration(l.minutes), "hours": fmtHours(l.minutes),
			"rate": "", "amount": fmtMoney(amount), "billable": billable,
		}
		if l.rate != nil {
			m["rate"] = fmtMoney(*l.rate)
		}
		withDE(m, "hours", "rate", "amount")
		allLines = append(allLines, m)
		if billable {
			m["pos"] = len(billableLines) + 1
			billableLines = append(billableLines, m)
		}
	}
	// One line per hourly rate, for invoices that bill hours in a single position
	// ("Consulting: 105.47 h × 110.00"); rate_totals are their sums.
	var rates []map[string]any
	rateNet := 0.0
	for i, g := range rateGroups {
		amount := round2(hours(g.minutes) * g.rate)
		rateNet += amount
		rates = append(rates, withDE(map[string]any{
			"pos": i + 1, "rate": fmtMoney(g.rate), "duration": fmtDuration(g.minutes), "hours": fmtHours(g.minutes),
			"amount": fmtMoney(amount),
		}, "rate", "hours", "amount"))
	}

	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, loc)
	invoiceDate, err := parseDocDate(req.Invoice.Date, today, loc)
	if err != nil {
		return nil, err
	}
	dueDate, err := parseDocDate(req.Invoice.DueDate, invoiceDate.AddDate(0, 0, 14), loc)
	if err != nil {
		return nil, err
	}
	number := strings.TrimSpace(req.Invoice.Number)
	if number == "" {
		number = invoiceDate.Format("2006-01-02")
	}

	first := time.Unix(entries[0].start, 0).In(loc)
	last := time.Unix(entries[len(entries)-1].start, 0).In(loc)
	// Whole months: the 1st of the first entry's month to the last day of the last entry's month.
	monthStart := time.Date(first.Year(), first.Month(), 1, 0, 0, 0, 0, loc)
	monthEnd := time.Date(last.Year(), last.Month()+1, 0, 0, 0, 0, 0, loc)
	totals := sums(net, billableMinutes)
	totals["entries"] = len(entries)
	totals["duration"] = fmtDuration(total)
	totals["hours"] = fmtHours(total)
	totals["de"].(map[string]any)["hours"] = deNumber(fmtHours(total))
	return map[string]any{
		"customer": map[string]any{"name": c.Name},
		"today":    today.Format(docDate),
		"period": map[string]any{
			"from": first.Format(docDate), "to": last.Format(docDate),
			"from_short": first.Format("02.01.06"), "to_short": last.Format("02.01.06"),
			"month_start": monthStart.Format(docDate), "month_end": monthEnd.Format(docDate),
			"month_start_short": monthStart.Format("02.01.06"), "month_end_short": monthEnd.Format("02.01.06"),
			// Month of the first entry: "April 2026" / "April 2026" (German month names in month_de).
			"month": first.Format("January 2006"), "month_de": fmt.Sprintf("%s %d", germanMonths[first.Month()-1], first.Year()),
		},
		"entries":  list,
		"days":     days,
		"projects": projects,
		// has_accounts: at least one entry has a customer account, so the list is worth showing.
		"accounts":     accounts,
		"has_accounts": hasAccounts,
		"lines":        allLines,
		// Billable lines with an hourly rate: what an invoice charges.
		"billable_lines": billableLines,
		"rates":          rates,
		"totals":         totals,
		"rate_totals":    sums(rateNet, billableMinutes),
		"invoice": map[string]any{
			"number":   number,
			"date":     invoiceDate.Format(docDate),
			"due_date": dueDate.Format(docDate),
		},
	}, nil
}

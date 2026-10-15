package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"
	_ "time/tzdata"

	"zeitify/integration"
	_ "zeitify/integration/jiracloud"
	_ "zeitify/integration/jiraserver"
)

type App struct {
	db           *sql.DB
	integrations *integration.Manager // from zeitify.yaml; nil means none
}

func main() {
	addr := flag.String("addr", ":8080", "listen address")
	dbPath := flag.String("db", "zeitify.db", "path to the SQLite database file")
	static := flag.String("static", "../frontend/dist", "directory with the built frontend (served if it exists)")
	configPath := flag.String("config", "zeitify.yaml", "YAML configuration (integrations); optional unless set explicitly")
	flag.Parse()

	configSet := false
	flag.Visit(func(f *flag.Flag) { configSet = configSet || f.Name == "config" })
	integrations, err := integration.Load(*configPath, !configSet)
	if err != nil {
		log.Fatalf("config: %v", err)
	}
	if names := integrations.Overrides(); len(names) > 0 {
		log.Printf("config: overridden from the environment: %s", strings.Join(names, ", "))
	}
	for _, in := range integrations.Instances() {
		log.Printf("integration %s (%s)", in.Name, in.Type)
	}

	db, err := openDB(*dbPath)
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()

	mux := http.NewServeMux()
	(&App{db: db, integrations: integrations}).routes(mux)
	if st, err := os.Stat(*static); err == nil && st.IsDir() {
		mux.Handle("/", http.FileServer(http.Dir(*static)))
	}

	// Shut down cleanly on SIGINT/SIGTERM (docker stop, docker compose up with a new image) so
	// in-flight requests finish and the SQLite WAL is checkpointed when the database closes.
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	srv := &http.Server{Addr: *addr, Handler: mux}
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		srv.Shutdown(shutdownCtx)
	}()

	log.Printf("zeitify listening on %s (db: %s)", *addr, *dbPath)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
	log.Print("zeitify stopped")
}

func (a *App) routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/categories", a.listCategories)
	mux.HandleFunc("POST /api/categories", a.createCategory)
	mux.HandleFunc("PUT /api/categories/{id}", a.updateCategory)
	mux.HandleFunc("DELETE /api/categories/{id}", a.deleteCategory)

	mux.HandleFunc("GET /api/customers", a.listCustomers)
	mux.HandleFunc("GET /api/customers/default-templates", a.defaultTemplates)
	mux.HandleFunc("GET /api/customers/{id}/next-invoice-number", a.nextInvoiceNumber)
	mux.HandleFunc("POST /api/customers", a.createCustomer)
	mux.HandleFunc("PUT /api/customers/{id}", a.updateCustomer)
	mux.HandleFunc("DELETE /api/customers/{id}", a.deleteCustomer)

	mux.HandleFunc("POST /api/documents/{kind}", a.renderDocument)

	mux.HandleFunc("GET /api/projects", a.listProjects)
	mux.HandleFunc("POST /api/projects", a.createProject)
	mux.HandleFunc("PUT /api/projects/{id}", a.updateProject)
	mux.HandleFunc("DELETE /api/projects/{id}", a.deleteProject)

	mux.HandleFunc("GET /api/tasks", a.listTasks)
	mux.HandleFunc("POST /api/tasks", a.createTask)
	mux.HandleFunc("PUT /api/tasks/{id}", a.updateTask)
	mux.HandleFunc("DELETE /api/tasks/{id}", a.deleteTask)
	mux.HandleFunc("POST /api/tasks/{id}/sync", a.syncTaskHandler)
	mux.HandleFunc("POST /api/projects/{id}/sync", a.syncProject)
	mux.HandleFunc("GET /api/integrations", a.listIntegrations)

	mux.HandleFunc("GET /api/entries", a.listEntries)
	mux.HandleFunc("GET /api/entries/{id}", a.getEntryHandler)
	mux.HandleFunc("POST /api/entries", a.createEntry)
	mux.HandleFunc("PUT /api/entries/{id}", a.updateEntry)
	mux.HandleFunc("DELETE /api/entries/{id}", a.deleteEntry)

	mux.HandleFunc("GET /api/timer", a.getTimer)
	mux.HandleFunc("POST /api/timer/start", a.startTimer)
	mux.HandleFunc("POST /api/timer/stop", a.stopTimer)
	mux.HandleFunc("PATCH /api/timer", a.setTimerNote)

	mux.HandleFunc("GET /api/search", a.search)

	mux.HandleFunc("POST /api/import", a.importCSV)
	mux.HandleFunc("GET /api/export", a.exportCSV)
}

// --- helpers ---

type httpError struct {
	status int
	msg    string
}

func (e *httpError) Error() string { return e.msg }

func badRequest(msg string) error { return &httpError{http.StatusBadRequest, msg} }

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, err error) {
	var he *httpError
	switch {
	case errors.As(err, &he):
		writeJSON(w, he.status, map[string]string{"error": he.msg})
	case errors.Is(err, sql.ErrNoRows):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
	case strings.Contains(err.Error(), "FOREIGN KEY constraint failed"):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "referenced record does not exist"})
	default:
		log.Printf("error: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
	}
}

func readJSON(r *http.Request, v any) error {
	if err := json.NewDecoder(r.Body).Decode(v); err != nil {
		return badRequest("invalid JSON: " + err.Error())
	}
	return nil
}

func pathID(r *http.Request) (int64, error) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		return 0, badRequest("invalid id")
	}
	return id, nil
}

// queryInt returns nil when the parameter is absent or empty.
func queryInt(r *http.Request, name string) (*int64, error) {
	s := r.URL.Query().Get(name)
	if s == "" {
		return nil, nil
	}
	v, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		return nil, badRequest("invalid " + name)
	}
	return &v, nil
}

// location returns the client's time zone (X-Timezone header or tz query), falling back to server local.
func location(r *http.Request) *time.Location {
	name := r.Header.Get("X-Timezone")
	if name == "" {
		name = r.URL.Query().Get("tz")
	}
	if name != "" {
		if loc, err := time.LoadLocation(name); err == nil {
			return loc
		}
	}
	return time.Local
}

// checkAffected turns "no rows updated" into a 404.
func checkAffected(res sql.Result, err error) error {
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return sql.ErrNoRows
	}
	return nil
}

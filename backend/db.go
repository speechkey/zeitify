package main

import (
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/golang-migrate/migrate/v4"
	migratesqlite "github.com/golang-migrate/migrate/v4/database/sqlite"
	"github.com/golang-migrate/migrate/v4/source/iofs"
	_ "modernc.org/sqlite"
)

// Schema changes are versioned SQL files in migrations/ (golang-migrate naming:
// NNNNNN_name.up.sql / NNNNNN_name.down.sql), embedded into the binary and applied on start.
//
//go:embed migrations/*.sql
var migrationFiles embed.FS

func dsn(path string) string {
	return fmt.Sprintf("file:%s?_pragma=foreign_keys(1)&_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)", path)
}

func openDB(path string) (*sql.DB, error) {
	if err := migrateDB(path); err != nil {
		return nil, withStorageHint(err, path)
	}
	db, err := sql.Open("sqlite", dsn(path))
	if err != nil {
		return nil, err
	}
	// SQLite allows one writer; a single connection avoids SQLITE_BUSY and keeps pragmas consistent.
	db.SetMaxOpenConns(1)
	if err := db.Ping(); err != nil {
		db.Close()
		return nil, withStorageHint(err, path)
	}
	return db, nil
}

// migrateDB brings the database at path to the latest migration. It uses its own connection
// because closing the migrate instance also closes the *sql.DB it was given.
func migrateDB(path string) error {
	db, err := sql.Open("sqlite", dsn(path))
	if err != nil {
		return err
	}
	driver, err := migratesqlite.WithInstance(db, &migratesqlite.Config{})
	if err != nil {
		db.Close()
		return fmt.Errorf("migrate: %w", err)
	}
	src, err := iofs.New(migrationFiles, "migrations")
	if err != nil {
		driver.Close()
		return fmt.Errorf("migrate: %w", err)
	}
	m, err := migrate.NewWithInstance("iofs", src, "sqlite", driver)
	if err != nil {
		driver.Close()
		return fmt.Errorf("migrate: %w", err)
	}
	defer m.Close()

	if err := adoptLegacyVersion(db, m); err != nil {
		return err
	}
	if err := m.Up(); err != nil && !errors.Is(err, migrate.ErrNoChange) {
		return fmt.Errorf("migrate up: %w", err)
	}
	return nil
}

// adoptLegacyVersion handles databases from a short-lived pre-golang-migrate build that tracked
// its schema in PRAGMA user_version (1 = archived columns present): they are marked as being at
// migration 2 so its ALTER TABLE statements don't run twice. Databases from the original release
// (user_version 0) need nothing: 000001 is IF NOT EXISTS and 000002 adds the columns.
func adoptLegacyVersion(db *sql.DB, m *migrate.Migrate) error {
	if _, _, err := m.Version(); !errors.Is(err, migrate.ErrNilVersion) {
		return nil // already managed by golang-migrate (or a real error, which Up will report)
	}
	var userVersion int
	if err := db.QueryRow(`PRAGMA user_version`).Scan(&userVersion); err != nil {
		return err
	}
	if userVersion >= 1 {
		if err := m.Force(2); err != nil {
			return fmt.Errorf("migrate: adopt legacy schema: %w", err)
		}
	}
	return nil
}

// withStorageHint explains SQLite I/O failures, which almost always mean a full disk (SQLite
// needs room to grow the -wal and -shm files next to the database) or a filesystem that doesn't
// support shared memory (some network or bind mounts).
func withStorageHint(err error, path string) error {
	msg := err.Error()
	if strings.Contains(msg, "disk I/O error") || strings.Contains(msg, "database or disk is full") {
		return fmt.Errorf("%w\n  The database at %s could not be written. Check the free space of the disk that holds it "+
			"(Docker: docker system df; docker run --rm -v zeitify-data:/data busybox df -h /data). "+
			"Bind mounts on network filesystems can cause this too; use a named volume", err, path)
	}
	if strings.Contains(msg, "unable to open database file") {
		if problem := dirProblem(filepath.Dir(path)); problem != "" {
			return fmt.Errorf("%w\n  %s. The database %s needs a directory this process (uid %d, gid %d) can write to: "+
				"chown -R %d:%d on that directory, or with Docker run the container as the directory's owner "+
				"(compose: user: \"<uid>:<gid>\")", err, problem, path, os.Getuid(), os.Getgid(), os.Getuid(), os.Getgid())
		}
	}
	return err
}

// dirProblem says why the database directory can't be used ("" if it seems fine): missing, not a
// directory, or not writable (checked by creating a file, which also covers ACLs and read-only mounts).
func dirProblem(dir string) string {
	st, err := os.Stat(dir)
	switch {
	case errors.Is(err, os.ErrNotExist):
		return fmt.Sprintf("The directory %s does not exist", dir)
	case err != nil:
		return fmt.Sprintf("The directory %s is not accessible (%v)", dir, err)
	case !st.IsDir():
		return fmt.Sprintf("%s is not a directory", dir)
	}
	f, err := os.CreateTemp(dir, ".zeitify-write-test-*")
	if err != nil {
		return fmt.Sprintf("The directory %s is not writable", dir)
	}
	f.Close()
	os.Remove(f.Name())
	return ""
}

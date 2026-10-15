-- Initial schema. IF NOT EXISTS keeps this a no-op for databases created before
-- migrations were introduced (they already have these tables).
CREATE TABLE IF NOT EXISTS categories (
	id   INTEGER PRIMARY KEY,
	name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
	id              INTEGER PRIMARY KEY,
	name            TEXT NOT NULL,
	category_id     INTEGER REFERENCES categories(id) ON DELETE SET NULL,
	color           TEXT NOT NULL,
	due_date        TEXT,
	hourly_rate     REAL,
	planned_budget  REAL,
	planned_minutes INTEGER,
	tracking_mode   TEXT CHECK (tracking_mode IN ('slot', 'cluster')),
	copy_tasks_from INTEGER REFERENCES projects(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS tasks (
	id               INTEGER PRIMARY KEY,
	project_id       INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
	name             TEXT NOT NULL,
	due_date         TEXT,
	hourly_rate      REAL,
	planned_minutes  INTEGER,
	rounding_minutes INTEGER,
	rounding_method  TEXT CHECK (rounding_method IN ('down', 'nearest', 'up')),
	billable         INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS time_entries (
	id       INTEGER PRIMARY KEY,
	task_id  INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
	start_at INTEGER NOT NULL,
	end_at   INTEGER NOT NULL,
	duration INTEGER NOT NULL DEFAULT 0 CHECK (duration >= 0), -- minutes
	note     TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_projects_category ON projects(category_id);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_entries_task ON time_entries(task_id);
CREATE INDEX IF NOT EXISTS idx_entries_start ON time_entries(start_at);

-- At most one running timer.
CREATE TABLE IF NOT EXISTS timer (
	id         INTEGER PRIMARY KEY CHECK (id = 1),
	task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
	started_at INTEGER NOT NULL
);

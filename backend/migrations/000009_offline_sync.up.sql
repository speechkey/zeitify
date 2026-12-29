-- Offline clients (see README "Offline"): every row gets a version that grows with each change,
-- so an edit based on an older version can be refused instead of overwriting (409), and creates
-- carry a client-chosen client_id, so a create sent again after a lost reply isn't duplicated.

ALTER TABLE categories ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE categories ADD COLUMN client_id TEXT;
CREATE UNIQUE INDEX idx_categories_client_id ON categories(client_id) WHERE client_id IS NOT NULL;
-- Any update (from any handler, the timer, an import, …) moves the version on.
CREATE TRIGGER categories_version AFTER UPDATE ON categories WHEN NEW.version = OLD.version
BEGIN
	UPDATE categories SET version = OLD.version + 1 WHERE id = NEW.id;
END;

ALTER TABLE customers ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE customers ADD COLUMN client_id TEXT;
CREATE UNIQUE INDEX idx_customers_client_id ON customers(client_id) WHERE client_id IS NOT NULL;
-- Any update (from any handler, the timer, an import, …) moves the version on.
CREATE TRIGGER customers_version AFTER UPDATE ON customers WHEN NEW.version = OLD.version
BEGIN
	UPDATE customers SET version = OLD.version + 1 WHERE id = NEW.id;
END;

ALTER TABLE projects ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE projects ADD COLUMN client_id TEXT;
CREATE UNIQUE INDEX idx_projects_client_id ON projects(client_id) WHERE client_id IS NOT NULL;
-- Any update (from any handler, the timer, an import, …) moves the version on.
CREATE TRIGGER projects_version AFTER UPDATE ON projects WHEN NEW.version = OLD.version
BEGIN
	UPDATE projects SET version = OLD.version + 1 WHERE id = NEW.id;
END;

ALTER TABLE tasks ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE tasks ADD COLUMN client_id TEXT;
CREATE UNIQUE INDEX idx_tasks_client_id ON tasks(client_id) WHERE client_id IS NOT NULL;
-- Any update (from any handler, the timer, an import, …) moves the version on.
CREATE TRIGGER tasks_version AFTER UPDATE ON tasks WHEN NEW.version = OLD.version
BEGIN
	UPDATE tasks SET version = OLD.version + 1 WHERE id = NEW.id;
END;

ALTER TABLE time_entries ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE time_entries ADD COLUMN client_id TEXT;
CREATE UNIQUE INDEX idx_time_entries_client_id ON time_entries(client_id) WHERE client_id IS NOT NULL;
-- Any update (from any handler, the timer, an import, …) moves the version on.
CREATE TRIGGER time_entries_version AFTER UPDATE ON time_entries WHEN NEW.version = OLD.version
BEGIN
	UPDATE time_entries SET version = OLD.version + 1 WHERE id = NEW.id;
END;

-- Timer stops sent by offline clients, by their client_id: a stop sent again after a lost reply
-- returns the first result instead of failing because the timer no longer runs.
CREATE TABLE timer_stops (
	client_id  TEXT PRIMARY KEY,
	entry_id   INTEGER,
	stopped_at INTEGER NOT NULL
);


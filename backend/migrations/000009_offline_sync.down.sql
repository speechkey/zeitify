DROP TABLE timer_stops;

DROP TRIGGER time_entries_version;
DROP INDEX idx_time_entries_client_id;
ALTER TABLE time_entries DROP COLUMN client_id;
ALTER TABLE time_entries DROP COLUMN version;

DROP TRIGGER tasks_version;
DROP INDEX idx_tasks_client_id;
ALTER TABLE tasks DROP COLUMN client_id;
ALTER TABLE tasks DROP COLUMN version;

DROP TRIGGER projects_version;
DROP INDEX idx_projects_client_id;
ALTER TABLE projects DROP COLUMN client_id;
ALTER TABLE projects DROP COLUMN version;

DROP TRIGGER customers_version;
DROP INDEX idx_customers_client_id;
ALTER TABLE customers DROP COLUMN client_id;
ALTER TABLE customers DROP COLUMN version;

DROP TRIGGER categories_version;
DROP INDEX idx_categories_client_id;
ALTER TABLE categories DROP COLUMN client_id;
ALTER TABLE categories DROP COLUMN version;

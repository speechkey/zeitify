-- Customers own the HTML templates for timesheets and invoices; projects can belong to one.
-- Empty templates mean "use the built-in default" (backend/templates/).
CREATE TABLE customers (
	id                 INTEGER PRIMARY KEY,
	name               TEXT NOT NULL,
	timesheet_template TEXT NOT NULL DEFAULT '',
	invoice_template   TEXT NOT NULL DEFAULT ''
);

-- No REFERENCES clause: SQLite cannot DROP a column that is part of a foreign key, which the
-- down migration needs. The handlers check that the customer exists and clear the column when
-- a customer is deleted.
ALTER TABLE projects ADD COLUMN customer_id INTEGER;
CREATE INDEX idx_projects_customer ON projects(customer_id);

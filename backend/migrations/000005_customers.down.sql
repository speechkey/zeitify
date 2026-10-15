DROP INDEX IF EXISTS idx_projects_customer;
ALTER TABLE projects DROP COLUMN customer_id;
DROP TABLE IF EXISTS customers;

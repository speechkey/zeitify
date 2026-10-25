-- A customer's hourly rate: the fallback for its projects' entries when neither the project nor
-- the task has a rate. NULL means none.
ALTER TABLE customers ADD COLUMN hourly_rate REAL;

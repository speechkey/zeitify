-- The customer's account a task is booked on (cost center, order number, …); timesheets sum the
-- time per account. '' = none.
ALTER TABLE tasks ADD COLUMN customer_account TEXT NOT NULL DEFAULT '';

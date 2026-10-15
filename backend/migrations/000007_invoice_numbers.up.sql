-- Per-customer invoice numbering: a format with placeholders ({n}, {nn}, {nnn}, {yyyy}, {yy},
-- {mm}) and the counter for the next invoice. Invoices themselves are still not stored.
ALTER TABLE customers ADD COLUMN invoice_number_format TEXT NOT NULL DEFAULT '{yyyy}-{nnn}';
ALTER TABLE customers ADD COLUMN next_invoice_number INTEGER NOT NULL DEFAULT 1;

-- Tasks can reference an item in an external system (e.g. a Jira issue key) through the
-- integration configured for their project (zeitify.yaml). Metadata fetched from that item is
-- stored as a JSON object of string values; metadata_synced_at is when it was last fetched.
ALTER TABLE tasks ADD COLUMN reference TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN metadata TEXT NOT NULL DEFAULT '{}';
ALTER TABLE tasks ADD COLUMN metadata_synced_at INTEGER;

-- Full-text index over time entry notes (only notes: task/project names are not indexed, so a
-- search only returns entries whose note matches). The trigram tokenizer matches substrings,
-- which German compound words need ("anderung" finds "Größenänderung"), ignoring case and
-- diacritics. External-content table: the text lives in time_entries, triggers keep it in sync.
CREATE VIRTUAL TABLE entry_notes_fts USING fts5(
	note,
	content = 'time_entries',
	content_rowid = 'id',
	tokenize = 'trigram remove_diacritics 1'
);

INSERT INTO entry_notes_fts (entry_notes_fts) VALUES ('rebuild');

CREATE TRIGGER time_entries_notes_ai AFTER INSERT ON time_entries BEGIN
	INSERT INTO entry_notes_fts (rowid, note) VALUES (new.id, new.note);
END;

CREATE TRIGGER time_entries_notes_ad AFTER DELETE ON time_entries BEGIN
	INSERT INTO entry_notes_fts (entry_notes_fts, rowid, note) VALUES ('delete', old.id, old.note);
END;

CREATE TRIGGER time_entries_notes_au AFTER UPDATE OF note ON time_entries BEGIN
	INSERT INTO entry_notes_fts (entry_notes_fts, rowid, note) VALUES ('delete', old.id, old.note);
	INSERT INTO entry_notes_fts (rowid, note) VALUES (new.id, new.note);
END;

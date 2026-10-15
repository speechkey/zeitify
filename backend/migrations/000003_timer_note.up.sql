-- A note can be set when a timer starts (or while it runs); it becomes the entry's note on stop.
ALTER TABLE timer ADD COLUMN note TEXT NOT NULL DEFAULT '';

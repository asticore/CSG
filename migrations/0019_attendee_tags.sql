-- Attendee tags: a shared tag library (super admins, or anyone given the 'tags' permission, create, edit and delete tags)
-- that everyone with the check-in admin console can put on attendees, e.g. which shule they belong to, or QJBD / BATAR / AUJS.
-- Tags are labels only: they never change the entry status or the screening flag.
CREATE TABLE tags (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',  -- groups tags in pickers and filters, e.g. Shule, Organisation ('' = Other)
  color TEXT NOT NULL DEFAULT 'blue', -- blue | green | amber | purple | grey
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX tags_name_uq ON tags (category COLLATE NOCASE, name COLLATE NOCASE);

CREATE TABLE guest_tags (
  guest_id TEXT NOT NULL REFERENCES guests (id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES tags (id) ON DELETE CASCADE,
  added_by TEXT,
  added_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (guest_id, tag_id)
);
CREATE INDEX guest_tags_tag_idx ON guest_tags (tag_id);

-- Starter tags (rename or delete them in Check-in -> Tag Library).
INSERT INTO tags (id, name, category, color) VALUES
  ('t_qjbd', 'QJBD', 'Organisation', 'purple'),
  ('t_batar', 'BATAR', 'Organisation', 'purple'),
  ('t_aujs', 'AUJS', 'Organisation', 'purple');

-- Driver's licence now needs front AND back photos (license_r2_key = front), and staff notes per attendee.
ALTER TABLE guests ADD COLUMN license_back_r2_key TEXT;
ALTER TABLE checkin_pending ADD COLUMN license_back_r2_key TEXT;

CREATE TABLE guest_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guest_id TEXT NOT NULL REFERENCES guests (id) ON DELETE CASCADE,
  author_id TEXT,
  author_name TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX guest_notes_guest_idx ON guest_notes (guest_id, id);

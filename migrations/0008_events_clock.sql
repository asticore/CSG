-- Events / shifts with role assignments, operational documents, gate log per event, and a time clock.
CREATE TABLE events (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  site TEXT NOT NULL DEFAULT '',
  starts_at TEXT NOT NULL,          -- ISO 8601 UTC
  ends_at TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX events_start_idx ON events (starts_at);

-- role: duty_officer | shift_supervisor | soc_head | ra_head | team
CREATE TABLE event_roles (
  event_id TEXT NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  role TEXT NOT NULL,
  PRIMARY KEY (event_id, user_id, role)
);
CREATE INDEX event_roles_user_idx ON event_roles (user_id);

-- kind: runsheet (duty officer) | list | sitrep (R&A)
CREATE TABLE event_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  updated_by TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX event_items_event_idx ON event_items (event_id, kind);

ALTER TABLE gate_logs ADD COLUMN event_id TEXT;

CREATE TABLE time_clock (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  event_id TEXT,
  clock_in TEXT NOT NULL,           -- ISO 8601 UTC
  clock_out TEXT,
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX time_clock_user_idx ON time_clock (user_id, clock_in);

INSERT OR IGNORE INTO page_access (page, subject) VALUES ('events', 'role:admin');

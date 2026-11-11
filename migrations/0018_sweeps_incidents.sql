-- Protectors: sweeps and minor incident reports.
--   protect       = see sweeps assigned to me, report back, file minor incident reports.
--   protect_admin = start sweeps for an event, see every sweep's results and every incident report.

-- A sweep an admin starts for one event. closed_at is set when the admin closes it.
CREATE TABLE sweeps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  area TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_by_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,             -- ISO 8601 UTC
  closed_at TEXT
);
CREATE INDEX sweeps_event_idx ON sweeps (event_id, created_at);

-- Each protector a sweep was sent to. status: pending | done. found: 1 = found something, 0 = all clear.
CREATE TABLE sweep_targets (
  sweep_id INTEGER NOT NULL REFERENCES sweeps (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending',
  found INTEGER,
  notes TEXT NOT NULL DEFAULT '',
  reported_at TEXT,
  PRIMARY KEY (sweep_id, user_id)
);
CREATE INDEX sweep_targets_user_idx ON sweep_targets (user_id, status);

-- Minor incident reports. follow_up = the reporter asks for someone to follow it up. reviewed_* = an admin has seen it.
CREATE TABLE incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT REFERENCES events (id) ON DELETE SET NULL,
  user_id TEXT,
  reporter_name TEXT NOT NULL DEFAULT '',
  occurred_at TEXT NOT NULL,            -- ISO 8601 UTC
  location TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL,
  action_taken TEXT NOT NULL DEFAULT '',
  follow_up INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  reviewed_at TEXT,
  reviewed_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX incidents_created_idx ON incidents (created_at);
CREATE INDEX incidents_user_idx ON incidents (user_id);

-- The Protector role gets sweeps and incident reports.
UPDATE access_roles SET pages = json_insert(pages, '$[#]', 'protect'), updated_at = datetime('now')
  WHERE id = 'protector' AND NOT EXISTS (SELECT 1 FROM json_each(access_roles.pages) WHERE value = 'protect');

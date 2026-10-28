-- Portal content. Each record keeps a few queryable columns plus the full record as JSON in `data`,
-- so new fields in the app never need a schema change.
CREATE TABLE app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT INTO app_meta (key, value) VALUES ('rev', '0');

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE facilities (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  suburb TEXT,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Volunteers / employees. user_id links a person to their portal login.
CREATE TABLE staff (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  suburb TEXT,
  type TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  user_id TEXT REFERENCES "user" ("id") ON DELETE SET NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX staff_user_id_uq ON staff (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX staff_email_idx ON staff (email);

CREATE TABLE shifts (
  id TEXT PRIMARY KEY,
  staff_id TEXT NOT NULL,
  facility_id TEXT,
  shift_id TEXT,
  date TEXT NOT NULL,
  status TEXT,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX shifts_staff_date_idx ON shifts (staff_id, date);
CREATE INDEX shifts_date_idx ON shifts (date);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL DEFAULT (datetime('now')),
  user_id TEXT,
  actor TEXT,
  action TEXT NOT NULL,
  detail TEXT,
  ip TEXT
);
CREATE INDEX audit_log_ts_idx ON audit_log (ts);

-- Sign-in attempts per email, used for lockout after repeated failures.
CREATE TABLE login_attempt (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  ip TEXT,
  ok INTEGER NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX login_attempt_email_ts_idx ON login_attempt (email, ts);

-- Event check-in: public form links, guests (primary + family), gate movements, pending applications.

-- Temporary public form URLs (/f/<slug>). The slug is the only secret; admins can expire or disable it.
CREATE TABLE checkin_links (
  slug TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  submissions INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE guests (
  id TEXT PRIMARY KEY,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  phone_digits TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending_review', -- approved | conditional | rejected | pending_review
  token TEXT NOT NULL,                            -- 4-char entry code, unique
  is_primary INTEGER NOT NULL DEFAULT 1,
  parent_id TEXT,
  family_rel TEXT,
  social_handle TEXT,
  residence TEXT,
  community TEXT,
  verifier_first_name TEXT,
  verifier_last_name TEXT,
  accompanying TEXT,
  license_r2_key TEXT,                            -- private R2 object, served only to check-in admins
  checked_in INTEGER NOT NULL DEFAULT 0,
  terms_accepted_at TEXT,
  source TEXT,                                    -- form | import | family
  link_slug TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX guests_token_uq ON guests (token);
CREATE INDEX guests_email_idx ON guests (email);
CREATE INDEX guests_phone_idx ON guests (phone_digits);
CREATE INDEX guests_parent_idx ON guests (parent_id);

CREATE TABLE gate_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp TEXT NOT NULL DEFAULT (datetime('now')),
  guest_id TEXT NOT NULL,
  token TEXT NOT NULL,
  guest_name TEXT NOT NULL,
  action TEXT NOT NULL,          -- CHECK IN | CHECK OUT | DENIED
  status_at_time TEXT NOT NULL,
  operator_id TEXT,
  operator_name TEXT
);
CREATE INDEX gate_logs_ts_idx ON gate_logs (id DESC);

-- A guest who was not found gets a short-lived reference so the follow-up application form
-- can be tied to the details and ID photo they already sent, without trusting the browser.
CREATE TABLE checkin_pending (
  ref TEXT PRIMARY KEY,
  link_slug TEXT NOT NULL,
  data TEXT NOT NULL,
  license_r2_key TEXT,
  expires_at INTEGER NOT NULL
);

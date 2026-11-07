-- Volunteers now use the main portal. Defaults: everyone gets check-in (gate), their profile and training;
-- admins also get the check-in admin console and training management. Everything else stays as it was.
INSERT OR IGNORE INTO page_access (page, subject) VALUES
  ('gate', 'role:admin'), ('gate', 'role:user'),
  ('profile', 'role:admin'), ('profile', 'role:user'),
  ('training', 'role:admin'), ('training', 'role:user'),
  ('checkin', 'role:admin'), ('training_admin', 'role:admin');

CREATE TABLE training_modules (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',          -- plain text, blank line = new paragraph
  video_url TEXT,                         -- optional https link (opened in a new tab)
  quiz TEXT NOT NULL DEFAULT '[]',        -- JSON [{q, options:[...], answer:index}]
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE training_completions (
  user_id TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  module_id TEXT NOT NULL REFERENCES training_modules (id) ON DELETE CASCADE,
  completed_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, module_id)
);

INSERT INTO training_modules (id, title, body, quiz, sort) VALUES (
  'gate-basics', 'Gate check-in basics',
  'Every guest shows a 4-character entry code and their physical driver''s licence.

Check in: enter the 4-character code, press Check IN, then apply a wristband and send the guest to bag check.

Check out: enter the code and press Check OUT. Guests who leave must be screened again to come back in.

Green = approved. Amber "CONDITIONAL" = admit only after the additional security questions. Red "FLAGGED" or "PENDING" = do not admit; call the security lead.

Never share codes, photos or guest details, and never let someone else use your login.',
  '[{"q":"The gate shows a red FLAGGED message. What do you do?","options":["Admit them anyway","Do not admit and call the security lead","Ask them to try another code"],"answer":1},{"q":"A guest is CONDITIONAL. What happens?","options":["Admit after the additional security questions","Refuse entry","Admit without questions"],"answer":0},{"q":"After entering a code and pressing Check IN, what comes next?","options":["Wristband, then bag check","Nothing else","Ask for their email"],"answer":0}]',
  1);

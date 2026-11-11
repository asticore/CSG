-- Custom form builder.
-- Field library: the portal owner (super admin) decides which fields exist; admins build each form only from these.
-- Built-in fields map to guest columns and keep their special behaviour (identity matching, licence photos, family).
-- Custom fields keep their answers in guest_answers.
CREATE TABLE form_fields (
  id TEXT PRIMARY KEY,                 -- built-in: fname, lname, email, ... | custom: c_<random>
  label TEXT NOT NULL,
  type TEXT NOT NULL,                  -- text | textarea | email | phone | number | date | select | checkbox | file | licence | voucher | family
  help TEXT NOT NULL DEFAULT '',
  options TEXT NOT NULL DEFAULT '',    -- select: JSON array of choices
  builtin INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0, -- archived fields cannot be added to forms (forms that already use them keep working)
  sort INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT INTO form_fields (id, label, type, builtin, sort) VALUES
  ('fname', 'First name', 'text', 1, 1),
  ('lname', 'Last name', 'text', 1, 2),
  ('email', 'Email', 'email', 1, 3),
  ('phone', 'Phone', 'phone', 1, 4),
  ('residence', 'Place of residence (city / suburb)', 'text', 1, 5),
  ('social', 'Social media handle', 'text', 1, 6),
  ('community', 'Community membership', 'text', 1, 7),
  ('voucher', 'Who can vouch for you in the community?', 'voucher', 1, 8),
  ('notes', 'Anything else we should know?', 'text', 1, 9),
  ('licence', 'Driver''s licence (front and back)', 'licence', 1, 10),
  ('family', 'People coming with you', 'family', 1, 11);

-- Per form link: the title guests see on the page, and the pages + fields (JSON; '' = built from the old `fields` setting).
ALTER TABLE checkin_links ADD COLUMN title TEXT NOT NULL DEFAULT '';
ALTER TABLE checkin_links ADD COLUMN layout TEXT NOT NULL DEFAULT '';

-- Answers to custom fields (latest answer per guest and field). Uploaded files live in private R2.
CREATE TABLE guest_answers (
  guest_id TEXT NOT NULL REFERENCES guests (id) ON DELETE CASCADE,
  field_id TEXT NOT NULL,
  value TEXT NOT NULL DEFAULT '',
  file_r2_key TEXT,
  file_type TEXT,
  link_slug TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (guest_id, field_id)
);

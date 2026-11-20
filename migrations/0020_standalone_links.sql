-- Form links stand on their own. A link (random URL + QR code) is created ahead of time with no form;
-- a form is built separately and assigned to the link, and can be swapped for another form at any time.
-- Many links may point at one form; each link points at one form (or none) at a time.
-- The link keeps its own label, start date, finish date and on/off switch, so it only works inside its window.

CREATE TABLE forms (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,                              -- internal name, only the team sees it
  title TEXT NOT NULL DEFAULT '',                  -- page title guests see
  kind TEXT NOT NULL DEFAULT 'gate',               -- precheck | gate
  event_id TEXT,
  fields TEXT NOT NULL DEFAULT '',                 -- legacy field settings (JSON)
  layout TEXT NOT NULL DEFAULT '',                 -- pages and fields (JSON)
  submit_status TEXT NOT NULL DEFAULT 'pending_review',
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

ALTER TABLE checkin_links ADD COLUMN form_id TEXT;

-- Every existing link becomes a link plus a form with the same settings, so printed QR codes and
-- shared URLs (the slug) keep working exactly as before. The form takes the link's slug as its id.
INSERT INTO forms (id, name, title, kind, event_id, fields, layout, submit_status, created_by, created_at)
  SELECT slug, label, title, kind, event_id, fields, layout, submit_status, created_by, created_at FROM checkin_links;
UPDATE checkin_links SET form_id = slug;

CREATE INDEX checkin_links_form_idx ON checkin_links (form_id);

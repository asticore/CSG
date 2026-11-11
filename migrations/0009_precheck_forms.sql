-- Pre-check forms and screening.
-- Events: custom gate window (minutes before start / after end) and their own Conditions of Entry ('' = standard text).
ALTER TABLE events ADD COLUMN gate_open_before_min INTEGER NOT NULL DEFAULT 360;
ALTER TABLE events ADD COLUMN gate_close_after_min INTEGER NOT NULL DEFAULT 0;
ALTER TABLE events ADD COLUMN conditions TEXT NOT NULL DEFAULT '';

-- Form links: tied to an event, a purpose (precheck = sent ahead of the event, gate = on the day),
-- an optional opening time, and which fields the form asks for (JSON; '' = the full form, as before).
ALTER TABLE checkin_links ADD COLUMN event_id TEXT;
ALTER TABLE checkin_links ADD COLUMN kind TEXT NOT NULL DEFAULT 'gate';
ALTER TABLE checkin_links ADD COLUMN opens_at TEXT;
ALTER TABLE checkin_links ADD COLUMN fields TEXT NOT NULL DEFAULT '';

-- Screening flag set by the review team: '' = not screened yet | cleared | flagged.
ALTER TABLE guests ADD COLUMN screening TEXT NOT NULL DEFAULT '';
ALTER TABLE guests ADD COLUMN screening_by TEXT;
ALTER TABLE guests ADD COLUMN screening_at TEXT;
CREATE INDEX guests_screening_idx ON guests (screening);

-- Every form a guest submitted through (a person can come through several links).
CREATE TABLE guest_forms (
  guest_id TEXT NOT NULL REFERENCES guests (id) ON DELETE CASCADE,
  link_slug TEXT NOT NULL,
  first_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (guest_id, link_slug)
);
CREATE INDEX guest_forms_link_idx ON guest_forms (link_slug);
INSERT OR IGNORE INTO guest_forms (guest_id, link_slug, first_at, last_at)
  SELECT id, link_slug, created_at, created_at FROM guests WHERE link_slug IS NOT NULL AND link_slug != '';

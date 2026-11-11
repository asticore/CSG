-- Events split into view and edit.
--   'events'      = see every event and its details, read only.
--   'events_edit' = create, edit and delete events and assign roles (what 'events' meant before).
-- Everyone who could manage events keeps that: roles and per-person extra pages holding 'events' also get 'events_edit'.
UPDATE access_roles SET pages = json_insert(pages, '$[#]', 'events_edit'), updated_at = datetime('now')
  WHERE EXISTS (SELECT 1 FROM json_each(access_roles.pages) WHERE value = 'events')
    AND NOT EXISTS (SELECT 1 FROM json_each(access_roles.pages) WHERE value = 'events_edit');
INSERT OR IGNORE INTO page_access (subject, page) SELECT subject, 'events_edit' FROM page_access WHERE page = 'events' AND subject LIKE 'user:%';

-- The Private (Labs) placeholder page is gone.
UPDATE access_roles SET pages = (SELECT coalesce(json_group_array(value), '[]') FROM json_each(access_roles.pages) WHERE value <> 'labs')
  WHERE EXISTS (SELECT 1 FROM json_each(access_roles.pages) WHERE value = 'labs');
DELETE FROM page_access WHERE page = 'labs';

-- Protector: a ready-made role for the on-the-ground team. Sees every event and its details but cannot add or change them.
INSERT OR IGNORE INTO access_roles (id, name, description, admin, pages, builtin, sort) VALUES
  ('protector', 'Protector', 'On-the-ground team: sees every event and its details (read only) and uses the gate.', 0, '["events","gate","profile","training"]', 0, 3);

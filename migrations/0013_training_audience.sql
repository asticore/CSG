-- Training modules can be aimed at groups of people. JSON array of targets; '[]' = everyone (as before).
-- Targets: "role:admin" | "role:user" (login role), "type:Volunteer" | "type:Casual" (volunteer profile type),
-- "tag:<tag>" (a profile tag, e.g. tag:Driver) and "event:<role>" (anyone given that role on an event, e.g. event:team).
ALTER TABLE training_modules ADD COLUMN audience TEXT NOT NULL DEFAULT '[]';

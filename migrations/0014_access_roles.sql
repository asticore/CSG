-- Access roles. A super admin (or anyone with the 'roles' permission) builds roles from pages and permissions;
-- people can hold several roles and get the union of them.
--   admin = 1: holders sign in as administrators (admin-only pages and permissions allowed).
--   pages: JSON array of page / permission keys from src/pages.ts; ["*"] = everything (Super admin).
-- Someone with no roles assigned falls back to the built-in role for their login type (Administrator or Volunteer),
-- so nobody loses access when this runs. Per-person extra pages (page_access 'user:<id>') still apply on top.
CREATE TABLE access_roles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  admin INTEGER NOT NULL DEFAULT 0,
  pages TEXT NOT NULL DEFAULT '[]',
  builtin INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE user_roles (
  user_id TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  role_id TEXT NOT NULL REFERENCES access_roles (id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, role_id)
);
CREATE INDEX user_roles_role_idx ON user_roles (role_id);

-- Built-in roles start with exactly what every administrator / every login could open before.
INSERT INTO access_roles (id, name, description, admin, pages, builtin, sort) VALUES
  ('super_admin', 'Super admin', 'Everything, including access roles, backups, the Field Library and Sign in as.', 1, '["*"]', 1, 0),
  ('administrator', 'Administrator', 'Office team.', 1, (SELECT coalesce(json_group_array(page), '[]') FROM page_access WHERE subject = 'role:admin'), 1, 1),
  ('volunteer', 'Volunteer', 'Every volunteer login.', 0, (SELECT coalesce(json_group_array(page), '[]') FROM page_access WHERE subject = 'role:user'), 1, 2);

INSERT INTO user_roles (user_id, role_id)
  SELECT id, CASE WHEN role = 'admin' AND "superAdmin" = 1 THEN 'super_admin' WHEN role = 'admin' THEN 'administrator' ELSE 'volunteer' END FROM "user";

-- Role-wide rows now live in access_roles (Settings -> Access roles edits them there).
DELETE FROM page_access WHERE subject IN ('role:admin', 'role:user');

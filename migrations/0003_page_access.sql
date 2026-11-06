-- Who may open which portal page. subject is 'role:admin' (every administrator) or 'user:<id>' (one person).
-- A page with no rows is visible to the owner only. The owner (ADMIN_EMAIL) always sees every page.
CREATE TABLE page_access (
  page TEXT NOT NULL,
  subject TEXT NOT NULL,
  PRIMARY KEY (page, subject)
);
INSERT INTO page_access (page, subject) VALUES
  ('roster', 'role:admin'), ('oneoff', 'role:admin'), ('staff', 'role:admin'), ('fac', 'role:admin'),
  ('map', 'role:admin'), ('hours', 'role:admin'), ('reviews', 'role:admin'), ('users', 'role:admin'),
  ('settings', 'role:admin');

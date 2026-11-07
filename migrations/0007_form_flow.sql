-- Family members' ages (children under 18 need no licence) and details on movements-log entries
-- (form actions such as "FORM SUBMITTED" with the consent confirmation).
ALTER TABLE guests ADD COLUMN age INTEGER;
ALTER TABLE gate_logs ADD COLUMN detail TEXT;

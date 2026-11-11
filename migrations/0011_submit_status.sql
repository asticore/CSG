-- Per form link: the entry status a NEW person gets when they submit the form.
-- pending_review (default, as before) | approved | conditional. People already on file keep their status,
-- except that someone still pending review moves up to this status. Family members always start pending review.
ALTER TABLE checkin_links ADD COLUMN submit_status TEXT NOT NULL DEFAULT 'pending_review';

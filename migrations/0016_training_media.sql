-- Training modules can show pictures (stored in R2 under training/) and several video links, in order.
-- JSON array of {"kind":"image","key":"training/<hex>.png","caption":""} or {"kind":"video","url":"https://...","caption":""}.
-- The old single video_url column is folded into media the next time a module is saved.
ALTER TABLE training_modules ADD COLUMN media TEXT NOT NULL DEFAULT '[]';

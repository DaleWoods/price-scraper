-- How many times one night's job has been begun. A restart can cut it off part
-- way, and it is then begun again; if it is the job itself that brings the app
-- down, it must not go on doing so until morning.
ALTER TABLE scheduled_jobs ADD COLUMN IF NOT EXISTS goes INTEGER NOT NULL DEFAULT 0;

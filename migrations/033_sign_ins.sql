-- Everyone who uses the app signs in as themselves.
--
-- There was one password for the whole app. Whoever knew it could do anything,
-- nobody could tell who had done what, and somebody who left still knew it.
--
-- The users table has been here since the first migration and never held anybody.
-- An 'admin' can do everything. A 'member' can do everything except change
-- settings and delete (middleware/permissions.ts says exactly what).

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
UPDATE users SET role = 'member' WHERE role <> 'admin';
UPDATE users SET display_name = email WHERE display_name IS NULL;
ALTER TABLE users ALTER COLUMN role SET DEFAULT 'member';
ALTER TABLE users ALTER COLUMN display_name SET NOT NULL;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'member'));

-- The one-time link a person chooses their password with. The app sends no
-- email, so an Admin passes the link on. Only a hash of it is kept: reading this
-- table is not enough to use one.
ALTER TABLE users ADD COLUMN IF NOT EXISTS link_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS link_expires_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS users_link_idx ON users (link_hash) WHERE link_hash IS NOT NULL;

-- Who is signed in, one row for each browser. They are kept here rather than in
-- a signed cookie so that removing somebody signs them out at once.
CREATE TABLE IF NOT EXISTS user_sessions (
    token_hash TEXT        PRIMARY KEY,
    user_id    BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS user_sessions_user_idx ON user_sessions (user_id);

-- The app password (APP_PASSWORD) makes the first Admin and does nothing after
-- that. A hash of the one that was used is kept, so that a new one can be told
-- from it: changing it in the hosting settings is the way back in for an Admin
-- who is locked out, and the old one must not be, since people know it.
CREATE TABLE IF NOT EXISTS app_password_used (
    only_row      BOOLEAN     PRIMARY KEY DEFAULT TRUE CHECK (only_row),
    password_hash TEXT        NOT NULL,
    used_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Who changed, deleted or started what. The name is written down as it was at
-- the time, so it still says who after they have been removed.
CREATE TABLE IF NOT EXISTS activity (
    id          BIGSERIAL   PRIMARY KEY,
    happened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    user_id     BIGINT      REFERENCES users(id) ON DELETE SET NULL,
    user_name   TEXT        NOT NULL,
    what        TEXT        NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_newest_idx ON activity (happened_at DESC);

-- The same for each check and each uploaded list, shown beside it.
ALTER TABLE scrape_runs    ADD COLUMN IF NOT EXISTS started_by TEXT;
ALTER TABLE lookup_batches ADD COLUMN IF NOT EXISTS started_by TEXT;

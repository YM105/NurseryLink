-- NurseryLink database schema for Neon serverless PostgreSQL.
-- Run once (and safely again) by setup-db.mjs with the Neon OWNER connection.
-- The four service roles are created by setup-db.mjs (their passwords are
-- generated at deploy time and never stored in the repository).
-- Constraints enforce the business rules in the database itself:
--   * no overlapping active absences (EXCLUDE)
--   * one daily update per child per day (UNIQUE)
--   * nap end after nap start (CHECK)

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ---------- shared tables ----------
CREATE TABLE IF NOT EXISTS users (
  id          text PRIMARY KEY,                       -- Amazon Cognito "sub"
  email       text NOT NULL UNIQUE,
  name        text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  phone       text,
  role        text NOT NULL CHECK (role IN ('parent', 'teacher')),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS classes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL UNIQUE,
  teacher_id  text NOT NULL REFERENCES users(id) ON UPDATE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS children (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name           text NOT NULL,
  date_of_birth  date NOT NULL,
  class_id       uuid NOT NULL REFERENCES classes(id),
  child_code     text NOT NULL UNIQUE CHECK (child_code ~ '^[A-Z0-9]{6}$')
);

CREATE TABLE IF NOT EXISTS parent_child (
  parent_id  text NOT NULL REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE,
  child_id   uuid NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  linked_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (parent_id, child_id)
);

CREATE TABLE IF NOT EXISTS security_events (
  id           bigserial PRIMARY KEY,
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  service      text NOT NULL,
  event_type   text NOT NULL,
  user_id      text,
  ip           text,
  request_id   text,
  detail       jsonb
);
CREATE INDEX IF NOT EXISTS security_events_type_time ON security_events (event_type, occurred_at);

-- ---------- S1 Daily Updates (updates_svc) ----------
CREATE TABLE IF NOT EXISTS daily_updates (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  child_id          uuid NOT NULL REFERENCES children(id),
  class_id          uuid NOT NULL REFERENCES classes(id),
  update_date       date NOT NULL,
  status            text NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft', 'Published')),
  meals             jsonb NOT NULL,
  nap_start         time,
  nap_end           time,
  activities        jsonb NOT NULL DEFAULT '[]',
  mood              text NOT NULL CHECK (mood IN ('happy', 'calm', 'tired', 'upset')),
  notes_ciphertext  text,                                  -- encrypted with S1's KMS key
  absence_check     text NOT NULL DEFAULT 'verified' CHECK (absence_check IN ('verified', 'unverified')),
  absence_flag      boolean NOT NULL DEFAULT false,         -- set by absence events from S3
  created_by        text NOT NULL REFERENCES users(id) ON UPDATE CASCADE,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  published_at      timestamptz,
  CONSTRAINT one_update_per_child_per_day UNIQUE (child_id, update_date),
  CONSTRAINT nap_end_after_start CHECK (nap_start IS NULL OR nap_end IS NULL OR nap_end > nap_start)
);

CREATE TABLE IF NOT EXISTS update_edits (
  id         bigserial PRIMARY KEY,
  update_id  uuid NOT NULL REFERENCES daily_updates(id) ON DELETE CASCADE,
  edited_by  text NOT NULL REFERENCES users(id) ON UPDATE CASCADE,
  edited_at  timestamptz NOT NULL DEFAULT now(),
  changes    jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS processed_events (
  event_id      uuid PRIMARY KEY,
  processed_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------- S2 Announcements and Calendar (calendar_svc) ----------
CREATE TABLE IF NOT EXISTS announcements (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id    uuid NOT NULL REFERENCES classes(id),
  title       text NOT NULL CHECK (length(title) BETWEEN 3 AND 120),
  body        text NOT NULL CHECK (length(body) <= 2000),
  urgent      boolean NOT NULL DEFAULT false,
  status      text NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft', 'Scheduled', 'Published', 'Expired')),
  publish_at  timestamptz,
  expires_at  timestamptz,
  created_by  text NOT NULL REFERENCES users(id) ON UPDATE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT expiry_after_publish CHECK (expires_at IS NULL OR publish_at IS NULL OR expires_at > publish_at)
);
CREATE INDEX IF NOT EXISTS announcements_class_status ON announcements (class_id, status);

CREATE TABLE IF NOT EXISTS announcement_reads (
  announcement_id  uuid NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  parent_id        text NOT NULL REFERENCES users(id) ON UPDATE CASCADE,
  read_at          timestamptz NOT NULL DEFAULT now(),
  confirmed_at     timestamptz,
  PRIMARY KEY (announcement_id, parent_id)
);

CREATE TABLE IF NOT EXISTS calendar_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id     uuid NOT NULL REFERENCES classes(id),
  title        text NOT NULL CHECK (length(title) BETWEEN 3 AND 80),
  description  text CHECK (description IS NULL OR length(description) <= 500),
  event_date   date NOT NULL,
  type         text NOT NULL CHECK (type IN ('event', 'closure')),
  created_by   text NOT NULL REFERENCES users(id) ON UPDATE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS calendar_events_date ON calendar_events (event_date);

CREATE TABLE IF NOT EXISTS public_holidays (
  holiday_date  date PRIMARY KEY,
  name          text NOT NULL,
  year          int NOT NULL,
  fetched_at    timestamptz NOT NULL DEFAULT now()
);

-- ---------- S3 Attendance and Absences (attendance_svc) ----------
CREATE TABLE IF NOT EXISTS absences (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  child_id            uuid NOT NULL REFERENCES children(id),
  class_id            uuid NOT NULL REFERENCES classes(id),
  start_date          date NOT NULL,
  end_date            date NOT NULL,
  reason              text NOT NULL CHECK (reason IN ('sick', 'family', 'travel', 'other')),
  note_ciphertext     text,                                -- encrypted with S3's KMS key
  nursery_days        int NOT NULL CHECK (nursery_days BETWEEN 1 AND 10),
  late                boolean NOT NULL DEFAULT false,
  status              text NOT NULL DEFAULT 'Reported' CHECK (status IN ('Reported', 'Acknowledged', 'Cancelled')),
  closed_days_source  text NOT NULL CHECK (closed_days_source IN ('S2', 'fallback')),
  reported_by         text NOT NULL REFERENCES users(id) ON UPDATE CASCADE,
  reported_at         timestamptz NOT NULL DEFAULT now(),
  acknowledged_by     text REFERENCES users(id) ON UPDATE CASCADE,
  acknowledged_at     timestamptz,
  cancelled_at        timestamptz,
  CONSTRAINT end_on_or_after_start CHECK (end_date >= start_date)
);
DO $$ BEGIN
  ALTER TABLE absences ADD CONSTRAINT absences_no_overlap
    EXCLUDE USING gist (child_id WITH =, daterange(start_date, end_date, '[]') WITH &&)
    WHERE (status IN ('Reported', 'Acknowledged'));
EXCEPTION WHEN duplicate_object THEN NULL; WHEN duplicate_table THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS absences_class_dates ON absences (class_id, start_date, end_date);

CREATE TABLE IF NOT EXISTS follow_ups (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  child_id    uuid NOT NULL REFERENCES children(id),
  class_id    uuid NOT NULL REFERENCES classes(id),
  from_date   date NOT NULL,
  sick_days   int NOT NULL CHECK (sick_days >= 3),
  status      text NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'Done')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  done_by     text REFERENCES users(id) ON UPDATE CASCADE,
  done_at     timestamptz,
  CONSTRAINT one_flag_per_streak UNIQUE (child_id, from_date)
);

CREATE TABLE IF NOT EXISTS teacher_notifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id    uuid NOT NULL REFERENCES classes(id),
  child_id    uuid NOT NULL REFERENCES children(id),
  absence_id  uuid NOT NULL UNIQUE REFERENCES absences(id),
  message     text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  read_at     timestamptz
);

-- ---------- user ids follow Amazon Cognito ----------
-- users.id is the Cognito "sub". If the user pool is ever created again (for example after
-- resetting Floci) a teacher gets a new sub; ON UPDATE CASCADE lets the seed move the id and
-- keeps every row that points at that user (classes, announcements, absences, ...).
-- This block upgrades databases created before the rule was added (safe to run again).
DO $$
DECLARE fk record;
BEGIN
  FOR fk IN
    SELECT c.conname, c.conrelid::regclass AS tbl, pg_get_constraintdef(c.oid) AS def
    FROM pg_constraint c
    WHERE c.contype = 'f' AND c.confrelid = 'users'::regclass AND c.confupdtype <> 'c'
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I %s ON UPDATE CASCADE',
                   fk.tbl, fk.conname, fk.conname, fk.def);
  END LOOP;
END $$;

-- ---------- least privilege: one database role per service ----------
-- Full access to its own tables, read only on shared tables, no DROP or TRUNCATE.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO updates_svc, calendar_svc, attendance_svc, attendance_notify;

-- S1: owns the shared login, so it may add users and parent links.
GRANT SELECT, INSERT, UPDATE, DELETE ON daily_updates TO updates_svc;
GRANT SELECT, INSERT ON update_edits, processed_events TO updates_svc;
GRANT SELECT, INSERT ON users, parent_child TO updates_svc;
GRANT SELECT ON classes, children TO updates_svc;
GRANT SELECT, INSERT ON security_events TO updates_svc;  -- SELECT for the login lockout fallback
GRANT USAGE, SELECT ON SEQUENCE update_edits_id_seq, security_events_id_seq TO updates_svc;

-- S2
GRANT SELECT, INSERT, UPDATE, DELETE ON announcements, calendar_events TO calendar_svc;
GRANT SELECT, INSERT, UPDATE ON announcement_reads, public_holidays TO calendar_svc;
GRANT SELECT ON classes, children, parent_child TO calendar_svc;
GRANT SELECT (id, name, role) ON users TO calendar_svc;
GRANT INSERT ON security_events TO calendar_svc;
GRANT USAGE, SELECT ON SEQUENCE security_events_id_seq TO calendar_svc;

-- S3 (no DELETE on absences: cancelling is a status change)
GRANT SELECT, INSERT, UPDATE ON absences, follow_ups TO attendance_svc;
GRANT SELECT, UPDATE ON teacher_notifications TO attendance_svc;
GRANT SELECT ON classes, children, parent_child TO attendance_svc;
GRANT SELECT (id, name, role) ON users TO attendance_svc;
GRANT INSERT ON security_events TO attendance_svc;
GRANT USAGE, SELECT ON SEQUENCE security_events_id_seq TO attendance_svc;

-- S3 Notify Lambda: can only add teacher notifications.
GRANT SELECT, INSERT ON teacher_notifications TO attendance_notify;
GRANT SELECT (id, name, class_id) ON children TO attendance_notify;
GRANT INSERT ON security_events TO attendance_notify;
GRANT USAGE, SELECT ON SEQUENCE security_events_id_seq TO attendance_notify;

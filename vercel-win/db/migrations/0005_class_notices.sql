-- Additive only. Class-notice settings, per-type send log, and Resend delivery events.
-- Registration, payment, signup, and the earlier send log are left untouched.
-- Earlier 11/30 send rows stay in place and are only read as the class-notice type.

CREATE TABLE IF NOT EXISTS class_notice_configs (
  id TEXT PRIMARY KEY,
  session_key TEXT NOT NULL,
  notice_type TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  join_target TEXT NOT NULL DEFAULT '',
  auto_send INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS class_notice_configs_lookup
  ON class_notice_configs (session_key, notice_type, created_at);

CREATE TABLE IF NOT EXISTS class_notice_dispatches (
  id TEXT PRIMARY KEY,
  session_key TEXT NOT NULL,
  notice_type TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT,
  mode TEXT NOT NULL,
  resend_id TEXT,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS class_notice_dispatches_once
  ON class_notice_dispatches (session_key, notice_type, email)
  WHERE mode = 'send';

CREATE TABLE IF NOT EXISTS email_events (
  id TEXT PRIMARY KEY,
  resend_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  recipient TEXT,
  occurred_at TEXT NOT NULL,
  source TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS email_events_resend_idx
  ON email_events (resend_id, occurred_at);

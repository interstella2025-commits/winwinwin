-- Additive only. Stores the Resend webhook signing secret created by the admin button.
-- Registration, payment, signup, notice, and earlier send-log tables are left untouched.

CREATE TABLE IF NOT EXISTS resend_webhook_settings (
  id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL,
  webhook_id TEXT NOT NULL,
  signing_secret TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS resend_webhook_settings_endpoint_idx
  ON resend_webhook_settings (endpoint, created_at);

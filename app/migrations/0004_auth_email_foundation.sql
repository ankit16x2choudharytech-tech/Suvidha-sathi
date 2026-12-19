-- Phase 1/2 shared authentication and transactional email foundation.
-- Additive only. OTP values and session tokens are never stored in plaintext.

CREATE TABLE IF NOT EXISTS otp_challenges (
  id TEXT PRIMARY KEY,
  email_normalized TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('owner_registration', 'owner_login', 'staff_invite', 'customer_action')),
  code_hash TEXT NOT NULL,
  context_json TEXT NOT NULL DEFAULT '{}',
  tenant_id TEXT REFERENCES tenants(id) ON DELETE CASCADE,
  service_point_id TEXT REFERENCES service_points(id) ON DELETE CASCADE,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  expires_at TEXT NOT NULL,
  resend_after TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_otp_email_purpose_created
  ON otp_challenges(email_normalized, purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_otp_expiry ON otp_challenges(expires_at, consumed_at);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('owner', 'customer')),
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  tenant_id TEXT REFERENCES tenants(id) ON DELETE CASCADE,
  email_normalized TEXT NOT NULL,
  service_point_id TEXT REFERENCES service_points(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (
    (subject_type = 'owner' AND user_id IS NOT NULL AND service_point_id IS NULL) OR
    (subject_type = 'customer' AND user_id IS NULL AND service_point_id IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id, expires_at, revoked_at);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_customer ON auth_sessions(service_point_id, email_normalized, expires_at, revoked_at);

CREATE TABLE IF NOT EXISTS auth_rate_limits (
  identifier_hash TEXT NOT NULL,
  action TEXT NOT NULL,
  window_started_at TEXT NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  blocked_until TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (identifier_hash, action)
);
CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_blocked ON auth_rate_limits(blocked_until);

CREATE TABLE IF NOT EXISTS email_delivery_logs (
  id TEXT PRIMARY KEY,
  recipient_hash TEXT NOT NULL,
  purpose TEXT NOT NULL,
  provider TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sent', 'failed')),
  provider_message_id TEXT,
  failure_code TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_email_delivery_created ON email_delivery_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_delivery_recipient ON email_delivery_logs(recipient_hash, created_at DESC);

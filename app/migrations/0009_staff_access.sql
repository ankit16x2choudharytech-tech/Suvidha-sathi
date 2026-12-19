-- Staff access: extend hashed sessions with a membership-bound staff subject.
-- Existing owner/customer sessions are copied without changing their tokens.
DROP INDEX IF EXISTS idx_auth_sessions_user;
DROP INDEX IF EXISTS idx_auth_sessions_customer;
ALTER TABLE auth_sessions RENAME TO auth_sessions_0004;

CREATE TABLE auth_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('owner', 'staff', 'customer')),
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  tenant_id TEXT REFERENCES tenants(id) ON DELETE CASCADE,
  membership_id TEXT REFERENCES tenant_memberships(id) ON DELETE CASCADE,
  email_normalized TEXT NOT NULL,
  service_point_id TEXT REFERENCES service_points(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (
    (subject_type = 'owner' AND user_id IS NOT NULL AND tenant_id IS NOT NULL AND membership_id IS NULL AND service_point_id IS NULL) OR
    (subject_type = 'staff' AND user_id IS NOT NULL AND tenant_id IS NOT NULL AND membership_id IS NOT NULL AND service_point_id IS NULL) OR
    (subject_type = 'customer' AND user_id IS NULL AND tenant_id IS NOT NULL AND membership_id IS NULL AND service_point_id IS NOT NULL)
  )
);

INSERT INTO auth_sessions (
  id, token_hash, subject_type, user_id, tenant_id, membership_id, email_normalized,
  service_point_id, expires_at, last_seen_at, revoked_at, created_at
)
SELECT id, token_hash, subject_type, user_id, tenant_id, NULL, email_normalized,
       service_point_id, expires_at, last_seen_at, revoked_at, created_at
FROM auth_sessions_0004;

DROP TABLE auth_sessions_0004;
CREATE INDEX idx_auth_sessions_user ON auth_sessions(user_id, expires_at, revoked_at);
CREATE INDEX idx_auth_sessions_customer ON auth_sessions(service_point_id, email_normalized, expires_at, revoked_at);
CREATE INDEX idx_auth_sessions_staff ON auth_sessions(membership_id, tenant_id, expires_at, revoked_at);

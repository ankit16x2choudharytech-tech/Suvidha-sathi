-- Global platform administration is separate from tenant owner/staff memberships.
ALTER TABLE tenants ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0 CHECK(is_demo IN (0,1));
UPDATE tenants SET is_demo=1 WHERE slug IN ('demo-restaurant','demo-hotel');
-- Admin identities are provisioned out-of-band; public registration never grants platform access.
CREATE TABLE IF NOT EXISTS platform_admins (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended')),
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_platform_admins_status ON platform_admins(status,created_at DESC);

CREATE TABLE IF NOT EXISTS platform_admin_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_platform_admin_sessions_user ON platform_admin_sessions(user_id,expires_at,revoked_at);
CREATE INDEX IF NOT EXISTS idx_platform_admin_sessions_expiry ON platform_admin_sessions(expires_at,revoked_at);
CREATE INDEX IF NOT EXISTS idx_platform_audit_created ON audit_logs(created_at DESC) WHERE tenant_id IS NULL;

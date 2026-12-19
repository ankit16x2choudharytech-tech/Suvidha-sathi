-- PDR Part 23: tenant/branch/role-scoped in-app notifications and retryable transactional email.
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES branches(id) ON DELETE CASCADE,
  recipient_membership_id TEXT NOT NULL REFERENCES tenant_memberships(id) ON DELETE CASCADE,
  event_key TEXT NOT NULL,
  event_type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  href TEXT NOT NULL DEFAULT '/notifications',
  read_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id,event_key,recipient_membership_id)
);
CREATE INDEX IF NOT EXISTS idx_notifications_inbox ON notifications(tenant_id,recipient_membership_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(tenant_id,recipient_membership_id,read_at,created_at DESC);

CREATE TABLE IF NOT EXISTS notification_preferences (
  membership_id TEXT PRIMARY KEY REFERENCES tenant_memberships(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email_enabled INTEGER NOT NULL DEFAULT 0 CHECK(email_enabled IN (0,1)),
  browser_enabled INTEGER NOT NULL DEFAULT 1 CHECK(browser_enabled IN (0,1)),
  voice_enabled INTEGER NOT NULL DEFAULT 0 CHECK(voice_enabled IN (0,1)),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_notification_preferences_tenant ON notification_preferences(tenant_id,email_enabled);

CREATE TABLE IF NOT EXISTS notification_email_outbox (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  notification_id TEXT NOT NULL UNIQUE REFERENCES notifications(id) ON DELETE CASCADE,
  recipient_membership_id TEXT NOT NULL REFERENCES tenant_memberships(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','processing','sent','failed','abandoned')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
  next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT,
  failure_code TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_notification_email_retry ON notification_email_outbox(status,next_attempt_at,created_at);
CREATE INDEX IF NOT EXISTS idx_notification_email_tenant ON notification_email_outbox(tenant_id,status,created_at DESC);

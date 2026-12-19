-- Tenant-scoped Razorpay credentials are AES-GCM encrypted with AUTH_SECRET.
-- Only key ID and enabled state are visible to owner UI; secrets are never read back.
CREATE TABLE IF NOT EXISTS payment_gateway_accounts (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK(provider='razorpay'),
  key_id TEXT NOT NULL,
  credentials_ciphertext TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS razorpay_payment_attempts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  provider_order_id TEXT,
  receipt TEXT NOT NULL,
  amount_paise INTEGER NOT NULL CHECK(amount_paise>0),
  currency TEXT NOT NULL CHECK(currency='INR'),
  status TEXT NOT NULL DEFAULT 'creating' CHECK(status IN ('creating','created','captured','failed','create_failed')),
  idempotency_key TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id,order_id),
  UNIQUE(provider_order_id),
  UNIQUE(tenant_id,idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_razorpay_attempt_tenant_status ON razorpay_payment_attempts(tenant_id,status,created_at DESC);

CREATE TABLE IF NOT EXISTS payment_gateway_webhook_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK(provider='razorpay'),
  provider_event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  processed_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(provider,provider_event_id)
);
CREATE INDEX IF NOT EXISTS idx_gateway_webhook_tenant_time ON payment_gateway_webhook_events(tenant_id,processed_at DESC);

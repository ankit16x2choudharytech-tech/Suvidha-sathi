-- Verified customer profile and durable invoice-email delivery queue.
CREATE TABLE IF NOT EXISTS customer_profiles (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  customer_key_hash TEXT NOT NULL,
  email_normalized TEXT NOT NULL,
  display_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, customer_key_hash)
);

ALTER TABLE orders ADD COLUMN customer_id TEXT REFERENCES customer_profiles(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_orders_customer_id ON orders(tenant_id, customer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS invoice_email_jobs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','done','failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count BETWEEN 0 AND 20),
  next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_attempt_at TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, order_id)
);

CREATE TABLE IF NOT EXISTS invoice_email_deliveries (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  recipient_email_normalized TEXT NOT NULL,
  recipient_name TEXT,
  subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  provider_message_id TEXT,
  failure_code TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, order_id)
);

CREATE TRIGGER IF NOT EXISTS orders_paid_invoice_email_queue
AFTER UPDATE OF payment_status ON orders
WHEN NEW.payment_status='paid' AND OLD.payment_status<> 'paid' AND NEW.status<> 'cancelled'
BEGIN
  INSERT OR IGNORE INTO invoice_email_jobs(id,tenant_id,order_id)
  VALUES(lower(hex(randomblob(16))),NEW.tenant_id,NEW.id);
END;

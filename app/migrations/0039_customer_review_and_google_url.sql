-- Customer feedback and branch-level Google review configuration.
ALTER TABLE business_settings ADD COLUMN google_review_url TEXT NOT NULL DEFAULT '';
ALTER TABLE branches ADD COLUMN google_review_url TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS customer_feedback (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES branches(id) ON DELETE SET NULL,
  service_point_id TEXT REFERENCES service_points(id) ON DELETE SET NULL,
  order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
  customer_key_hash TEXT NOT NULL,
  rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
  feedback TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, order_id, customer_key_hash)
);

CREATE INDEX IF NOT EXISTS idx_customer_feedback_tenant_created
  ON customer_feedback(tenant_id, created_at DESC);

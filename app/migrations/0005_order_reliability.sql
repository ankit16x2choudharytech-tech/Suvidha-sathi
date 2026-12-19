-- Retry-safe order submission and atomic tenant-scoped order numbering.
ALTER TABLE orders ADD COLUMN idempotency_key TEXT;
ALTER TABLE orders ADD COLUMN request_hash TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_tenant_idempotency
  ON orders(tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS order_counters (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  next_order_number INTEGER NOT NULL DEFAULT 1 CHECK(next_order_number > 0),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO order_counters (tenant_id, next_order_number)
SELECT t.id, COALESCE(MAX(o.order_number), 0) + 1
FROM tenants t
LEFT JOIN orders o ON o.tenant_id = t.id
GROUP BY t.id
ON CONFLICT(tenant_id) DO NOTHING;

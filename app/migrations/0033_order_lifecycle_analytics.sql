-- Record trustworthy order status transition times for forward-looking preparation analytics.
-- Historical transition times cannot be reconstructed; existing orders receive an initial event only.
CREATE TABLE IF NOT EXISTS order_status_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT NOT NULL CHECK(to_status IN ('received','preparing','ready','served','cancelled')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(order_id,tenant_id) REFERENCES orders(id,tenant_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_order_status_events_order ON order_status_events(tenant_id,order_id,created_at);
CREATE INDEX IF NOT EXISTS idx_order_status_events_tenant_time ON order_status_events(tenant_id,to_status,created_at);

INSERT INTO order_status_events(id,tenant_id,order_id,from_status,to_status,created_at)
SELECT lower(hex(randomblob(16))),tenant_id,id,NULL,'received',created_at FROM orders
WHERE NOT EXISTS (SELECT 1 FROM order_status_events e WHERE e.tenant_id=orders.tenant_id AND e.order_id=orders.id);


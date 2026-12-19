-- Cashier discount requests are immutable decisions with branch-scoped approval.
CREATE TABLE IF NOT EXISTS discount_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  requested_by_membership_id TEXT NOT NULL REFERENCES tenant_memberships(id) ON DELETE RESTRICT,
  decided_by_membership_id TEXT REFERENCES tenant_memberships(id) ON DELETE RESTRICT,
  amount_paise INTEGER NOT NULL CHECK(amount_paise > 0),
  idempotency_key TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(length(trim(reason)) >= 3 AND length(reason) <= 300),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','withdrawn')),
  decision_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  decided_at TEXT,
  CHECK((status = 'pending' AND decided_at IS NULL AND decided_by_membership_id IS NULL) OR (status != 'pending' AND decided_at IS NOT NULL)),
  UNIQUE(tenant_id, idempotency_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_discount_one_pending_order
  ON discount_requests(tenant_id, order_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_discount_branch_queue
  ON discount_requests(tenant_id, branch_id, status, created_at DESC);

INSERT OR IGNORE INTO permissions (id, permission_key, module, description) VALUES
  ('perm.discount.request', 'discount.request', 'pos', 'Request a discount on an unpaid bill'),
  ('perm.discount.approve', 'discount.approve', 'pos', 'Approve or reject branch discount requests');
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role.cashier', id FROM permissions WHERE permission_key = 'discount.request';
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT role_id, (SELECT id FROM permissions WHERE permission_key = 'discount.request')
FROM role_permissions WHERE permission_id = (SELECT id FROM permissions WHERE permission_key = 'payments.manage')
  AND role_id IN ('role.branch_manager','role.restaurant_manager','role.hotel_manager','role.owner');
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT role_id, (SELECT id FROM permissions WHERE permission_key = 'discount.approve')
FROM role_permissions WHERE permission_id = (SELECT id FROM permissions WHERE permission_key = 'payments.manage')
  AND role_id IN ('role.branch_manager','role.restaurant_manager','role.hotel_manager','role.owner');

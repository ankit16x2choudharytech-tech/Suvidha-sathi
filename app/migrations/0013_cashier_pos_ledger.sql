-- Cashier POS: branch-bound shifts and append-only cash payment/refund ledger.
ALTER TABLE orders ADD COLUMN discount_paise INTEGER NOT NULL DEFAULT 0 CHECK(discount_paise >= 0);
ALTER TABLE orders ADD COLUMN discount_reason TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS cashier_shifts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  membership_id TEXT NOT NULL REFERENCES tenant_memberships(id) ON DELETE RESTRICT,
  opening_float_paise INTEGER NOT NULL DEFAULT 0 CHECK(opening_float_paise >= 0),
  closing_cash_paise INTEGER CHECK(closing_cash_paise >= 0),
  expected_cash_paise INTEGER CHECK(expected_cash_paise >= 0),
  variance_paise INTEGER,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed')),
  opened_at TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at TEXT,
  CHECK((status = 'open' AND closed_at IS NULL) OR (status = 'closed' AND closed_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cashier_one_open_shift
  ON cashier_shifts(tenant_id, branch_id, membership_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_cashier_shifts_branch_time
  ON cashier_shifts(tenant_id, branch_id, opened_at DESC);

CREATE TABLE IF NOT EXISTS payment_transactions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  shift_id TEXT REFERENCES cashier_shifts(id) ON DELETE RESTRICT,
  recorded_by_membership_id TEXT NOT NULL REFERENCES tenant_memberships(id) ON DELETE RESTRICT,
  transaction_type TEXT NOT NULL CHECK(transaction_type IN ('payment','refund')),
  payment_method TEXT NOT NULL CHECK(payment_method IN ('cash')),
  amount_paise INTEGER NOT NULL CHECK(amount_paise > 0),
  related_payment_id TEXT REFERENCES payment_transactions(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL,
  reference TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, idempotency_key),
  CHECK((transaction_type = 'payment' AND related_payment_id IS NULL) OR (transaction_type = 'refund' AND related_payment_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_payment_order_history
  ON payment_transactions(tenant_id, order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_shift_summary
  ON payment_transactions(tenant_id, shift_id, transaction_type, created_at);

INSERT OR IGNORE INTO permissions (id, permission_key, module, description) VALUES
  ('perm.payments.read', 'payments.read', 'pos', 'View bills, invoices and payment history'),
  ('perm.payments.manage', 'payments.manage', 'pos', 'Collect cash payments, record cash refunds and manage cashier shifts');
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role.owner', id FROM permissions WHERE permission_key IN ('payments.read','payments.manage');
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role.branch_manager', id FROM permissions WHERE permission_key IN ('payments.read','payments.manage');
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role.restaurant_manager', id FROM permissions WHERE permission_key IN ('payments.read','payments.manage');
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role.hotel_manager', id FROM permissions WHERE permission_key IN ('payments.read','payments.manage');
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role.cashier', id FROM permissions WHERE permission_key IN ('payments.read','payments.manage');

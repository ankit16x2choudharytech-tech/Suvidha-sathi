-- Keep the existing cash ledger intact. Store non-cash/manual and future gateway tenders in a separate ledger.
-- This avoids rebuilding the self-referencing cash/refund table and risking historical financial rows.
CREATE TABLE IF NOT EXISTS manual_payment_transactions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  shift_id TEXT REFERENCES cashier_shifts(id) ON DELETE RESTRICT,
  recorded_by_membership_id TEXT REFERENCES tenant_memberships(id) ON DELETE RESTRICT,
  transaction_type TEXT NOT NULL CHECK(transaction_type IN ('payment','refund')),
  payment_method TEXT NOT NULL CHECK(payment_method IN ('upi','card','bank_transfer','other','online')),
  amount_paise INTEGER NOT NULL CHECK(amount_paise > 0),
  related_payment_id TEXT REFERENCES manual_payment_transactions(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL,
  reference TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  gateway_verified INTEGER NOT NULL DEFAULT 0 CHECK(gateway_verified IN (0,1)),
  provider TEXT,
  provider_order_id TEXT,
  provider_payment_id TEXT,
  settled_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id,idempotency_key),
  CHECK((transaction_type='payment' AND related_payment_id IS NULL) OR (transaction_type='refund' AND related_payment_id IS NOT NULL)),
  CHECK((recorded_by_membership_id IS NOT NULL) OR (payment_method='online' AND gateway_verified=1 AND provider IS NOT NULL AND provider_payment_id IS NOT NULL)),
  CHECK(gateway_verified=0 OR (payment_method='online' AND provider IS NOT NULL AND provider_payment_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_manual_payment_order_history ON manual_payment_transactions(tenant_id,order_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_manual_payment_branch_method_time ON manual_payment_transactions(tenant_id,branch_id,payment_method,created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_manual_payment_provider_id ON manual_payment_transactions(provider,provider_payment_id) WHERE provider_payment_id IS NOT NULL;
CREATE TRIGGER manual_payment_transactions_no_update BEFORE UPDATE ON manual_payment_transactions
BEGIN SELECT RAISE(ABORT,'Payment ledger entries are immutable'); END;
CREATE TRIGGER manual_payment_transactions_no_delete BEFORE DELETE ON manual_payment_transactions
BEGIN SELECT RAISE(ABORT,'Payment ledger entries are immutable'); END;

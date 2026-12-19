-- Provider-side Razorpay refunds. Pending/submitting refunds reserve refundable balance.
CREATE TABLE IF NOT EXISTS razorpay_refunds (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  original_transaction_id TEXT NOT NULL REFERENCES manual_payment_transactions(id) ON DELETE RESTRICT,
  provider_payment_id TEXT NOT NULL,
  provider_refund_id TEXT,
  amount_paise INTEGER NOT NULL CHECK(amount_paise > 0),
  status TEXT NOT NULL DEFAULT 'submitting' CHECK(status IN ('submitting','pending','processed','failed')),
  idempotency_key TEXT NOT NULL,
  reason TEXT NOT NULL,
  requested_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  requested_by_membership_id TEXT NOT NULL REFERENCES tenant_memberships(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id,idempotency_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_razorpay_refund_provider_id ON razorpay_refunds(provider_refund_id) WHERE provider_refund_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_razorpay_refund_payment ON razorpay_refunds(tenant_id,provider_payment_id,status,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_razorpay_refund_tenant_time ON razorpay_refunds(tenant_id,created_at DESC);

CREATE TRIGGER IF NOT EXISTS razorpay_refunds_identity_immutable
BEFORE UPDATE ON razorpay_refunds
WHEN NEW.id<>OLD.id OR NEW.tenant_id<>OLD.tenant_id OR NEW.branch_id<>OLD.branch_id OR NEW.order_id<>OLD.order_id
  OR NEW.original_transaction_id<>OLD.original_transaction_id OR NEW.provider_payment_id<>OLD.provider_payment_id
  OR NEW.amount_paise<>OLD.amount_paise OR NEW.idempotency_key<>OLD.idempotency_key OR NEW.reason<>OLD.reason
  OR NEW.requested_by_user_id<>OLD.requested_by_user_id OR NEW.requested_by_membership_id<>OLD.requested_by_membership_id
  OR (OLD.provider_refund_id IS NOT NULL AND NEW.provider_refund_id IS NOT OLD.provider_refund_id)
  OR (OLD.status='pending' AND NEW.status='submitting')
  OR (OLD.status IN ('processed','failed') AND NEW.status<>OLD.status)
BEGIN SELECT RAISE(ABORT,'Razorpay refund identity and final states are immutable'); END;
CREATE TRIGGER IF NOT EXISTS razorpay_refunds_no_delete
BEFORE DELETE ON razorpay_refunds
BEGIN SELECT RAISE(ABORT,'Razorpay refund requests cannot be deleted'); END;

-- Imported provider settlement reports. This records Razorpay settlement status/UTR,
-- not independent confirmation that the merchant bank statement contains the credit.
CREATE TABLE IF NOT EXISTS razorpay_settlement_recon_runs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  report_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'processing' CHECK(status IN ('processing','completed','failed')),
  item_count INTEGER NOT NULL DEFAULT 0 CHECK(item_count>=0),
  matched_count INTEGER NOT NULL DEFAULT 0 CHECK(matched_count>=0),
  unmatched_count INTEGER NOT NULL DEFAULT 0 CHECK(unmatched_count>=0),
  amount_paise INTEGER NOT NULL DEFAULT 0,
  debit_paise INTEGER NOT NULL DEFAULT 0,
  credit_paise INTEGER NOT NULL DEFAULT 0,
  fee_paise INTEGER NOT NULL DEFAULT 0,
  tax_paise INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_razorpay_recon_run_tenant_date ON razorpay_settlement_recon_runs(tenant_id,report_date DESC,created_at DESC);

CREATE TABLE IF NOT EXISTS razorpay_settlement_recon_rows (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES razorpay_settlement_recon_runs(id) ON DELETE CASCADE,
  entity_id TEXT NOT NULL,
  transaction_type TEXT NOT NULL CHECK(transaction_type IN ('payment','refund','transfer','adjustment')),
  amount_paise INTEGER NOT NULL DEFAULT 0 CHECK(amount_paise>=0),
  debit_paise INTEGER NOT NULL DEFAULT 0 CHECK(debit_paise>=0),
  credit_paise INTEGER NOT NULL DEFAULT 0 CHECK(credit_paise>=0),
  currency TEXT NOT NULL,
  fee_paise INTEGER NOT NULL DEFAULT 0 CHECK(fee_paise>=0),
  tax_paise INTEGER NOT NULL DEFAULT 0 CHECK(tax_paise>=0),
  settled INTEGER NOT NULL CHECK(settled IN (0,1)),
  on_hold INTEGER NOT NULL CHECK(on_hold IN (0,1)),
  settlement_id TEXT,
  settlement_utr TEXT,
  payment_id TEXT,
  provider_order_id TEXT,
  provider_created_at INTEGER,
  provider_settled_at INTEGER,
  match_status TEXT NOT NULL CHECK(match_status IN ('matched','amount_mismatch','unmatched','not_settled')),
  matched_order_id TEXT REFERENCES orders(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id,run_id,entity_id,transaction_type,settlement_id)
);
CREATE INDEX IF NOT EXISTS idx_razorpay_recon_rows_tenant_status ON razorpay_settlement_recon_rows(tenant_id,match_status,provider_settled_at DESC);
CREATE INDEX IF NOT EXISTS idx_razorpay_recon_rows_settlement ON razorpay_settlement_recon_rows(tenant_id,settlement_id,settlement_utr);

CREATE TRIGGER IF NOT EXISTS razorpay_settlement_recon_rows_no_update
BEFORE UPDATE ON razorpay_settlement_recon_rows
BEGIN SELECT RAISE(ABORT,'Imported settlement report rows are immutable'); END;
CREATE TRIGGER IF NOT EXISTS razorpay_settlement_recon_rows_no_delete
BEFORE DELETE ON razorpay_settlement_recon_rows
BEGIN SELECT RAISE(ABORT,'Imported settlement report rows are immutable'); END;

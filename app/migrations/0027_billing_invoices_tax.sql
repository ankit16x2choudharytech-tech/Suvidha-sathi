-- Additive billing foundation: configurable item tax, immutable invoice snapshots and independent invoice numbering.
ALTER TABLE menu_items ADD COLUMN tax_category TEXT NOT NULL DEFAULT 'standard';
ALTER TABLE menu_items ADD COLUMN tax_rate_basis_points INTEGER CHECK(tax_rate_basis_points IS NULL OR (tax_rate_basis_points >= 0 AND tax_rate_basis_points <= 2800));

ALTER TABLE orders ADD COLUMN subtotal_paise INTEGER NOT NULL DEFAULT 0 CHECK(subtotal_paise >= 0);
ALTER TABLE orders ADD COLUMN tax_paise INTEGER NOT NULL DEFAULT 0 CHECK(tax_paise >= 0);
ALTER TABLE orders ADD COLUMN taxable_paise INTEGER NOT NULL DEFAULT 0 CHECK(taxable_paise >= 0);
ALTER TABLE orders ADD COLUMN invoice_number TEXT;
ALTER TABLE orders ADD COLUMN billing_snapshot_json TEXT NOT NULL DEFAULT '{}';
UPDATE orders SET subtotal_paise = total_paise WHERE subtotal_paise = 0 AND total_paise > 0;
UPDATE orders SET taxable_paise = subtotal_paise WHERE taxable_paise = 0 AND subtotal_paise > 0;
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_invoice_number ON orders(tenant_id, invoice_number) WHERE invoice_number IS NOT NULL;

CREATE TABLE IF NOT EXISTS invoice_counters (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  next_number INTEGER NOT NULL DEFAULT 1 CHECK(next_number > 0),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES branches(id) ON DELETE RESTRICT,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  invoice_number TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  subtotal_paise INTEGER NOT NULL CHECK(subtotal_paise >= 0),
  discount_paise INTEGER NOT NULL CHECK(discount_paise >= 0),
  taxable_paise INTEGER NOT NULL DEFAULT 0 CHECK(taxable_paise >= 0),
  tax_paise INTEGER NOT NULL CHECK(tax_paise >= 0),
  total_paise INTEGER NOT NULL CHECK(total_paise >= 0),
  snapshot_json TEXT NOT NULL,
  issued_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, invoice_number),
  UNIQUE(tenant_id, order_id)
);
CREATE INDEX IF NOT EXISTS idx_invoices_branch_issued ON invoices(tenant_id, branch_id, issued_at DESC);
CREATE TRIGGER invoices_no_update BEFORE UPDATE ON invoices BEGIN SELECT RAISE(ABORT, 'Invoice snapshots are immutable'); END;
CREATE TRIGGER invoices_no_delete BEFORE DELETE ON invoices BEGIN SELECT RAISE(ABORT, 'Invoice snapshots are immutable'); END;

-- Loyalty points represent eligible pre-tax spend, not tax collected on behalf of government.
DROP TRIGGER IF EXISTS loyalty_order_award_points;
CREATE TRIGGER loyalty_order_award_points AFTER UPDATE OF payment_status ON orders
WHEN NEW.payment_status='paid' AND OLD.payment_status<>'paid' AND NEW.customer_key_hash IS NOT NULL
 AND NEW.payment_method<>'room_charge' AND NEW.status<>'cancelled' AND NEW.loyalty_points_awarded=0
BEGIN
  INSERT OR IGNORE INTO loyalty_accounts(id,tenant_id,customer_key_hash) VALUES(lower(hex(randomblob(16))),NEW.tenant_id,NEW.customer_key_hash);
  INSERT INTO loyalty_ledger(id,tenant_id,account_id,order_id,entry_type,points_delta,description,idempotency_key)
  SELECT lower(hex(randomblob(16))),NEW.tenant_id,a.id,NEW.id,'earn',CAST((NEW.subtotal_paise-NEW.discount_paise)/(s.loyalty_rupees_per_point*100) AS INTEGER),'Points earned for paid order (pre-tax spend)','earn:'||NEW.id||':'||(SELECT COUNT(*) FROM loyalty_ledger l WHERE l.order_id=NEW.id AND l.entry_type='earn')
    FROM loyalty_accounts a JOIN business_settings s ON s.tenant_id=NEW.tenant_id
   WHERE a.tenant_id=NEW.tenant_id AND a.customer_key_hash=NEW.customer_key_hash AND s.loyalty_enabled=1
     AND NEW.subtotal_paise-NEW.discount_paise>=s.loyalty_minimum_order_paise
     AND CAST((NEW.subtotal_paise-NEW.discount_paise)/(s.loyalty_rupees_per_point*100) AS INTEGER)>0;
  UPDATE orders SET loyalty_points_awarded=COALESCE((SELECT points_delta FROM loyalty_ledger WHERE order_id=NEW.id AND entry_type='earn' ORDER BY created_at DESC LIMIT 1),0) WHERE id=NEW.id AND tenant_id=NEW.tenant_id;
END;

CREATE TRIGGER orders_billing_snapshot_no_update
BEFORE UPDATE OF subtotal_paise,taxable_paise,tax_paise,invoice_number,billing_snapshot_json ON orders
WHEN NEW.subtotal_paise IS NOT OLD.subtotal_paise
  OR NEW.taxable_paise IS NOT OLD.taxable_paise
  OR NEW.tax_paise IS NOT OLD.tax_paise
  OR NEW.invoice_number IS NOT OLD.invoice_number
  OR NEW.billing_snapshot_json IS NOT OLD.billing_snapshot_json
BEGIN
  SELECT RAISE(ABORT,'Order billing snapshots are immutable');
END;

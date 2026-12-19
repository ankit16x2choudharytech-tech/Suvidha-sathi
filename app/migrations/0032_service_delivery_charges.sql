-- Persist service/room-delivery charges separately from item subtotal and tax.
ALTER TABLE orders ADD COLUMN charges_paise INTEGER NOT NULL DEFAULT 0 CHECK(charges_paise>=0);
ALTER TABLE invoices ADD COLUMN charges_paise INTEGER NOT NULL DEFAULT 0 CHECK(charges_paise>=0);

DROP TRIGGER IF EXISTS orders_billing_snapshot_no_update;
CREATE TRIGGER orders_billing_snapshot_no_update
BEFORE UPDATE OF subtotal_paise,charges_paise,taxable_paise,tax_paise,invoice_number,billing_snapshot_json ON orders
WHEN NEW.subtotal_paise IS NOT OLD.subtotal_paise
  OR NEW.charges_paise IS NOT OLD.charges_paise
  OR NEW.taxable_paise IS NOT OLD.taxable_paise
  OR NEW.tax_paise IS NOT OLD.tax_paise
  OR NEW.invoice_number IS NOT OLD.invoice_number
  OR NEW.billing_snapshot_json IS NOT OLD.billing_snapshot_json
BEGIN SELECT RAISE(ABORT,'Order billing snapshots are immutable'); END;

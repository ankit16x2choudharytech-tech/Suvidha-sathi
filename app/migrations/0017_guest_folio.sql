-- Guest folio: immutable, branch-scoped charge and payment ledger.
CREATE UNIQUE INDEX IF NOT EXISTS idx_guest_stays_composite_scope ON guest_stays(id, tenant_id, branch_id);
CREATE TABLE IF NOT EXISTS guest_folio_charges (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  stay_id TEXT NOT NULL REFERENCES guest_stays(id) ON DELETE RESTRICT,
  source_type TEXT NOT NULL CHECK(source_type IN ('manual','room_order','laundry','room_rate')),
  source_id TEXT,
  description TEXT NOT NULL,
  department TEXT NOT NULL CHECK(department IN ('front_desk','food_beverage','laundry','housekeeping','amenities','other')),
  amount_paise INTEGER NOT NULL CHECK(amount_paise > 0),
  tax_paise INTEGER NOT NULL DEFAULT 0 CHECK(tax_paise >= 0),
  status TEXT NOT NULL DEFAULT 'posted' CHECK(status IN ('posted','void')),
  void_reason TEXT NOT NULL DEFAULT '',
  created_by_membership_id TEXT NOT NULL REFERENCES tenant_memberships(id) ON DELETE RESTRICT,
  voided_by_membership_id TEXT REFERENCES tenant_memberships(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  voided_at TEXT,
  FOREIGN KEY(stay_id, tenant_id, branch_id) REFERENCES guest_stays(id, tenant_id, branch_id) ON DELETE RESTRICT,
  UNIQUE(tenant_id, source_type, source_id)
);
CREATE INDEX IF NOT EXISTS idx_guest_folio_charges_stay ON guest_folio_charges(tenant_id, branch_id, stay_id, status, created_at);

CREATE TABLE IF NOT EXISTS guest_folio_payments (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  stay_id TEXT NOT NULL REFERENCES guest_stays(id) ON DELETE RESTRICT,
  transaction_type TEXT NOT NULL CHECK(transaction_type IN ('payment','refund')),
  payment_method TEXT NOT NULL CHECK(payment_method IN ('cash','upi','card','other')),
  amount_paise INTEGER NOT NULL CHECK(amount_paise > 0),
  related_payment_id TEXT REFERENCES guest_folio_payments(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL,
  reference TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  recorded_by_membership_id TEXT NOT NULL REFERENCES tenant_memberships(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(stay_id, tenant_id, branch_id) REFERENCES guest_stays(id, tenant_id, branch_id) ON DELETE RESTRICT,
  UNIQUE(tenant_id, idempotency_key),
  CHECK((transaction_type='payment' AND related_payment_id IS NULL) OR (transaction_type='refund' AND related_payment_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_guest_folio_payments_stay ON guest_folio_payments(tenant_id, branch_id, stay_id, created_at);

-- Assign active kitchen orders to a kitchen membership within the originating branch.
ALTER TABLE orders ADD COLUMN assigned_to_membership_id TEXT REFERENCES tenant_memberships(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_orders_kitchen_assignee
  ON orders(tenant_id, assigned_to_membership_id, status, created_at DESC);

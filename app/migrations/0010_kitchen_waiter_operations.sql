-- Kitchen and waiter operational queue. Additive only; existing requests remain valid.
ALTER TABLE service_requests ADD COLUMN assigned_to_membership_id TEXT REFERENCES tenant_memberships(id) ON DELETE SET NULL;
-- SQLite cannot add a non-constant default to a populated table. Use a
-- constant default, backfill existing requests, then initialize future rows.
ALTER TABLE service_requests ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
UPDATE service_requests SET updated_at = created_at WHERE updated_at = '';
CREATE TRIGGER IF NOT EXISTS service_requests_updated_at_default
AFTER INSERT ON service_requests
WHEN NEW.updated_at = ''
BEGIN
  UPDATE service_requests SET updated_at = NEW.created_at WHERE id = NEW.id;
END;
CREATE INDEX IF NOT EXISTS idx_service_requests_assignee_status
  ON service_requests(tenant_id, assigned_to_membership_id, status, created_at DESC);

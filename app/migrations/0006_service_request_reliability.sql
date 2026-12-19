-- Prevent duplicate waiter/housekeeping requests when a guest retries a request.
ALTER TABLE service_requests ADD COLUMN idempotency_key TEXT;
ALTER TABLE service_requests ADD COLUMN request_hash TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_service_requests_tenant_idempotency
  ON service_requests(tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

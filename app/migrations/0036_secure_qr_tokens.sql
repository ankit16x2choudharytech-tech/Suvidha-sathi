-- PDR Part 22: QR credentials are random bearer tokens; only SHA-256 hashes are stored.
ALTER TABLE service_points ADD COLUMN qr_token_hash TEXT;
ALTER TABLE service_points ADD COLUMN qr_expires_at TEXT;
ALTER TABLE service_points ADD COLUMN qr_activated_at TEXT;
ALTER TABLE service_points ADD COLUMN qr_revoked_at TEXT;
ALTER TABLE service_points ADD COLUMN qr_rotated_at TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_service_points_qr_token_hash
  ON service_points(qr_token_hash) WHERE qr_token_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_service_points_qr_state
  ON service_points(tenant_id, branch_id, active, qr_expires_at);

-- The demo hotel room needs the same normalized room-to-QR relationship as real rooms.
INSERT OR IGNORE INTO hotel_rooms
  (id,tenant_id,branch_id,service_point_id,room_number,room_type,room_status,housekeeping_status)
SELECT 'demo-hotel-room-204',p.tenant_id,p.branch_id,p.id,p.code,'Standard','available','clean'
FROM service_points p
JOIN tenants t ON t.id=p.tenant_id AND t.slug='demo-hotel'
JOIN branches b ON b.id=p.branch_id AND b.tenant_id=p.tenant_id
WHERE p.id='demo-room-204' AND p.point_type='room';

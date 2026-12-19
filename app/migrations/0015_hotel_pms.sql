-- Hotel PMS foundation: rooms, reservations and guest stays.
-- Additive only; existing room service_points and orders remain intact.
CREATE TABLE IF NOT EXISTS hotel_rooms (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  service_point_id TEXT REFERENCES service_points(id) ON DELETE SET NULL,
  room_number TEXT NOT NULL,
  room_type TEXT NOT NULL DEFAULT 'Standard',
  floor_label TEXT NOT NULL DEFAULT '',
  capacity_adults INTEGER NOT NULL DEFAULT 2 CHECK(capacity_adults BETWEEN 1 AND 20),
  capacity_children INTEGER NOT NULL DEFAULT 0 CHECK(capacity_children BETWEEN 0 AND 20),
  base_rate_paise INTEGER NOT NULL DEFAULT 0 CHECK(base_rate_paise >= 0),
  room_status TEXT NOT NULL DEFAULT 'available' CHECK(room_status IN ('available','occupied','dirty','maintenance','out_of_service')),
  housekeeping_status TEXT NOT NULL DEFAULT 'clean' CHECK(housekeeping_status IN ('clean','dirty','in_progress','inspected')),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, branch_id, room_number),
  UNIQUE(id, tenant_id, branch_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_hotel_rooms_service_point
  ON hotel_rooms(tenant_id, service_point_id) WHERE service_point_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_hotel_rooms_branch_status
  ON hotel_rooms(tenant_id, branch_id, active, room_status, room_type);

CREATE TABLE IF NOT EXISTS hotel_reservations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  room_id TEXT NOT NULL,
  guest_name TEXT NOT NULL,
  guest_email TEXT NOT NULL DEFAULT '',
  guest_phone TEXT NOT NULL DEFAULT '',
  adults INTEGER NOT NULL DEFAULT 1 CHECK(adults BETWEEN 1 AND 20),
  children INTEGER NOT NULL DEFAULT 0 CHECK(children BETWEEN 0 AND 20),
  check_in_date TEXT NOT NULL,
  check_out_date TEXT NOT NULL,
  rate_paise INTEGER NOT NULL CHECK(rate_paise >= 0),
  special_requests TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK(status IN ('pending','confirmed','checked_in','cancelled','no_show','completed')),
  created_by_membership_id TEXT NOT NULL REFERENCES tenant_memberships(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(room_id, tenant_id, branch_id) REFERENCES hotel_rooms(id, tenant_id, branch_id) ON DELETE RESTRICT,
  CHECK(check_out_date > check_in_date)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_hotel_reservations_composite_scope
  ON hotel_reservations(id, tenant_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_hotel_reservations_dates
  ON hotel_reservations(tenant_id, branch_id, status, check_in_date, check_out_date);

CREATE TABLE IF NOT EXISTS guest_stays (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  room_id TEXT NOT NULL,
  reservation_id TEXT,
  guest_name TEXT NOT NULL,
  guest_email TEXT NOT NULL DEFAULT '',
  guest_phone TEXT NOT NULL DEFAULT '',
  adults INTEGER NOT NULL DEFAULT 1 CHECK(adults BETWEEN 1 AND 20),
  children INTEGER NOT NULL DEFAULT 0 CHECK(children BETWEEN 0 AND 20),
  check_in_at TEXT NOT NULL DEFAULT (datetime('now')),
  expected_check_out_at TEXT NOT NULL,
  checked_out_at TEXT,
  rate_paise INTEGER NOT NULL CHECK(rate_paise >= 0),
  status TEXT NOT NULL DEFAULT 'checked_in' CHECK(status IN ('checked_in','checked_out')),
  checked_in_by_membership_id TEXT NOT NULL REFERENCES tenant_memberships(id) ON DELETE RESTRICT,
  checked_out_by_membership_id TEXT REFERENCES tenant_memberships(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(room_id, tenant_id, branch_id) REFERENCES hotel_rooms(id, tenant_id, branch_id) ON DELETE RESTRICT,
  FOREIGN KEY(reservation_id, tenant_id, branch_id) REFERENCES hotel_reservations(id, tenant_id, branch_id) ON DELETE RESTRICT,
  CHECK((status = 'checked_in' AND checked_out_at IS NULL) OR (status = 'checked_out' AND checked_out_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_guest_stays_one_active_room
  ON guest_stays(tenant_id, room_id) WHERE status = 'checked_in';
CREATE INDEX IF NOT EXISTS idx_guest_stays_branch_status
  ON guest_stays(tenant_id, branch_id, status, check_in_at DESC);

INSERT OR IGNORE INTO permissions (id, permission_key, module, description) VALUES
  ('perm.hotel.read','hotel.read','hotel','View hotel rooms, reservations and guest stays'),
  ('perm.hotel.manage','hotel.manage','hotel','Manage rooms, reservations, check-in and check-out');
INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT 'role.owner', id FROM permissions WHERE permission_key IN ('hotel.read','hotel.manage');
INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT 'role.hotel_manager', id FROM permissions WHERE permission_key IN ('hotel.read','hotel.manage');
INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT 'role.branch_manager', id FROM permissions WHERE permission_key IN ('hotel.read','hotel.manage');
INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT 'role.reception', id FROM permissions WHERE permission_key IN ('hotel.read','hotel.manage');

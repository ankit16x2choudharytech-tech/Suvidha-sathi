-- Restaurant reservations and walk-in waitlist; hotel PMS reservations remain separate.
CREATE TABLE IF NOT EXISTS restaurant_booking_settings (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  max_reservations_per_slot INTEGER NOT NULL DEFAULT 6 CHECK(max_reservations_per_slot BETWEEN 1 AND 100),
  slot_interval_minutes INTEGER NOT NULL DEFAULT 15 CHECK(slot_interval_minutes IN (15,30,60)),
  average_wait_minutes INTEGER NOT NULL DEFAULT 15 CHECK(average_wait_minutes BETWEEN 5 AND 120),
  updated_by_membership_id TEXT REFERENCES tenant_memberships(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(tenant_id,branch_id),
  FOREIGN KEY(branch_id,tenant_id) REFERENCES branches(id,tenant_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS restaurant_reservations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  reservation_number TEXT NOT NULL,
  requested_at TEXT NOT NULL,
  customer_name TEXT NOT NULL CHECK(length(customer_name) BETWEEN 2 AND 120),
  customer_email TEXT NOT NULL,
  party_size INTEGER NOT NULL CHECK(party_size BETWEEN 1 AND 20),
  preferred_seating TEXT NOT NULL DEFAULT 'any' CHECK(preferred_seating IN ('any','indoor','outdoor','window','quiet','family')),
  special_instructions TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','seated','cancelled','no_show','completed')),
  assigned_service_point_id TEXT,
  submitted_by_session_id TEXT REFERENCES auth_sessions(id) ON DELETE SET NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  confirmed_by_membership_id TEXT REFERENCES tenant_memberships(id) ON DELETE SET NULL,
  seated_at TEXT,
  cancelled_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(branch_id,tenant_id) REFERENCES branches(id,tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY(assigned_service_point_id,tenant_id,branch_id) REFERENCES service_points(id,tenant_id,branch_id) ON DELETE RESTRICT,
  UNIQUE(tenant_id,idempotency_key),
  UNIQUE(tenant_id,branch_id,reservation_number),
  UNIQUE(id,tenant_id,branch_id)
);
CREATE INDEX IF NOT EXISTS idx_restaurant_reservations_branch_time ON restaurant_reservations(tenant_id,branch_id,status,requested_at);
CREATE INDEX IF NOT EXISTS idx_restaurant_reservations_guest ON restaurant_reservations(tenant_id,customer_email,created_at DESC);

CREATE TABLE IF NOT EXISTS restaurant_reservation_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  reservation_id TEXT NOT NULL,
  actor_membership_id TEXT REFERENCES tenant_memberships(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(reservation_id,tenant_id,branch_id) REFERENCES restaurant_reservations(id,tenant_id,branch_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_restaurant_reservation_events ON restaurant_reservation_events(tenant_id,reservation_id,created_at);

CREATE TABLE IF NOT EXISTS restaurant_waitlist_counters (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  queue_date TEXT NOT NULL,
  next_number INTEGER NOT NULL DEFAULT 1 CHECK(next_number>=1),
  PRIMARY KEY(tenant_id,branch_id,queue_date),
  FOREIGN KEY(branch_id,tenant_id) REFERENCES branches(id,tenant_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS restaurant_waitlist_entries (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  queue_date TEXT NOT NULL,
  queue_number INTEGER NOT NULL CHECK(queue_number>=1),
  queue_token TEXT NOT NULL,
  customer_name TEXT NOT NULL CHECK(length(customer_name) BETWEEN 2 AND 120),
  customer_phone TEXT NOT NULL DEFAULT '',
  party_size INTEGER NOT NULL CHECK(party_size BETWEEN 1 AND 20),
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting','seated','completed','cancelled','no_show')),
  assigned_service_point_id TEXT,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  created_by_membership_id TEXT NOT NULL,
  seated_by_membership_id TEXT REFERENCES tenant_memberships(id) ON DELETE SET NULL,
  seated_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(branch_id,tenant_id) REFERENCES branches(id,tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY(assigned_service_point_id,tenant_id,branch_id) REFERENCES service_points(id,tenant_id,branch_id) ON DELETE RESTRICT,
  FOREIGN KEY(created_by_membership_id,tenant_id,branch_id) REFERENCES tenant_memberships(id,tenant_id,branch_id) ON DELETE RESTRICT,
  UNIQUE(tenant_id,idempotency_key),
  UNIQUE(tenant_id,branch_id,queue_date,queue_number),
  UNIQUE(tenant_id,branch_id,queue_date,queue_token),
  UNIQUE(id,tenant_id,branch_id)
);
CREATE INDEX IF NOT EXISTS idx_restaurant_waitlist_branch_queue ON restaurant_waitlist_entries(tenant_id,branch_id,queue_date,status,created_at);

CREATE TABLE IF NOT EXISTS restaurant_waitlist_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  waitlist_entry_id TEXT NOT NULL,
  actor_membership_id TEXT REFERENCES tenant_memberships(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(waitlist_entry_id,tenant_id,branch_id) REFERENCES restaurant_waitlist_entries(id,tenant_id,branch_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_restaurant_waitlist_events ON restaurant_waitlist_events(tenant_id,waitlist_entry_id,created_at);

-- Capacity is enforced in SQLite too, so concurrent customer submissions cannot overbook a slot.
CREATE TRIGGER IF NOT EXISTS trg_restaurant_reservation_slot_capacity
BEFORE INSERT ON restaurant_reservations
WHEN NEW.status IN ('pending','confirmed') AND (
  SELECT COUNT(*) FROM restaurant_reservations r WHERE r.tenant_id=NEW.tenant_id AND r.branch_id=NEW.branch_id
    AND r.requested_at=NEW.requested_at AND r.status IN ('pending','confirmed')
) >= COALESCE((SELECT max_reservations_per_slot FROM restaurant_booking_settings s WHERE s.tenant_id=NEW.tenant_id AND s.branch_id=NEW.branch_id),6)
BEGIN SELECT RAISE(ABORT,'Reservation slot is full'); END;

INSERT OR IGNORE INTO permissions(id,permission_key,module,description) VALUES
 ('perm.reservations.read','reservations.read','reservations','View restaurant table reservations'),
 ('perm.reservations.manage','reservations.manage','reservations','Confirm, seat and manage restaurant reservations'),
 ('perm.waitlist.read','waitlist.read','reservations','View the restaurant walk-in queue'),
 ('perm.waitlist.manage','waitlist.manage','reservations','Add walk-ins and update queue seating status');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT 'role.owner',id FROM permissions WHERE permission_key IN ('reservations.read','reservations.manage','waitlist.read','waitlist.manage');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT role_id,p.id FROM (SELECT 'role.branch_manager' role_id UNION ALL SELECT 'role.restaurant_manager') r
JOIN permissions p ON p.permission_key IN ('reservations.read','reservations.manage','waitlist.read','waitlist.manage');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT role_id,p.id FROM (SELECT 'role.reception' role_id) r
JOIN permissions p ON p.permission_key IN ('reservations.read','waitlist.read','waitlist.manage');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT 'role.waiter',id FROM permissions WHERE permission_key IN ('waitlist.read','waitlist.manage');

CREATE UNIQUE INDEX IF NOT EXISTS idx_restaurant_one_seated_reservation_per_table
  ON restaurant_reservations(tenant_id,branch_id,assigned_service_point_id)
  WHERE status='seated' AND assigned_service_point_id IS NOT NULL;

-- A physical table can host only one seated reservation/walk-in party at a time.
CREATE TRIGGER IF NOT EXISTS trg_restaurant_reservation_table_not_busy
BEFORE UPDATE OF status,assigned_service_point_id ON restaurant_reservations
WHEN NEW.status='seated' AND NEW.assigned_service_point_id IS NOT NULL AND (
  EXISTS(SELECT 1 FROM restaurant_reservations r WHERE r.tenant_id=NEW.tenant_id AND r.branch_id=NEW.branch_id AND r.assigned_service_point_id=NEW.assigned_service_point_id AND r.status='seated' AND r.id<>NEW.id)
  OR EXISTS(SELECT 1 FROM restaurant_waitlist_entries w WHERE w.tenant_id=NEW.tenant_id AND w.branch_id=NEW.branch_id AND w.assigned_service_point_id=NEW.assigned_service_point_id AND w.status='seated')
)
BEGIN SELECT RAISE(ABORT,'Table already has a seated party'); END;
CREATE TRIGGER IF NOT EXISTS trg_restaurant_waitlist_table_not_busy
BEFORE UPDATE OF status,assigned_service_point_id ON restaurant_waitlist_entries
WHEN NEW.status='seated' AND NEW.assigned_service_point_id IS NOT NULL AND (
  EXISTS(SELECT 1 FROM restaurant_reservations r WHERE r.tenant_id=NEW.tenant_id AND r.branch_id=NEW.branch_id AND r.assigned_service_point_id=NEW.assigned_service_point_id AND r.status='seated')
  OR EXISTS(SELECT 1 FROM restaurant_waitlist_entries w WHERE w.tenant_id=NEW.tenant_id AND w.branch_id=NEW.branch_id AND w.assigned_service_point_id=NEW.assigned_service_point_id AND w.status='seated' AND w.id<>NEW.id)
)
BEGIN SELECT RAISE(ABORT,'Table already has a seated party'); END;

-- Enforce the verified-email booking rate limit at write time as well as in the API.
CREATE TRIGGER IF NOT EXISTS trg_restaurant_reservation_daily_guest_limit
BEFORE INSERT ON restaurant_reservations
WHEN NEW.status IN ('pending','confirmed') AND (
  SELECT COUNT(*) FROM restaurant_reservations r WHERE r.tenant_id=NEW.tenant_id
    AND r.customer_email=NEW.customer_email AND r.created_at>=datetime('now','-1 day') AND r.status<>'cancelled'
) >= 5
BEGIN SELECT RAISE(ABORT,'Guest daily reservation limit reached'); END;

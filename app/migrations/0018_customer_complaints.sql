-- Customer complaint lifecycle, branch-scoped and auditable.
-- A unique parent key is required for the composite service-point scope FK.
CREATE UNIQUE INDEX IF NOT EXISTS idx_service_points_composite_scope
  ON service_points(id,tenant_id,branch_id);
CREATE TABLE IF NOT EXISTS customer_complaints (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  service_point_id TEXT NOT NULL,
  order_id TEXT,
  complaint_number TEXT NOT NULL,
  category TEXT NOT NULL CHECK(category IN ('wrong_order','missing_item','delayed_service','food_quality','room_issue','billing','other')),
  description TEXT NOT NULL CHECK(length(description) BETWEEN 5 AND 2000),
  department TEXT NOT NULL DEFAULT 'front_desk' CHECK(department IN ('kitchen','service','front_desk','housekeeping','laundry','maintenance','billing','other')),
  status TEXT NOT NULL DEFAULT 'submitted' CHECK(status IN ('submitted','under_review','assigned','in_progress','resolved','closed')),
  assigned_to_membership_id TEXT REFERENCES tenant_memberships(id) ON DELETE SET NULL,
  resolution TEXT NOT NULL DEFAULT '',
  owner_response TEXT NOT NULL DEFAULT '',
  submitted_by_session_id TEXT REFERENCES auth_sessions(id) ON DELETE SET NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT,
  closed_at TEXT,
  FOREIGN KEY(branch_id,tenant_id) REFERENCES branches(id,tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY(service_point_id,tenant_id,branch_id) REFERENCES service_points(id,tenant_id,branch_id) ON DELETE RESTRICT,
  UNIQUE(tenant_id,idempotency_key),
  UNIQUE(tenant_id,branch_id,complaint_number),
  UNIQUE(id,tenant_id,branch_id)
);
CREATE INDEX IF NOT EXISTS idx_complaints_branch_status ON customer_complaints(tenant_id,branch_id,status,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_complaints_assignee ON customer_complaints(tenant_id,assigned_to_membership_id,status,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_complaints_point ON customer_complaints(tenant_id,service_point_id,created_at DESC);

CREATE TABLE IF NOT EXISTS complaint_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  complaint_id TEXT NOT NULL,
  actor_membership_id TEXT REFERENCES tenant_memberships(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  note TEXT NOT NULL DEFAULT '',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(complaint_id,tenant_id,branch_id) REFERENCES customer_complaints(id,tenant_id,branch_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_complaint_events_history ON complaint_events(tenant_id,complaint_id,created_at DESC);

INSERT OR IGNORE INTO permissions(id,permission_key,module,description) VALUES
 ('perm.complaints.read','complaints.read','complaints','View customer complaints in assigned branch'),
 ('perm.complaints.manage','complaints.manage','complaints','Assign and resolve customer complaints');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT 'role.owner',id FROM permissions WHERE permission_key IN ('complaints.read','complaints.manage');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT role_id,p.id FROM (SELECT 'role.branch_manager' AS role_id UNION ALL SELECT 'role.restaurant_manager' UNION ALL SELECT 'role.hotel_manager' UNION ALL SELECT 'role.reception') r
JOIN permissions p ON p.permission_key IN ('complaints.read','complaints.manage');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT role_id,p.id FROM (SELECT 'role.waiter' AS role_id UNION ALL SELECT 'role.housekeeping' UNION ALL SELECT 'role.laundry' UNION ALL SELECT 'role.maintenance') r
JOIN permissions p ON p.permission_key='complaints.read';

INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT 'role.kitchen',id FROM permissions WHERE permission_key='complaints.read';
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT 'role.cashier',id FROM permissions WHERE permission_key='complaints.read';

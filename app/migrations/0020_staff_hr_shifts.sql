-- Staff HR: branch-scoped scheduling, attendance, leave and shift handover.
CREATE UNIQUE INDEX IF NOT EXISTS idx_memberships_id_tenant_branch ON tenant_memberships(id,tenant_id,branch_id);
CREATE TABLE IF NOT EXISTS staff_work_shifts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  membership_id TEXT NOT NULL,
  shift_date TEXT NOT NULL CHECK(length(shift_date)=10),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  break_minutes INTEGER NOT NULL DEFAULT 0 CHECK(break_minutes BETWEEN 0 AND 600),
  department TEXT NOT NULL DEFAULT 'general',
  role_label TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','cancelled','completed')),
  created_by_membership_id TEXT NOT NULL REFERENCES tenant_memberships(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK(julianday(ends_at) > julianday(starts_at)),
  UNIQUE(id,tenant_id,branch_id),
  FOREIGN KEY(membership_id,tenant_id,branch_id) REFERENCES tenant_memberships(id,tenant_id,branch_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_staff_shifts_branch_date ON staff_work_shifts(tenant_id,branch_id,shift_date,status,starts_at);
CREATE INDEX IF NOT EXISTS idx_staff_shifts_member_date ON staff_work_shifts(tenant_id,membership_id,shift_date,status);

CREATE TABLE IF NOT EXISTS staff_attendance (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  membership_id TEXT NOT NULL,
  shift_id TEXT,
  clock_in_at TEXT NOT NULL DEFAULT (datetime('now')),
  clock_out_at TEXT,
  clock_in_note TEXT NOT NULL DEFAULT '',
  clock_out_note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'checked_in' CHECK(status IN ('checked_in','checked_out','corrected')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(shift_id,tenant_id,branch_id) REFERENCES staff_work_shifts(id,tenant_id,branch_id) ON DELETE RESTRICT,
  FOREIGN KEY(membership_id,tenant_id,branch_id) REFERENCES tenant_memberships(id,tenant_id,branch_id) ON DELETE RESTRICT,
  CHECK(clock_out_at IS NULL OR julianday(clock_out_at)>=julianday(clock_in_at))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_attendance_one_open ON staff_attendance(tenant_id,branch_id,membership_id) WHERE clock_out_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_staff_attendance_branch_time ON staff_attendance(tenant_id,branch_id,clock_in_at DESC);
CREATE INDEX IF NOT EXISTS idx_staff_attendance_member_time ON staff_attendance(tenant_id,membership_id,clock_in_at DESC);

CREATE TABLE IF NOT EXISTS staff_leave_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  membership_id TEXT NOT NULL,
  leave_type TEXT NOT NULL CHECK(leave_type IN ('casual','sick','earned','unpaid','other')),
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','cancelled')),
  decision_note TEXT NOT NULL DEFAULT '',
  decided_by_membership_id TEXT REFERENCES tenant_memberships(id) ON DELETE RESTRICT,
  decided_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK(length(start_date)=10 AND length(end_date)=10 AND end_date>=start_date),
  FOREIGN KEY(membership_id,tenant_id,branch_id) REFERENCES tenant_memberships(id,tenant_id,branch_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_staff_leave_branch_status ON staff_leave_requests(tenant_id,branch_id,status,start_date);
CREATE INDEX IF NOT EXISTS idx_staff_leave_member_time ON staff_leave_requests(tenant_id,membership_id,created_at DESC);

CREATE TABLE IF NOT EXISTS staff_handovers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  from_membership_id TEXT NOT NULL,
  to_membership_id TEXT,
  attendance_id TEXT REFERENCES staff_attendance(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','acknowledged','cancelled')),
  pending_orders_count INTEGER NOT NULL DEFAULT 0 CHECK(pending_orders_count>=0),
  unresolved_requests_count INTEGER NOT NULL DEFAULT 0 CHECK(unresolved_requests_count>=0),
  open_department_tasks_count INTEGER NOT NULL DEFAULT 0 CHECK(open_department_tasks_count>=0),
  cash_summary_json TEXT NOT NULL DEFAULT '{}',
  inventory_issues TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  acknowledgement_note TEXT NOT NULL DEFAULT '',
  acknowledged_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(from_membership_id,tenant_id,branch_id) REFERENCES tenant_memberships(id,tenant_id,branch_id) ON DELETE RESTRICT,
  FOREIGN KEY(to_membership_id,tenant_id,branch_id) REFERENCES tenant_memberships(id,tenant_id,branch_id) ON DELETE RESTRICT,
  CHECK(to_membership_id IS NULL OR to_membership_id != from_membership_id),
  CHECK((status='acknowledged' AND acknowledged_at IS NOT NULL) OR status!='acknowledged')
);
CREATE INDEX IF NOT EXISTS idx_staff_handovers_incoming ON staff_handovers(tenant_id,branch_id,to_membership_id,status,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_staff_handovers_outgoing ON staff_handovers(tenant_id,branch_id,from_membership_id,created_at DESC);

CREATE TABLE IF NOT EXISTS staff_hr_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  membership_id TEXT NOT NULL REFERENCES tenant_memberships(id) ON DELETE RESTRICT,
  actor_membership_id TEXT REFERENCES tenant_memberships(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_staff_hr_events_member_time ON staff_hr_events(tenant_id,branch_id,membership_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_staff_hr_events_entity ON staff_hr_events(tenant_id,entity_type,entity_id,created_at);

INSERT OR IGNORE INTO permissions(id,permission_key,module,description) VALUES
 ('perm.hr.read','hr.read','staff_hr','View branch staff schedules, attendance and leave requests'),
 ('perm.hr.manage','hr.manage','staff_hr','Manage staff shifts and approve leave requests'),
 ('perm.hr.attendance','hr.attendance','staff_hr','Record own attendance'),
 ('perm.hr.handover','hr.handover','staff_hr','Create and acknowledge shift handovers'),
 ('perm.hr.leave','hr.leave','staff_hr','Request and view own leave');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT 'role.owner',id FROM permissions WHERE permission_key IN ('hr.read','hr.manage','hr.attendance','hr.handover','hr.leave');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT role_id,p.id FROM (SELECT 'role.branch_manager' role_id UNION ALL SELECT 'role.restaurant_manager' UNION ALL SELECT 'role.hotel_manager') r
JOIN permissions p ON p.permission_key IN ('hr.read','hr.manage','hr.attendance','hr.handover','hr.leave');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT role_id,p.id FROM (SELECT 'role.kitchen' role_id UNION ALL SELECT 'role.waiter' UNION ALL SELECT 'role.cashier' UNION ALL SELECT 'role.reception' UNION ALL SELECT 'role.housekeeping') r
JOIN permissions p ON p.permission_key IN ('hr.attendance','hr.handover','hr.leave');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT role_id,p.id FROM (SELECT 'role.laundry' role_id UNION ALL SELECT 'role.maintenance') r
JOIN permissions p ON p.permission_key IN ('hr.attendance','hr.handover','hr.leave');

-- Enforce non-overlap and one pending handover in the database as well as the API.
CREATE TRIGGER IF NOT EXISTS trg_staff_shift_no_overlap_insert
BEFORE INSERT ON staff_work_shifts
WHEN NEW.status='scheduled' AND EXISTS (
  SELECT 1 FROM staff_work_shifts s WHERE s.tenant_id=NEW.tenant_id AND s.branch_id=NEW.branch_id
    AND s.membership_id=NEW.membership_id AND s.status='scheduled'
    AND s.starts_at<NEW.ends_at AND s.ends_at>NEW.starts_at
)
BEGIN SELECT RAISE(ABORT,'Employee already has an overlapping scheduled shift'); END;
CREATE TRIGGER IF NOT EXISTS trg_staff_shift_no_overlap_update
BEFORE UPDATE OF membership_id,branch_id,starts_at,ends_at,status ON staff_work_shifts
WHEN NEW.status='scheduled' AND EXISTS (
  SELECT 1 FROM staff_work_shifts s WHERE s.id!=NEW.id AND s.tenant_id=NEW.tenant_id AND s.branch_id=NEW.branch_id
    AND s.membership_id=NEW.membership_id AND s.status='scheduled'
    AND s.starts_at<NEW.ends_at AND s.ends_at>NEW.starts_at
)
BEGIN SELECT RAISE(ABORT,'Employee already has an overlapping scheduled shift'); END;
CREATE TRIGGER IF NOT EXISTS trg_staff_leave_no_overlap_insert
BEFORE INSERT ON staff_leave_requests
WHEN NEW.status IN ('pending','approved') AND EXISTS (
  SELECT 1 FROM staff_leave_requests l WHERE l.tenant_id=NEW.tenant_id AND l.branch_id=NEW.branch_id
    AND l.membership_id=NEW.membership_id AND l.status IN ('pending','approved')
    AND l.start_date<=NEW.end_date AND l.end_date>=NEW.start_date
)
BEGIN SELECT RAISE(ABORT,'Employee already has overlapping pending or approved leave'); END;
CREATE TRIGGER IF NOT EXISTS trg_staff_leave_no_overlap_update
BEFORE UPDATE OF start_date,end_date,status ON staff_leave_requests
WHEN NEW.status IN ('pending','approved') AND EXISTS (
  SELECT 1 FROM staff_leave_requests l WHERE l.id!=NEW.id AND l.tenant_id=NEW.tenant_id AND l.branch_id=NEW.branch_id
    AND l.membership_id=NEW.membership_id AND l.status IN ('pending','approved')
    AND l.start_date<=NEW.end_date AND l.end_date>=NEW.start_date
)
BEGIN SELECT RAISE(ABORT,'Employee already has overlapping pending or approved leave'); END;
CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_one_pending_handover
  ON staff_handovers(tenant_id,branch_id,from_membership_id) WHERE status='pending';

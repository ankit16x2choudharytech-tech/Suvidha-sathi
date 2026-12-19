-- Department work queues for housekeeping, laundry and maintenance.
ALTER TABLE business_settings ADD COLUMN department_sla_json TEXT NOT NULL DEFAULT '{"housekeeping":30,"laundry":90,"maintenance":120}';
CREATE TABLE IF NOT EXISTS department_tasks (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  department TEXT NOT NULL CHECK(department IN ('housekeeping','laundry','maintenance')),
  task_type TEXT NOT NULL,
  location_label TEXT NOT NULL DEFAULT '',
  service_point_id TEXT REFERENCES service_points(id) ON DELETE SET NULL,
  room_id TEXT,
  service_request_id TEXT UNIQUE REFERENCES service_requests(id) ON DELETE SET NULL,
  description TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('low','normal','high','urgent')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','assigned','acknowledged','in_progress','completed','cancelled','escalated')),
  assigned_to_membership_id TEXT REFERENCES tenant_memberships(id) ON DELETE SET NULL,
  created_by_membership_id TEXT REFERENCES tenant_memberships(id) ON DELETE SET NULL,
  due_at TEXT,
  acknowledged_at TEXT,
  started_at TEXT,
  completed_at TEXT,
  notes TEXT NOT NULL DEFAULT '',
  completion_notes TEXT NOT NULL DEFAULT '',
  garment_count INTEGER CHECK(garment_count IS NULL OR garment_count BETWEEN 1 AND 500),
  laundry_service_type TEXT NOT NULL DEFAULT '',
  collection_status TEXT NOT NULL DEFAULT 'not_applicable' CHECK(collection_status IN ('not_applicable','pending','collected','processing','ready','delivered')),
  delivery_status TEXT NOT NULL DEFAULT 'not_applicable' CHECK(delivery_status IN ('not_applicable','pending','ready','delivered')),
  laundry_charge_paise INTEGER NOT NULL DEFAULT 0 CHECK(laundry_charge_paise >= 0),
  maintenance_cost_paise INTEGER NOT NULL DEFAULT 0 CHECK(maintenance_cost_paise >= 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(room_id, tenant_id, branch_id) REFERENCES hotel_rooms(id, tenant_id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_department_tasks_queue
  ON department_tasks(tenant_id, branch_id, department, status, priority, due_at, created_at);
CREATE INDEX IF NOT EXISTS idx_department_tasks_assignee
  ON department_tasks(tenant_id, assigned_to_membership_id, status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_department_tasks_service_request
  ON department_tasks(tenant_id, service_request_id) WHERE service_request_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS department_task_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  task_id TEXT NOT NULL REFERENCES department_tasks(id) ON DELETE CASCADE,
  actor_membership_id TEXT REFERENCES tenant_memberships(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  note TEXT NOT NULL DEFAULT '',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(task_id, tenant_id, branch_id) REFERENCES department_tasks(id, tenant_id, branch_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_department_tasks_composite_scope
  ON department_tasks(id, tenant_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_department_task_events_history
  ON department_task_events(tenant_id, task_id, created_at DESC);

-- Route existing open guest requests into the matching department queue.
INSERT OR IGNORE INTO department_tasks
  (id, tenant_id, branch_id, department, task_type, location_label, service_point_id,
   room_id, service_request_id, description, priority, status, due_at, created_at, updated_at)
SELECT lower(hex(randomblob(16))), sr.tenant_id, sp.branch_id,
       CASE sr.request_type WHEN 'cleaning' THEN 'housekeeping' WHEN 'towels' THEN 'housekeeping'
         WHEN 'laundry' THEN 'laundry' WHEN 'maintenance' THEN 'maintenance' END,
       sr.request_type, sp.label, sp.id, hr.id, sr.id, sr.note,
       CASE WHEN sr.request_type='maintenance' THEN 'high' ELSE 'normal' END,
       CASE sr.status WHEN 'in_progress' THEN 'in_progress' ELSE 'pending' END,
       CASE WHEN sr.request_type='maintenance' THEN datetime(sr.created_at, '+120 minutes')
            WHEN sr.request_type='laundry' THEN datetime(sr.created_at, '+90 minutes')
            ELSE datetime(sr.created_at, '+30 minutes') END,
       sr.created_at, COALESCE(sr.updated_at, sr.created_at)
  FROM service_requests sr
  JOIN service_points sp ON sp.id=sr.service_point_id AND sp.tenant_id=sr.tenant_id
  LEFT JOIN hotel_rooms hr ON hr.service_point_id=sp.id AND hr.tenant_id=sp.tenant_id
 WHERE sr.request_type IN ('cleaning','towels','laundry','maintenance')
   AND sp.branch_id IS NOT NULL AND sr.status IN ('open','in_progress');

INSERT OR IGNORE INTO department_task_events(id,tenant_id,branch_id,task_id,event_type,to_status,note)
SELECT lower(hex(randomblob(16))),tenant_id,branch_id,id,'task.created',status,'Imported existing guest service request'
  FROM department_tasks;

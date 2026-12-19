-- Phase 1: SaaS foundation.
-- Additive only: preserve all existing tenants, service points, menus and orders.
-- Apply after 0001_init.sql and 0002_suvidha_sathi.sql.

-- Branches are the operational boundary for staff and service points.
CREATE TABLE IF NOT EXISTS branches (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  address TEXT NOT NULL DEFAULT '',
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  currency TEXT NOT NULL DEFAULT 'INR',
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (tenant_id, slug),
  UNIQUE (id, tenant_id)
);
CREATE INDEX IF NOT EXISTS idx_branches_tenant_active ON branches(tenant_id, active, name);

-- A user is a global identity; access to a business is granted only by membership.
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  email_normalized TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL DEFAULT '',
  password_hash TEXT,
  email_verified_at TEXT,
  status TEXT NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'suspended', 'disabled')),
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_users_status ON users(status, created_at DESC);

-- System roles are templates (tenant_id NULL); custom roles are tenant-owned.
CREATE TABLE IF NOT EXISTS roles (
  id TEXT PRIMARY KEY,
  tenant_id TEXT REFERENCES tenants(id) ON DELETE CASCADE,
  role_key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (id, tenant_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_roles_scope_key
  ON roles(COALESCE(tenant_id, '__system__'), role_key);
CREATE INDEX IF NOT EXISTS idx_roles_tenant ON roles(tenant_id, role_key);

CREATE TABLE IF NOT EXISTS permissions (
  id TEXT PRIMARY KEY,
  permission_key TEXT NOT NULL UNIQUE,
  module TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id TEXT NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS tenant_memberships (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  branch_id TEXT,
  status TEXT NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'suspended', 'revoked')),
  invited_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  joined_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (branch_id, tenant_id) REFERENCES branches(id, tenant_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_memberships_tenant_user_global
  ON tenant_memberships(tenant_id, user_id) WHERE branch_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_memberships_tenant_user_branch
  ON tenant_memberships(tenant_id, user_id, branch_id) WHERE branch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_memberships_user_status ON tenant_memberships(user_id, status);
CREATE INDEX IF NOT EXISTS idx_memberships_tenant_branch ON tenant_memberships(tenant_id, branch_id, status);

CREATE TABLE IF NOT EXISTS staff_profiles (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  membership_id TEXT NOT NULL UNIQUE REFERENCES tenant_memberships(id) ON DELETE CASCADE,
  employee_code TEXT,
  phone TEXT,
  department TEXT NOT NULL DEFAULT 'general',
  job_title TEXT NOT NULL DEFAULT '',
  employment_status TEXT NOT NULL DEFAULT 'active' CHECK (employment_status IN ('active', 'on_leave', 'suspended', 'left')),
  hired_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (tenant_id, employee_code)
);
CREATE INDEX IF NOT EXISTS idx_staff_tenant_department ON staff_profiles(tenant_id, department, employment_status);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT REFERENCES tenants(id) ON DELETE SET NULL,
  branch_id TEXT REFERENCES branches(id) ON DELETE SET NULL,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  request_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_tenant_created ON audit_logs(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_actor_created ON audit_logs(actor_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS business_settings (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
  display_timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  currency TEXT NOT NULL DEFAULT 'INR',
  tax_config_json TEXT NOT NULL DEFAULT '{}',
  feature_flags_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Extend existing tenant/service-point records without changing their identities.
ALTER TABLE tenants ADD COLUMN status TEXT NOT NULL DEFAULT 'active'
  CHECK (status IN ('active', 'suspended', 'closed'));
ALTER TABLE tenants ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
UPDATE tenants SET updated_at = datetime('now') WHERE updated_at = '';
ALTER TABLE service_points ADD COLUMN branch_id TEXT REFERENCES branches(id) ON DELETE RESTRICT;

-- Preserve current businesses by assigning every legacy tenant a default branch.
INSERT OR IGNORE INTO branches (id, tenant_id, slug, name, currency)
SELECT 'legacy-' || id, id, 'main', name || ' — Main Branch', currency
FROM tenants;
UPDATE service_points
SET branch_id = 'legacy-' || tenant_id
WHERE branch_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_service_points_branch_active
  ON service_points(tenant_id, branch_id, active, point_type);

-- Permission catalogue. These are capabilities, not UI-only role labels.
INSERT OR IGNORE INTO permissions (id, permission_key, module, description) VALUES
  ('perm.tenant.read', 'tenant.read', 'tenant', 'View business profile and settings'),
  ('perm.tenant.update', 'tenant.update', 'tenant', 'Update business profile and settings'),
  ('perm.branch.read', 'branch.read', 'branches', 'View branches'),
  ('perm.branch.manage', 'branch.manage', 'branches', 'Create, update and deactivate branches'),
  ('perm.staff.read', 'staff.read', 'staff', 'View staff and memberships'),
  ('perm.staff.manage', 'staff.manage', 'staff', 'Invite, update, suspend and revoke staff'),
  ('perm.roles.manage', 'roles.manage', 'staff', 'Manage custom roles and permissions'),
  ('perm.menu.read', 'menu.read', 'menu', 'View menu configuration'),
  ('perm.menu.manage', 'menu.manage', 'menu', 'Manage categories and menu items'),
  ('perm.orders.read', 'orders.read', 'orders', 'View orders'),
  ('perm.orders.manage', 'orders.manage', 'orders', 'Manage order workflow'),
  ('perm.service.read', 'service.read', 'service', 'View service requests'),
  ('perm.service.manage', 'service.manage', 'service', 'Assign and resolve service requests'),
  ('perm.reports.read', 'reports.read', 'reports', 'View business reports'),
  ('perm.superadmin.read', 'superadmin.read', 'platform', 'View platform administration data'),
  ('perm.superadmin.manage', 'superadmin.manage', 'platform', 'Perform platform administration');

-- Global role templates. Memberships still bind every role to a specific tenant.
INSERT OR IGNORE INTO roles (id, tenant_id, role_key, name, description, is_system) VALUES
  ('role.owner', NULL, 'owner', 'Owner', 'Full access to the tenant business.', 1),
  ('role.branch_manager', NULL, 'branch_manager', 'Branch Manager', 'Manage assigned branch operations.', 1),
  ('role.restaurant_manager', NULL, 'restaurant_manager', 'Restaurant Manager', 'Manage restaurant operations.', 1),
  ('role.hotel_manager', NULL, 'hotel_manager', 'Hotel Manager', 'Manage hotel operations.', 1),
  ('role.kitchen', NULL, 'kitchen', 'Kitchen', 'Handle kitchen production tasks.', 1),
  ('role.waiter', NULL, 'waiter', 'Waiter', 'Handle table service requests.', 1),
  ('role.cashier', NULL, 'cashier', 'Cashier', 'Handle counter and billing workflows.', 1),
  ('role.reception', NULL, 'reception', 'Reception', 'Handle front desk workflows.', 1),
  ('role.housekeeping', NULL, 'housekeeping', 'Housekeeping', 'Handle room cleaning tasks.', 1),
  ('role.laundry', NULL, 'laundry', 'Laundry', 'Handle laundry tasks.', 1),
  ('role.maintenance', NULL, 'maintenance', 'Maintenance', 'Handle maintenance tasks.', 1),
  ('role.super_admin', NULL, 'super_admin', 'Super Admin', 'Platform-level administration.', 1);

-- Explicit permission grants for global role templates.
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role.owner', id FROM permissions WHERE permission_key NOT LIKE 'superadmin.%';
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role.branch_manager', id FROM permissions WHERE permission_key IN (
  'tenant.read','branch.read','staff.read','staff.manage','menu.read','menu.manage',
  'orders.read','orders.manage','service.read','service.manage','reports.read'
);
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role.restaurant_manager', id FROM permissions WHERE permission_key IN (
  'tenant.read','branch.read','staff.read','staff.manage','menu.read','menu.manage',
  'orders.read','orders.manage','service.read','service.manage','reports.read'
);
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role.hotel_manager', id FROM permissions WHERE permission_key IN (
  'tenant.read','branch.read','staff.read','staff.manage','orders.read','orders.manage',
  'service.read','service.manage','reports.read'
);
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role.kitchen', id FROM permissions WHERE permission_key IN ('orders.read','orders.manage');
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role.waiter', id FROM permissions WHERE permission_key IN ('orders.read','service.read','service.manage');
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role.cashier', id FROM permissions WHERE permission_key IN ('orders.read','orders.manage');
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role.reception', id FROM permissions WHERE permission_key IN ('tenant.read','orders.read','orders.manage','service.read','service.manage');
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role.housekeeping', id FROM permissions WHERE permission_key IN ('service.read','service.manage');
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role.laundry', id FROM permissions WHERE permission_key IN ('service.read','service.manage');
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role.maintenance', id FROM permissions WHERE permission_key IN ('service.read','service.manage');
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role.super_admin', id FROM permissions WHERE permission_key LIKE 'superadmin.%';

-- One settings row per existing tenant; values are safe defaults, not demo analytics.
INSERT OR IGNORE INTO business_settings (id, tenant_id, display_timezone, currency)
SELECT 'settings-' || id, id, 'Asia/Kolkata', currency FROM tenants;

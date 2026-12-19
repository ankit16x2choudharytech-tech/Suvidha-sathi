-- Configurable commercial plans. Prices intentionally remain unset until approved by the platform operator.
CREATE TABLE IF NOT EXISTS subscription_plans (
  id TEXT PRIMARY KEY,
  plan_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price_paise INTEGER CHECK(price_paise IS NULL OR price_paise>=0),
  currency TEXT NOT NULL DEFAULT 'INR' CHECK(length(currency)=3),
  billing_interval TEXT NOT NULL DEFAULT 'monthly' CHECK(billing_interval IN ('monthly','yearly','custom')),
  branches_limit INTEGER NOT NULL DEFAULT -1 CHECK(branches_limit=-1 OR branches_limit>=0),
  tables_limit INTEGER NOT NULL DEFAULT -1 CHECK(tables_limit=-1 OR tables_limit>=0),
  rooms_limit INTEGER NOT NULL DEFAULT -1 CHECK(rooms_limit=-1 OR rooms_limit>=0),
  employees_limit INTEGER NOT NULL DEFAULT -1 CHECK(employees_limit=-1 OR employees_limit>=0),
  analytics_enabled INTEGER NOT NULL DEFAULT 0 CHECK(analytics_enabled IN (0,1)),
  loyalty_enabled INTEGER NOT NULL DEFAULT 0 CHECK(loyalty_enabled IN (0,1)),
  inventory_enabled INTEGER NOT NULL DEFAULT 0 CHECK(inventory_enabled IN (0,1)),
  advanced_reports_enabled INTEGER NOT NULL DEFAULT 0 CHECK(advanced_reports_enabled IN (0,1)),
  is_public INTEGER NOT NULL DEFAULT 1 CHECK(is_public IN (0,1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_subscription_plans_public ON subscription_plans(is_public,is_active,sort_order);

-- Existing tenants are grandfathered with unlimited access; no existing business is unexpectedly restricted.
INSERT OR IGNORE INTO subscription_plans(id,plan_key,name,description,branches_limit,tables_limit,rooms_limit,employees_limit,
  analytics_enabled,loyalty_enabled,inventory_enabled,advanced_reports_enabled,is_public,is_active,sort_order)
VALUES
 ('plan-legacy','legacy','Legacy','Grandfathered access for businesses created before subscriptions.',-1,-1,-1,-1,1,1,1,1,0,1,0),
 ('plan-starter','starter','Starter','For a single-location hospitality business.',1,20,10,5,0,0,0,0,1,1,1),
 ('plan-growth','growth','Growth','For growing teams managing multiple locations.',3,100,50,30,1,1,1,0,1,1,2),
 ('plan-professional','professional','Professional','For established hospitality operations.',10,500,250,150,1,1,1,1,1,1,3),
 ('plan-enterprise','enterprise','Enterprise','Configurable capacity for large and multi-location operators.',-1,-1,-1,-1,1,1,1,1,1,1,4);

CREATE TABLE IF NOT EXISTS tenant_subscriptions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL REFERENCES subscription_plans(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('trial','active','past_due','cancelled','expired','grandfathered')),
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  trial_ends_at TEXT,
  current_period_start TEXT,
  current_period_end TEXT,
  renewal_at TEXT,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0 CHECK(cancel_at_period_end IN (0,1)),
  provider TEXT,
  provider_customer_id TEXT,
  provider_subscription_id TEXT,
  notes TEXT NOT NULL DEFAULT '',
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tenant_subscriptions_plan_status ON tenant_subscriptions(plan_id,status,renewal_at);

CREATE TABLE IF NOT EXISTS subscription_upgrade_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  current_plan_id TEXT REFERENCES subscription_plans(id) ON DELETE SET NULL,
  requested_plan_id TEXT NOT NULL REFERENCES subscription_plans(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','cancelled')),
  message TEXT NOT NULL DEFAULT '',
  reviewed_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  review_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_subscription_requests_status ON subscription_upgrade_requests(status,created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_subscription_one_pending_request ON subscription_upgrade_requests(tenant_id) WHERE status='pending';

CREATE TABLE IF NOT EXISTS subscription_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  from_plan_id TEXT REFERENCES subscription_plans(id) ON DELETE SET NULL,
  to_plan_id TEXT REFERENCES subscription_plans(id) ON DELETE SET NULL,
  from_status TEXT,
  to_status TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_subscription_events_tenant_created ON subscription_events(tenant_id,created_at DESC);

-- Preserve all existing tenant access without assigning fabricated prices or renewal dates.
INSERT OR IGNORE INTO tenant_subscriptions(id,tenant_id,plan_id,status,started_at,notes)
SELECT 'sub-'||t.id,t.id,'plan-legacy','grandfathered',t.created_at,'Grandfathered before subscription plans were introduced.'
FROM tenants t WHERE t.is_demo=0;
-- Demo tenants receive a separate non-billable legacy assignment and never count as paying tenants.
INSERT OR IGNORE INTO tenant_subscriptions(id,tenant_id,plan_id,status,started_at,notes)
SELECT 'sub-'||t.id,t.id,'plan-legacy','grandfathered',t.created_at,'Demo tenant; excluded from commercial reporting.'
FROM tenants t WHERE t.is_demo=1;


-- Database-level quota guards prevent alternate API paths from bypassing plan limits.
CREATE TRIGGER IF NOT EXISTS subscription_branch_limit_insert BEFORE INSERT ON branches
WHEN NEW.active=1 AND EXISTS (
  SELECT 1 FROM tenant_subscriptions s JOIN subscription_plans p ON p.id=s.plan_id
  WHERE s.tenant_id=NEW.tenant_id AND p.branches_limit>=0
    AND (SELECT COUNT(*) FROM branches b WHERE b.tenant_id=NEW.tenant_id AND b.active=1)>=p.branches_limit
)
BEGIN SELECT RAISE(ABORT,'Subscription branch limit reached'); END;
CREATE TRIGGER IF NOT EXISTS subscription_branch_limit_activate BEFORE UPDATE OF active ON branches
WHEN NEW.active=1 AND OLD.active=0 AND EXISTS (
  SELECT 1 FROM tenant_subscriptions s JOIN subscription_plans p ON p.id=s.plan_id
  WHERE s.tenant_id=NEW.tenant_id AND p.branches_limit>=0
    AND (SELECT COUNT(*) FROM branches b WHERE b.tenant_id=NEW.tenant_id AND b.active=1 AND b.id<>OLD.id)>=p.branches_limit
)
BEGIN SELECT RAISE(ABORT,'Subscription branch limit reached'); END;
CREATE TRIGGER IF NOT EXISTS subscription_service_point_limit_insert BEFORE INSERT ON service_points
WHEN NEW.active=1 AND EXISTS (
  SELECT 1 FROM tenant_subscriptions s JOIN subscription_plans p ON p.id=s.plan_id
  WHERE s.tenant_id=NEW.tenant_id AND
    ((NEW.point_type='table' AND p.tables_limit>=0 AND (SELECT COUNT(*) FROM service_points sp WHERE sp.tenant_id=NEW.tenant_id AND sp.point_type='table' AND sp.active=1)>=p.tables_limit)
     OR (NEW.point_type='room' AND p.rooms_limit>=0 AND (SELECT COUNT(*) FROM service_points sp WHERE sp.tenant_id=NEW.tenant_id AND sp.point_type='room' AND sp.active=1)>=p.rooms_limit))
)
BEGIN SELECT RAISE(ABORT,'Subscription table or room limit reached'); END;
CREATE TRIGGER IF NOT EXISTS subscription_service_point_limit_activate BEFORE UPDATE OF active,point_type ON service_points
WHEN NEW.active=1 AND (OLD.active=0 OR NEW.point_type<>OLD.point_type) AND EXISTS (
  SELECT 1 FROM tenant_subscriptions s JOIN subscription_plans p ON p.id=s.plan_id
  WHERE s.tenant_id=NEW.tenant_id AND
    ((NEW.point_type='table' AND p.tables_limit>=0 AND (SELECT COUNT(*) FROM service_points sp WHERE sp.tenant_id=NEW.tenant_id AND sp.point_type='table' AND sp.active=1 AND sp.id<>OLD.id)>=p.tables_limit)
     OR (NEW.point_type='room' AND p.rooms_limit>=0 AND (SELECT COUNT(*) FROM service_points sp WHERE sp.tenant_id=NEW.tenant_id AND sp.point_type='room' AND sp.active=1 AND sp.id<>OLD.id)>=p.rooms_limit))
)
BEGIN SELECT RAISE(ABORT,'Subscription table or room limit reached'); END;
CREATE TRIGGER IF NOT EXISTS subscription_employee_limit_insert BEFORE INSERT ON tenant_memberships
WHEN NEW.status IN ('active','invited') AND EXISTS (
  SELECT 1 FROM roles r JOIN tenant_subscriptions s ON s.tenant_id=NEW.tenant_id JOIN subscription_plans p ON p.id=s.plan_id
  WHERE r.id=NEW.role_id AND r.role_key NOT IN ('owner','super_admin') AND p.employees_limit>=0
    AND (SELECT COUNT(*) FROM tenant_memberships m JOIN roles mr ON mr.id=m.role_id
      LEFT JOIN staff_profiles sf ON sf.membership_id=m.id AND sf.tenant_id=m.tenant_id
      WHERE m.tenant_id=NEW.tenant_id AND m.status IN ('active','invited') AND mr.role_key NOT IN ('owner','super_admin')
        AND COALESCE(sf.employment_status,'active') IN ('active','on_leave'))>=p.employees_limit
)
BEGIN SELECT RAISE(ABORT,'Subscription employee limit reached'); END;
CREATE TRIGGER IF NOT EXISTS subscription_employee_limit_reactivate BEFORE UPDATE OF status,role_id ON tenant_memberships
WHEN NEW.status IN ('active','invited') AND (OLD.status NOT IN ('active','invited') OR OLD.role_id<>NEW.role_id) AND EXISTS (
  SELECT 1 FROM roles r JOIN tenant_subscriptions s ON s.tenant_id=NEW.tenant_id JOIN subscription_plans p ON p.id=s.plan_id
  WHERE r.id=NEW.role_id AND r.role_key NOT IN ('owner','super_admin') AND p.employees_limit>=0
    AND (SELECT COUNT(*) FROM tenant_memberships m JOIN roles mr ON mr.id=m.role_id
      LEFT JOIN staff_profiles sf ON sf.membership_id=m.id AND sf.tenant_id=m.tenant_id
      WHERE m.tenant_id=NEW.tenant_id AND m.status IN ('active','invited') AND mr.role_key NOT IN ('owner','super_admin')
        AND COALESCE(sf.employment_status,'active') IN ('active','on_leave') AND m.id<>NEW.id)>=p.employees_limit
)
BEGIN SELECT RAISE(ABORT,'Subscription employee limit reached'); END;


CREATE TRIGGER IF NOT EXISTS subscription_events_no_update BEFORE UPDATE ON subscription_events
BEGIN SELECT RAISE(ABORT,'Subscription history is immutable'); END;
CREATE TRIGGER IF NOT EXISTS subscription_events_no_delete BEFORE DELETE ON subscription_events
BEGIN SELECT RAISE(ABORT,'Subscription history is immutable'); END;

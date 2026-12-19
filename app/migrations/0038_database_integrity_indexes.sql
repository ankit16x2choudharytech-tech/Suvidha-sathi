-- Additive integrity guards for legacy single-column relationships that must
-- also remain inside the owning tenant. Keep the existing modular schema intact.

CREATE INDEX IF NOT EXISTS idx_order_items_tenant_order
  ON order_items(tenant_id, order_id);
CREATE INDEX IF NOT EXISTS idx_menu_categories_tenant_sort
  ON menu_categories(tenant_id, sort_order, name);
CREATE INDEX IF NOT EXISTS idx_orders_tenant_point_status_created
  ON orders(tenant_id, service_point_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_service_requests_tenant_point_status
  ON service_requests(tenant_id, service_point_id, status, created_at DESC);

CREATE TRIGGER IF NOT EXISTS service_points_branch_tenant_insert
BEFORE INSERT ON service_points
WHEN NEW.branch_id IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM branches b WHERE b.id=NEW.branch_id AND b.tenant_id=NEW.tenant_id)
BEGIN SELECT RAISE(ABORT,'SERVICE_POINT_BRANCH_TENANT_MISMATCH'); END;
CREATE TRIGGER IF NOT EXISTS service_points_branch_tenant_update
BEFORE UPDATE OF tenant_id,branch_id ON service_points
WHEN NEW.branch_id IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM branches b WHERE b.id=NEW.branch_id AND b.tenant_id=NEW.tenant_id)
BEGIN SELECT RAISE(ABORT,'SERVICE_POINT_BRANCH_TENANT_MISMATCH'); END;

CREATE TRIGGER IF NOT EXISTS menu_items_category_tenant_insert
BEFORE INSERT ON menu_items
WHEN NEW.category_id IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM menu_categories c WHERE c.id=NEW.category_id AND c.tenant_id=NEW.tenant_id)
BEGIN SELECT RAISE(ABORT,'MENU_CATEGORY_TENANT_MISMATCH'); END;
CREATE TRIGGER IF NOT EXISTS menu_items_category_tenant_update
BEFORE UPDATE OF tenant_id,category_id ON menu_items
WHEN NEW.category_id IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM menu_categories c WHERE c.id=NEW.category_id AND c.tenant_id=NEW.tenant_id)
BEGIN SELECT RAISE(ABORT,'MENU_CATEGORY_TENANT_MISMATCH'); END;

CREATE TRIGGER IF NOT EXISTS orders_related_tenant_insert
BEFORE INSERT ON orders
WHEN NOT EXISTS (SELECT 1 FROM service_points sp WHERE sp.id=NEW.service_point_id AND sp.tenant_id=NEW.tenant_id)
 OR (NEW.assigned_to_membership_id IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM tenant_memberships m JOIN service_points sp ON sp.id=NEW.service_point_id
   WHERE m.id=NEW.assigned_to_membership_id AND m.tenant_id=NEW.tenant_id
     AND (m.branch_id IS NULL OR m.branch_id=sp.branch_id)))
 OR (NEW.group_session_id IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM group_order_sessions g WHERE g.id=NEW.group_session_id AND g.tenant_id=NEW.tenant_id))
 OR (NEW.coupon_id IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM loyalty_coupons c WHERE c.id=NEW.coupon_id AND c.tenant_id=NEW.tenant_id))
 OR (NEW.reward_id IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM loyalty_rewards r WHERE r.id=NEW.reward_id AND r.tenant_id=NEW.tenant_id))
BEGIN SELECT RAISE(ABORT,'ORDER_RELATED_TENANT_MISMATCH'); END;
CREATE TRIGGER IF NOT EXISTS orders_related_tenant_update
BEFORE UPDATE OF tenant_id,service_point_id,assigned_to_membership_id,group_session_id,coupon_id,reward_id ON orders
WHEN NOT EXISTS (SELECT 1 FROM service_points sp WHERE sp.id=NEW.service_point_id AND sp.tenant_id=NEW.tenant_id)
 OR (NEW.assigned_to_membership_id IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM tenant_memberships m JOIN service_points sp ON sp.id=NEW.service_point_id
   WHERE m.id=NEW.assigned_to_membership_id AND m.tenant_id=NEW.tenant_id
     AND (m.branch_id IS NULL OR m.branch_id=sp.branch_id)))
 OR (NEW.group_session_id IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM group_order_sessions g WHERE g.id=NEW.group_session_id AND g.tenant_id=NEW.tenant_id))
 OR (NEW.coupon_id IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM loyalty_coupons c WHERE c.id=NEW.coupon_id AND c.tenant_id=NEW.tenant_id))
 OR (NEW.reward_id IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM loyalty_rewards r WHERE r.id=NEW.reward_id AND r.tenant_id=NEW.tenant_id))
BEGIN SELECT RAISE(ABORT,'ORDER_RELATED_TENANT_MISMATCH'); END;

CREATE TRIGGER IF NOT EXISTS order_items_related_tenant_insert
BEFORE INSERT ON order_items
WHEN NOT EXISTS (SELECT 1 FROM orders o WHERE o.id=NEW.order_id AND o.tenant_id=NEW.tenant_id)
 OR NOT EXISTS (SELECT 1 FROM menu_items mi WHERE mi.id=NEW.menu_item_id AND mi.tenant_id=NEW.tenant_id)
BEGIN SELECT RAISE(ABORT,'ORDER_ITEM_RELATED_TENANT_MISMATCH'); END;
CREATE TRIGGER IF NOT EXISTS order_items_related_tenant_update
BEFORE UPDATE OF tenant_id,order_id,menu_item_id ON order_items
WHEN NOT EXISTS (SELECT 1 FROM orders o WHERE o.id=NEW.order_id AND o.tenant_id=NEW.tenant_id)
 OR NOT EXISTS (SELECT 1 FROM menu_items mi WHERE mi.id=NEW.menu_item_id AND mi.tenant_id=NEW.tenant_id)
BEGIN SELECT RAISE(ABORT,'ORDER_ITEM_RELATED_TENANT_MISMATCH'); END;

CREATE TRIGGER IF NOT EXISTS service_requests_related_tenant_insert
BEFORE INSERT ON service_requests
WHEN NOT EXISTS (SELECT 1 FROM service_points sp WHERE sp.id=NEW.service_point_id AND sp.tenant_id=NEW.tenant_id)
 OR (NEW.assigned_to_membership_id IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM tenant_memberships m JOIN service_points sp ON sp.id=NEW.service_point_id
   WHERE m.id=NEW.assigned_to_membership_id AND m.tenant_id=NEW.tenant_id
     AND (m.branch_id IS NULL OR m.branch_id=sp.branch_id)))
BEGIN SELECT RAISE(ABORT,'SERVICE_REQUEST_RELATED_TENANT_MISMATCH'); END;
CREATE TRIGGER IF NOT EXISTS service_requests_related_tenant_update
BEFORE UPDATE OF tenant_id,service_point_id,assigned_to_membership_id ON service_requests
WHEN NOT EXISTS (SELECT 1 FROM service_points sp WHERE sp.id=NEW.service_point_id AND sp.tenant_id=NEW.tenant_id)
 OR (NEW.assigned_to_membership_id IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM tenant_memberships m JOIN service_points sp ON sp.id=NEW.service_point_id
   WHERE m.id=NEW.assigned_to_membership_id AND m.tenant_id=NEW.tenant_id
     AND (m.branch_id IS NULL OR m.branch_id=sp.branch_id)))
BEGIN SELECT RAISE(ABORT,'SERVICE_REQUEST_RELATED_TENANT_MISMATCH'); END;

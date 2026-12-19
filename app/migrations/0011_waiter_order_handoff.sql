-- Separate kitchen production permissions from waiter table-service completion.
INSERT OR IGNORE INTO permissions (id, permission_key, module, description)
VALUES ('perm.orders.serve', 'orders.serve', 'orders', 'Mark ready orders as served to the guest');
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT role_id, 'perm.orders.serve'
FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
WHERE p.permission_key = 'orders.manage'
  AND rp.role_id IN ('role.owner', 'role.branch_manager', 'role.restaurant_manager', 'role.hotel_manager');
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role.waiter', id FROM permissions WHERE permission_key = 'orders.serve';

-- Branch managers can manage only their assigned branch; the authorization
-- helper still requires a matching branch_id for this permission.
INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role.branch_manager', id
FROM permissions
WHERE permission_key = 'branch.manage';

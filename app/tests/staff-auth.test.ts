import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

function makeDatabase() {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  const migrationDirectory = new URL("../migrations/", import.meta.url).pathname;
  const migrations = readdirSync(migrationDirectory).filter((name) => name.endsWith(".sql")).sort();
  const tenantId = randomUUID();
  const ownerId = randomUUID();
  const branchId = randomUUID();
  const pointId = randomUUID();
  const ownerSessionId = randomUUID();
  const customerSessionId = randomUUID();

  for (const migration of migrations) {
    if (migration === "0009_staff_access.sql") {
      db.query("INSERT INTO tenants (id, slug, name, kind, email, currency) VALUES (?, ?, ?, 'restaurant', ?, 'INR')")
        .run(tenantId, "staff-test-tenant", "Staff Test", "owner@staff.test");
      db.query("INSERT INTO branches (id, tenant_id, slug, name) VALUES (?, ?, 'main', 'Main Branch')")
        .run(branchId, tenantId);
      db.query("INSERT INTO users (id, email, email_normalized, full_name, password_hash, email_verified_at, status) VALUES (?, ?, ?, 'Test Owner', '$argon2id$test', datetime('now'), 'active')")
        .run(ownerId, "owner@staff.test", "owner@staff.test");
      db.query("INSERT INTO service_points (id, tenant_id, code, label, point_type, branch_id) VALUES (?, ?, 'T-1', 'Table 1', 'table', ?)")
        .run(pointId, tenantId, branchId);
      db.query("INSERT INTO auth_sessions (id, token_hash, subject_type, user_id, tenant_id, email_normalized, expires_at) VALUES (?, ?, 'owner', ?, ?, ?, datetime('now', '+1 day'))")
        .run(ownerSessionId, "a".repeat(64), ownerId, tenantId, "owner@staff.test");
      db.query("INSERT INTO auth_sessions (id, token_hash, subject_type, tenant_id, email_normalized, service_point_id, expires_at) VALUES (?, ?, 'customer', ?, ?, ?, datetime('now', '+1 day'))")
        .run(customerSessionId, "b".repeat(64), tenantId, "guest@staff.test", pointId);
    }
    const sql = readFileSync(join(migrationDirectory, migration), "utf8");
    if (sql.replace(/--[^\n]*/g, "").trim()) db.exec(sql);
  }
  return { db, tenantId, branchId, ownerId, ownerSessionId, customerSessionId };
}

test("staff invitation, activation, role scope and session lifecycle are membership-bound", () => {
  const { db, tenantId, branchId, ownerId, ownerSessionId, customerSessionId } = makeDatabase();
  try {
    const preserved = db.query("SELECT id, subject_type, membership_id FROM auth_sessions ORDER BY subject_type").all() as Array<{ id: string; subject_type: string; membership_id: string | null }>;
    expect(preserved).toHaveLength(2);
    expect(preserved.find((row) => row.id === ownerSessionId)?.subject_type).toBe("owner");
    expect(preserved.find((row) => row.id === customerSessionId)?.subject_type).toBe("customer");

    const staffId = randomUUID();
    const membershipId = randomUUID();
    const challengeId = randomUUID();
    const sessionId = randomUUID();
    const email = "kitchen@staff.test";
    db.query("INSERT INTO users (id, email, email_normalized, full_name, status) VALUES (?, ?, ?, 'Kitchen Staff', 'invited')")
      .run(staffId, email, email);
    db.query("INSERT INTO tenant_memberships (id, tenant_id, user_id, role_id, branch_id, status, invited_by_user_id) VALUES (?, ?, ?, 'role.kitchen', ?, 'invited', ?)")
      .run(membershipId, tenantId, staffId, branchId, ownerId);
    db.query("INSERT INTO staff_profiles (id, tenant_id, membership_id, department, employment_status) VALUES (?, ?, ?, 'kitchen', 'active')")
      .run(randomUUID(), tenantId, membershipId);
    db.query("INSERT INTO otp_challenges (id, email_normalized, purpose, code_hash, context_json, tenant_id, expires_at, resend_after) VALUES (?, ?, 'staff_invite', ?, ?, ?, datetime('now', '+24 hours'), datetime('now', '-1 minute'))")
      .run(challengeId, email, "c".repeat(64), JSON.stringify({ membershipId }), tenantId);

    const claim = randomUUID();
    const claimWrite = db.query("UPDATE otp_challenges SET consumed_at = datetime('now'), context_json = json_set(context_json, '$.claim', ?) WHERE id = ? AND consumed_at IS NULL AND attempts < 5 AND julianday(expires_at) > julianday('now')")
      .run(claim, challengeId);
    const membershipWrite = db.query("UPDATE tenant_memberships SET status = 'active', joined_at = COALESCE(joined_at, datetime('now')), updated_at = datetime('now') WHERE id = ? AND user_id = ? AND tenant_id = ? AND status = 'invited' AND EXISTS (SELECT 1 FROM otp_challenges WHERE id = ? AND json_extract(context_json, '$.claim') = ?)")
      .run(membershipId, staffId, tenantId, challengeId, claim);
    const userWrite = db.query("UPDATE users SET password_hash = COALESCE(password_hash, '$argon2id$test'), status = 'active', email_verified_at = COALESCE(email_verified_at, datetime('now')), updated_at = datetime('now') WHERE id = ? AND status IN ('invited', 'active') AND EXISTS (SELECT 1 FROM tenant_memberships WHERE id = ? AND user_id = ? AND status = 'active') AND EXISTS (SELECT 1 FROM otp_challenges WHERE id = ? AND json_extract(context_json, '$.claim') = ?)")
      .run(staffId, membershipId, staffId, challengeId, claim);
    const profileWrite = db.query("UPDATE staff_profiles SET employment_status = 'active', updated_at = datetime('now') WHERE membership_id = ? AND tenant_id = ? AND EXISTS (SELECT 1 FROM tenant_memberships WHERE id = ? AND status = 'active')")
      .run(membershipId, tenantId, membershipId);
    expect([claimWrite.changes, membershipWrite.changes, userWrite.changes, profileWrite.changes]).toEqual([1, 1, 1, 1]);

    db.query("INSERT INTO auth_sessions (id, token_hash, subject_type, user_id, tenant_id, membership_id, email_normalized, expires_at) VALUES (?, ?, 'staff', ?, ?, ?, ?, datetime('now', '+12 hours'))")
      .run(sessionId, "d".repeat(64), staffId, tenantId, membershipId, email);
    const staffSession = db.query("SELECT s.id, m.branch_id, r.role_key FROM auth_sessions s JOIN users u ON u.id = s.user_id JOIN tenant_memberships m ON m.id = s.membership_id AND m.user_id = s.user_id AND m.tenant_id = s.tenant_id JOIN roles r ON r.id = m.role_id JOIN tenants t ON t.id = m.tenant_id LEFT JOIN branches b ON b.id = m.branch_id AND b.tenant_id = m.tenant_id WHERE s.id = ? AND s.subject_type = 'staff' AND s.revoked_at IS NULL AND julianday(s.expires_at) > julianday('now') AND u.status = 'active' AND m.status = 'active' AND t.status = 'active' AND (m.branch_id IS NULL OR b.active = 1) AND r.role_key NOT IN ('owner', 'super_admin')")
      .get(sessionId) as { id: string; branch_id: string; role_key: string } | null;
    expect(staffSession).toEqual({ id: sessionId, branch_id: branchId, role_key: "kitchen" });

    const kitchenStaffManage = db.query("SELECT count(*) AS count FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = 'role.kitchen' AND p.permission_key = 'staff.manage'")
      .get() as { count: number };
    const managerStaffManage = db.query("SELECT count(*) AS count FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = 'role.branch_manager' AND p.permission_key = 'staff.manage'")
      .get() as { count: number };
    expect(kitchenStaffManage.count).toBe(0);
    expect(managerStaffManage.count).toBe(1);
    const kitchenServe = db.query("SELECT count(*) AS count FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = 'role.kitchen' AND p.permission_key = 'orders.serve'")
      .get() as { count: number };
    const waiterServe = db.query("SELECT count(*) AS count FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = 'role.waiter' AND p.permission_key = 'orders.serve'")
      .get() as { count: number };
    expect(kitchenServe.count).toBe(0);
    expect(waiterServe.count).toBe(1);

    const secondBranchId = randomUUID();
    const secondStaffId = randomUUID();
    const secondMembershipId = randomUUID();
    db.query("INSERT INTO branches (id, tenant_id, slug, name) VALUES (?, ?, 'second', 'Second Branch')")
      .run(secondBranchId, tenantId);
    db.query("INSERT INTO users (id, email, email_normalized, full_name, status) VALUES (?, 'other@staff.test', 'other@staff.test', 'Other Staff', 'active')")
      .run(secondStaffId);
    db.query("INSERT INTO tenant_memberships (id, tenant_id, user_id, role_id, branch_id, status) VALUES (?, ?, ?, 'role.waiter', ?, 'active')")
      .run(secondMembershipId, tenantId, secondStaffId, secondBranchId);
    const branchManagerView = db.query("SELECT id FROM tenant_memberships WHERE tenant_id = ? AND role_id != 'role.owner' AND branch_id = ?")
      .all(tenantId, branchId) as Array<{ id: string }>;
    expect(branchManagerView.map((row) => row.id)).toContain(membershipId);
    expect(branchManagerView.map((row) => row.id)).not.toContain(secondMembershipId);

    db.query("UPDATE tenant_memberships SET status = 'suspended' WHERE id = ? AND tenant_id = ? AND EXISTS (SELECT 1 FROM staff_profiles WHERE membership_id = ? AND tenant_id = ?)")
      .run(membershipId, tenantId, membershipId, tenantId);
    db.query("UPDATE staff_profiles SET employment_status = 'suspended' WHERE membership_id = ? AND tenant_id = ? AND EXISTS (SELECT 1 FROM tenant_memberships WHERE id = ? AND tenant_id = ? AND status = 'suspended')")
      .run(membershipId, tenantId, membershipId, tenantId);
    db.query("UPDATE auth_sessions SET revoked_at = datetime('now') WHERE membership_id = ? AND subject_type = 'staff' AND revoked_at IS NULL AND EXISTS (SELECT 1 FROM tenant_memberships WHERE id = ? AND status = 'suspended')")
      .run(membershipId, membershipId);
    const stillValid = db.query("SELECT count(*) AS count FROM auth_sessions s JOIN tenant_memberships m ON m.id = s.membership_id WHERE s.id = ? AND s.revoked_at IS NULL AND m.status = 'active'")
      .get(sessionId) as { count: number };
    expect(stillValid.count).toBe(0);

    db.query("UPDATE tenant_memberships SET status = 'revoked' WHERE id = ? AND tenant_id = ?")
      .run(membershipId, tenantId);
    db.query("UPDATE staff_profiles SET employment_status = 'left' WHERE membership_id = ? AND tenant_id = ?")
      .run(membershipId, tenantId);
    db.query("UPDATE tenant_memberships SET role_id = 'role.waiter', branch_id = ?, status = 'invited', joined_at = NULL WHERE id = ? AND status = 'revoked' AND EXISTS (SELECT 1 FROM staff_profiles WHERE membership_id = ?)")
      .run(branchId, membershipId, membershipId);
    db.query("UPDATE staff_profiles SET employment_status = 'active' WHERE membership_id = ? AND EXISTS (SELECT 1 FROM tenant_memberships WHERE id = ? AND status = 'invited')")
      .run(membershipId, membershipId);
    const reinvited = db.query("SELECT status, role_id FROM tenant_memberships WHERE id = ?")
      .get(membershipId) as { status: string; role_id: string };
    expect(reinvited).toEqual({ status: "invited", role_id: "role.waiter" });
    expect(db.query("SELECT revoked_at FROM auth_sessions WHERE id = ?").get(sessionId)).not.toBeNull();
    expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
  } finally {
    db.close();
  }
});

test("cancelled staff invitations consume their activation code", () => {
  const { db, tenantId, branchId } = makeDatabase();
  try {
    const userId = randomUUID();
    const membershipId = randomUUID();
    const challengeId = randomUUID();
    db.query("INSERT INTO users (id, email, email_normalized, full_name, status) VALUES (?, 'invite@staff.test', 'invite@staff.test', 'Invitee', 'invited')")
      .run(userId);
    db.query("INSERT INTO tenant_memberships (id, tenant_id, user_id, role_id, branch_id, status) VALUES (?, ?, ?, 'role.waiter', ?, 'invited')")
      .run(membershipId, tenantId, userId, branchId);
    db.query("INSERT INTO staff_profiles (id, tenant_id, membership_id, employment_status) VALUES (?, ?, ?, 'active')")
      .run(randomUUID(), tenantId, membershipId);
    db.query("INSERT INTO otp_challenges (id, email_normalized, purpose, code_hash, context_json, tenant_id, expires_at, resend_after) VALUES (?, 'invite@staff.test', 'staff_invite', ?, ?, ?, datetime('now', '+1 day'), datetime('now', '+1 minute'))")
      .run(challengeId, "e".repeat(64), JSON.stringify({ membershipId }), tenantId);
    db.query("UPDATE tenant_memberships SET status = 'revoked' WHERE id = ? AND tenant_id = ? AND EXISTS (SELECT 1 FROM staff_profiles WHERE membership_id = ? AND tenant_id = ?)")
      .run(membershipId, tenantId, membershipId, tenantId);
    db.query("UPDATE staff_profiles SET employment_status = 'left' WHERE membership_id = ? AND tenant_id = ? AND EXISTS (SELECT 1 FROM tenant_memberships WHERE id = ? AND tenant_id = ? AND status = 'revoked')")
      .run(membershipId, tenantId, membershipId, tenantId);
    db.query("UPDATE otp_challenges SET consumed_at = datetime('now') WHERE tenant_id = ? AND purpose = 'staff_invite' AND consumed_at IS NULL AND json_extract(context_json, '$.membershipId') = ?")
      .run(tenantId, membershipId);
    const challenge = db.query("SELECT consumed_at FROM otp_challenges WHERE id = ?").get(challengeId) as { consumed_at: string | null };
    expect(challenge.consumed_at).not.toBeNull();
  } finally {
    db.close();
  }
});

test("kitchen and waiter operations stay branch-scoped and record request assignment", () => {
  const { db, tenantId, branchId } = makeDatabase();
  try {
    const secondBranchId = randomUUID();
    const secondPointId = randomUUID();
    const secondRequestId = randomUUID();
    const firstRequestId = randomUUID();
    const staffId = randomUUID();
    const membershipId = randomUUID();
    db.query("INSERT INTO branches (id, tenant_id, slug, name) VALUES (?, ?, 'ops-second', 'Ops Second')")
      .run(secondBranchId, tenantId);
    db.query("INSERT INTO service_points (id, tenant_id, code, label, point_type, branch_id) VALUES (?, ?, 'T-2', 'Table 2', 'table', ?)")
      .run(secondPointId, tenantId, secondBranchId);
    db.query("INSERT INTO users (id, email, email_normalized, full_name, status) VALUES (?, 'waiter-ops@staff.test', 'waiter-ops@staff.test', 'Waiter Ops', 'active')")
      .run(staffId);
    db.query("INSERT INTO tenant_memberships (id, tenant_id, user_id, role_id, branch_id, status) VALUES (?, ?, ?, 'role.waiter', ?, 'active')")
      .run(membershipId, tenantId, staffId, branchId);
    const firstPoint = db.query("SELECT id FROM service_points WHERE tenant_id = ? AND branch_id = ? LIMIT 1")
      .get(tenantId, branchId) as { id: string };
    db.query("INSERT INTO service_requests (id, tenant_id, service_point_id, request_type, note) VALUES (?, ?, ?, 'waiter', 'Water please')")
      .run(firstRequestId, tenantId, firstPoint.id);
    db.query("INSERT INTO service_requests (id, tenant_id, service_point_id, request_type) VALUES (?, ?, ?, 'waiter')")
      .run(secondRequestId, tenantId, secondPointId);

    const firstUpdate = db.query(
      `UPDATE service_requests SET status = 'in_progress', assigned_to_membership_id = ?, updated_at = datetime('now')
       WHERE id = ? AND tenant_id = ? AND status = 'open'
         AND EXISTS (SELECT 1 FROM service_points sp WHERE sp.id = service_requests.service_point_id AND sp.branch_id = ?)`
    ).run(membershipId, firstRequestId, tenantId, branchId);
    const crossBranchUpdate = db.query(
      `UPDATE service_requests SET status = 'in_progress', assigned_to_membership_id = ?
       WHERE id = ? AND tenant_id = ? AND status = 'open'
         AND EXISTS (SELECT 1 FROM service_points sp WHERE sp.id = service_requests.service_point_id AND sp.branch_id = ?)`
    ).run(membershipId, secondRequestId, tenantId, branchId);
    expect(firstUpdate.changes).toBe(1);
    expect(crossBranchUpdate.changes).toBe(0);
    const assigned = db.query("SELECT status, assigned_to_membership_id FROM service_requests WHERE id = ?")
      .get(firstRequestId) as { status: string; assigned_to_membership_id: string };
    expect(assigned).toEqual({ status: "in_progress", assigned_to_membership_id: membershipId });
    expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
  } finally {
    db.close();
  }
});

test("owner central assignment accepts eligible staff only from the request branch", () => {
  const { db, tenantId, branchId } = makeDatabase();
  try {
    const secondBranchId = randomUUID();
    db.query("INSERT INTO branches (id, tenant_id, slug, name) VALUES (?, ?, 'central-second', 'Second Branch')")
      .run(secondBranchId, tenantId);
    const staffA = randomUUID();
    const staffB = randomUUID();
    const memberA = randomUUID();
    const memberB = randomUUID();
    db.query("INSERT INTO users (id, email, email_normalized, full_name, status) VALUES (?, 'a@central.test', 'a@central.test', 'Waiter A', 'active'), (?, 'b@central.test', 'b@central.test', 'Waiter B', 'active')")
      .run(staffA, staffB);
    db.query("INSERT INTO tenant_memberships (id, tenant_id, user_id, role_id, branch_id, status) VALUES (?, ?, ?, 'role.waiter', ?, 'active'), (?, ?, ?, 'role.waiter', ?, 'active')")
      .run(memberA, tenantId, staffA, branchId, memberB, tenantId, staffB, secondBranchId);
    const point = db.query("SELECT id FROM service_points WHERE tenant_id = ? AND branch_id = ? LIMIT 1")
      .get(tenantId, branchId) as { id: string };
    const requestId = randomUUID();
    db.query("INSERT INTO service_requests (id, tenant_id, service_point_id, request_type) VALUES (?, ?, ?, 'waiter')")
      .run(requestId, tenantId, point.id);
    const eligible = db.query(
      `SELECT m.id FROM tenant_memberships m JOIN users u ON u.id = m.user_id AND u.status = 'active'
       JOIN roles r ON r.id = m.role_id JOIN role_permissions rp ON rp.role_id = r.id
       JOIN permissions p ON p.id = rp.permission_id AND p.permission_key = 'service.manage'
       WHERE m.id = ? AND m.tenant_id = ? AND m.branch_id = ? AND m.status = 'active' LIMIT 1`
    ).get(memberA, tenantId, branchId) as { id: string } | null;
    const crossBranch = db.query(
      `SELECT m.id FROM tenant_memberships m JOIN users u ON u.id = m.user_id AND u.status = 'active'
       JOIN roles r ON r.id = m.role_id JOIN role_permissions rp ON rp.role_id = r.id
       JOIN permissions p ON p.id = rp.permission_id AND p.permission_key = 'service.manage'
       WHERE m.id = ? AND m.tenant_id = ? AND m.branch_id = ? AND m.status = 'active' LIMIT 1`
    ).get(memberB, tenantId, branchId) as { id: string } | null;
    expect(eligible?.id).toBe(memberA);
    expect(crossBranch).toBeNull();
    const assigned = db.query("UPDATE service_requests SET assigned_to_membership_id = ?, status = 'in_progress', updated_at = datetime('now') WHERE id = ? AND tenant_id = ? AND status IN ('open','in_progress') AND EXISTS (SELECT 1 FROM service_points sp WHERE sp.id = service_requests.service_point_id AND sp.tenant_id = service_requests.tenant_id AND sp.branch_id = ?)")
      .run(eligible!.id, requestId, tenantId, branchId);
    expect(assigned.changes).toBe(1);
    const row = db.query("SELECT assigned_to_membership_id, status FROM service_requests WHERE id = ?")
      .get(requestId) as { assigned_to_membership_id: string; status: string };
    expect(row).toEqual({ assigned_to_membership_id: memberA, status: "in_progress" });
    expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
  } finally {
    db.close();
  }
});


test("kitchen order assignment accepts active same-branch kitchen staff only", () => {
  const { db, tenantId, branchId } = makeDatabase();
  try {
    const secondBranchId = randomUUID();
    db.query("INSERT INTO branches (id, tenant_id, slug, name) VALUES (?, ?, 'kitchen-second', 'Kitchen Second')")
      .run(secondBranchId, tenantId);
    const secondPointId = randomUUID();
    db.query("INSERT INTO service_points (id, tenant_id, code, label, point_type, branch_id) VALUES (?, ?, 'K-2', 'Table K2', 'table', ?)")
      .run(secondPointId, tenantId, secondBranchId);
    const kitchenUserId = randomUUID();
    const kitchenMembershipId = randomUUID();
    const otherKitchenUserId = randomUUID();
    const otherKitchenMembershipId = randomUUID();
    const waiterUserId = randomUUID();
    const waiterMembershipId = randomUUID();
    db.query("INSERT INTO users (id, email, email_normalized, full_name, status) VALUES (?, 'cook-a@test.local', 'cook-a@test.local', 'Cook A', 'active'), (?, 'cook-b@test.local', 'cook-b@test.local', 'Cook B', 'active'), (?, 'waiter@test.local', 'waiter@test.local', 'Waiter', 'active')")
      .run(kitchenUserId, otherKitchenUserId, waiterUserId);
    db.query("INSERT INTO tenant_memberships (id, tenant_id, user_id, role_id, branch_id, status) VALUES (?, ?, ?, 'role.kitchen', ?, 'active'), (?, ?, ?, 'role.kitchen', ?, 'active'), (?, ?, ?, 'role.waiter', ?, 'active')")
      .run(kitchenMembershipId, tenantId, kitchenUserId, branchId, otherKitchenMembershipId, tenantId, otherKitchenUserId, secondBranchId, waiterMembershipId, tenantId, waiterUserId, branchId);
    db.query("INSERT INTO staff_profiles (id, tenant_id, membership_id, department, employment_status) VALUES (?, ?, ?, 'kitchen', 'active'), (?, ?, ?, 'kitchen', 'active'), (?, ?, ?, 'service', 'active')")
      .run(randomUUID(), tenantId, kitchenMembershipId, randomUUID(), tenantId, otherKitchenMembershipId, randomUUID(), tenantId, waiterMembershipId);
    const point = db.query("SELECT id FROM service_points WHERE tenant_id = ? AND branch_id = ? LIMIT 1")
      .get(tenantId, branchId) as { id: string };
    const orderId = randomUUID();
    db.query("INSERT INTO orders (id, tenant_id, service_point_id, order_number, status, total_paise) VALUES (?, ?, ?, 501, 'received', 12000)")
      .run(orderId, tenantId, point.id);
    const eligible = db.query(
      `SELECT m.id FROM tenant_memberships m JOIN users u ON u.id = m.user_id AND u.status = 'active'
       JOIN staff_profiles sf ON sf.membership_id = m.id AND sf.tenant_id = m.tenant_id AND sf.employment_status = 'active'
       JOIN roles r ON r.id = m.role_id AND r.role_key = 'kitchen'
       WHERE m.id = ? AND m.tenant_id = ? AND m.branch_id = ? AND m.status = 'active' LIMIT 1`
    ).get(kitchenMembershipId, tenantId, branchId) as { id: string } | null;
    const crossBranch = db.query(
      `SELECT m.id FROM tenant_memberships m JOIN users u ON u.id = m.user_id AND u.status = 'active'
       JOIN staff_profiles sf ON sf.membership_id = m.id AND sf.tenant_id = m.tenant_id AND sf.employment_status = 'active'
       JOIN roles r ON r.id = m.role_id AND r.role_key = 'kitchen'
       WHERE m.id = ? AND m.tenant_id = ? AND m.branch_id = ? AND m.status = 'active' LIMIT 1`
    ).get(otherKitchenMembershipId, tenantId, branchId) as { id: string } | null;
    const wrongRole = db.query(
      `SELECT m.id FROM tenant_memberships m JOIN users u ON u.id = m.user_id AND u.status = 'active'
       JOIN staff_profiles sf ON sf.membership_id = m.id AND sf.tenant_id = m.tenant_id AND sf.employment_status = 'active'
       JOIN roles r ON r.id = m.role_id AND r.role_key = 'kitchen'
       WHERE m.id = ? AND m.tenant_id = ? AND m.branch_id = ? AND m.status = 'active' LIMIT 1`
    ).get(waiterMembershipId, tenantId, branchId) as { id: string } | null;
    expect(eligible?.id).toBe(kitchenMembershipId);
    expect(crossBranch).toBeNull();
    expect(wrongRole).toBeNull();
    const assigned = db.query(
      `UPDATE orders SET assigned_to_membership_id = ? WHERE id = ? AND tenant_id = ? AND status IN ('received','preparing')
       AND EXISTS (SELECT 1 FROM service_points sp WHERE sp.id = orders.service_point_id AND sp.tenant_id = orders.tenant_id AND sp.branch_id = ?)`
    ).run(eligible!.id, orderId, tenantId, branchId);
    const rejectedCrossBranch = db.query(
      `UPDATE orders SET assigned_to_membership_id = ? WHERE id = ? AND tenant_id = ? AND status IN ('received','preparing')
       AND EXISTS (SELECT 1 FROM service_points sp WHERE sp.id = orders.service_point_id AND sp.tenant_id = orders.tenant_id AND sp.branch_id = ?)`
    ).run(otherKitchenMembershipId, orderId, tenantId, secondBranchId);
    expect(assigned.changes).toBe(1);
    expect(rejectedCrossBranch.changes).toBe(0);
    const row = db.query("SELECT assigned_to_membership_id FROM orders WHERE id = ?").get(orderId) as { assigned_to_membership_id: string };
    expect(row.assigned_to_membership_id).toBe(kitchenMembershipId);
    const assignedKitchenUpdate = db.query(
      `UPDATE orders SET status = 'preparing' WHERE id = ? AND tenant_id = ? AND status = 'received'
       AND (assigned_to_membership_id IS NULL OR assigned_to_membership_id = ?)`
    ).run(orderId, tenantId, otherKitchenMembershipId);
    const ownerKitchenUpdate = db.query(
      `UPDATE orders SET status = 'preparing' WHERE id = ? AND tenant_id = ? AND status = 'received'
       AND (assigned_to_membership_id IS NULL OR assigned_to_membership_id = ?)`
    ).run(orderId, tenantId, kitchenMembershipId);
    expect(assignedKitchenUpdate.changes).toBe(0);
    expect(ownerKitchenUpdate.changes).toBe(1);
    expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
  } finally {
    db.close();
  }
});

test("POS ledger prevents overpayment, limits refunds and reconciles cashier shift cash", () => {
  const { db, tenantId, branchId } = makeDatabase();
  try {
    const cashierUserId = randomUUID();
    const cashierMembershipId = randomUUID();
    db.query("INSERT INTO users (id, email, email_normalized, full_name, status) VALUES (?, 'cashier@staff.test', 'cashier@staff.test', 'Cashier', 'active')")
      .run(cashierUserId);
    db.query("INSERT INTO tenant_memberships (id, tenant_id, user_id, role_id, branch_id, status) VALUES (?, ?, ?, 'role.cashier', ?, 'active')")
      .run(cashierMembershipId, tenantId, cashierUserId, branchId);
    const cashPermission = db.query(
      "SELECT count(*) AS count FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = 'role.cashier' AND p.permission_key = 'payments.manage'",
    ).get() as { count: number };
    expect(cashPermission.count).toBe(1);
    const point = db.query("SELECT id FROM service_points WHERE tenant_id = ? AND branch_id = ? LIMIT 1")
      .get(tenantId, branchId) as { id: string };
    const orderId = randomUUID();
    db.query("INSERT INTO orders (id, tenant_id, service_point_id, order_number, status, total_paise) VALUES (?, ?, ?, 801, 'served', 10000)")
      .run(orderId, tenantId, point.id);
    const shiftId = randomUUID();
    db.query("INSERT INTO cashier_shifts (id, tenant_id, branch_id, membership_id, opening_float_paise) VALUES (?, ?, ?, ?, 5000)")
      .run(shiftId, tenantId, branchId, cashierMembershipId);
    const paymentId = randomUUID();
    const insertPayment = db.query(
      `INSERT INTO payment_transactions (id, tenant_id, branch_id, order_id, shift_id, recorded_by_membership_id,
        transaction_type, payment_method, amount_paise, idempotency_key)
       SELECT ?, ?, ?, o.id, ?, ?, 'payment', 'cash', 7000, 'pos-idempotency-1'
       FROM orders o WHERE o.id = ? AND o.tenant_id = ? AND 7000 <= o.total_paise - o.discount_paise - COALESCE(
         (SELECT SUM(CASE WHEN p.transaction_type = 'payment' THEN p.amount_paise ELSE -p.amount_paise END) FROM payment_transactions p WHERE p.order_id = o.id AND p.tenant_id = o.tenant_id), 0)
       AND NOT EXISTS (SELECT 1 FROM payment_transactions p WHERE p.tenant_id = ? AND p.idempotency_key = 'pos-idempotency-1')`,
    );
    expect(insertPayment.run(paymentId, tenantId, branchId, shiftId, cashierMembershipId, orderId, tenantId, tenantId).changes).toBe(1);
    expect(insertPayment.run(randomUUID(), tenantId, branchId, shiftId, cashierMembershipId, orderId, tenantId, tenantId).changes).toBe(0);
    const replayedCash = db.query("SELECT id,order_id,amount_paise,payment_method,reference FROM payment_transactions WHERE tenant_id=? AND idempotency_key=?")
      .get(tenantId, "pos-idempotency-1") as { id: string; order_id: string; amount_paise: number; payment_method: string; reference: string };
    expect(replayedCash).toEqual({ id: paymentId, order_id: orderId, amount_paise: 7000, payment_method: "cash", reference: "" });
    const manualPaymentId = randomUUID();
    db.query("INSERT INTO manual_payment_transactions(id,tenant_id,branch_id,order_id,shift_id,recorded_by_membership_id,transaction_type,payment_method,amount_paise,idempotency_key,reference) VALUES(?,?,?,?,?,?,'payment','upi',1000,'pos-idempotency-manual','UPI-REF')")
      .run(manualPaymentId, tenantId, branchId, orderId, shiftId, cashierMembershipId);
    const replayedManual = db.query("SELECT id,order_id,amount_paise,payment_method,reference FROM manual_payment_transactions WHERE tenant_id=? AND idempotency_key=?")
      .get(tenantId, "pos-idempotency-manual") as { id: string; order_id: string; amount_paise: number; payment_method: string; reference: string };
    expect(replayedManual).toEqual({ id: manualPaymentId, order_id: orderId, amount_paise: 1000, payment_method: "upi", reference: "UPI-REF" });
    const crossLedgerReplay = db.query("SELECT id,order_id AS orderId,branch_id AS branchId,amount_paise AS amountPaise,payment_method AS paymentMethod,reference FROM payment_transactions WHERE tenant_id=?1 AND idempotency_key=?2 UNION ALL SELECT id,order_id AS orderId,branch_id AS branchId,amount_paise AS amountPaise,payment_method AS paymentMethod,reference FROM manual_payment_transactions WHERE tenant_id=?1 AND idempotency_key=?2 LIMIT 1")
      .get(tenantId, "pos-idempotency-manual") as { id: string; orderId: string; branchId: string; amountPaise: number; paymentMethod: string; reference: string };
    expect(crossLedgerReplay).toEqual({ id: manualPaymentId, orderId, branchId, amountPaise: 1000, paymentMethod: "upi", reference: "UPI-REF" });
    const overpayment = db.query(
      `INSERT INTO payment_transactions (id, tenant_id, branch_id, order_id, shift_id, recorded_by_membership_id, transaction_type, payment_method, amount_paise, idempotency_key)
       SELECT ?, ?, ?, o.id, ?, ?, 'payment', 'cash', 4000, 'pos-overpayment'
       FROM orders o WHERE o.id = ? AND o.tenant_id = ? AND 4000 <= o.total_paise - COALESCE((SELECT SUM(CASE WHEN p.transaction_type = 'payment' THEN p.amount_paise ELSE -p.amount_paise END) FROM payment_transactions p WHERE p.order_id = o.id AND p.tenant_id = o.tenant_id), 0)`,
    ).run(randomUUID(), tenantId, branchId, shiftId, cashierMembershipId, orderId, tenantId);
    expect(overpayment.changes).toBe(0);
    db.query("UPDATE orders SET payment_status = 'pending' WHERE id = ?").run(orderId);
    const paymentStatus = db.query("SELECT payment_status FROM orders WHERE id = ?").get(orderId) as { payment_status: string };
    expect(paymentStatus.payment_status).toBe("pending");
    const secondPayment = db.query(
      `INSERT INTO payment_transactions (id, tenant_id, branch_id, order_id, shift_id, recorded_by_membership_id, transaction_type, payment_method, amount_paise, idempotency_key)
       SELECT ?, ?, ?, o.id, ?, ?, 'payment', 'cash', 3000, 'pos-idempotency-2' FROM orders o
        WHERE o.id = ? AND o.tenant_id = ? AND 3000 <= o.total_paise - COALESCE((SELECT SUM(CASE WHEN p.transaction_type = 'payment' THEN p.amount_paise ELSE -p.amount_paise END) FROM payment_transactions p WHERE p.order_id = o.id AND p.tenant_id = o.tenant_id), 0)`,
    ).run(randomUUID(), tenantId, branchId, shiftId, cashierMembershipId, orderId, tenantId);
    expect(secondPayment.changes).toBe(1);
    db.query("UPDATE orders SET payment_status = CASE WHEN total_paise <= (SELECT SUM(CASE WHEN transaction_type = 'payment' THEN amount_paise ELSE -amount_paise END) FROM payment_transactions WHERE order_id = orders.id) THEN 'paid' ELSE 'pending' END WHERE id = ?").run(orderId);
    expect((db.query("SELECT payment_status FROM orders WHERE id = ?").get(orderId) as { payment_status: string }).payment_status).toBe("paid");
    const refundId = randomUUID();
    const insertRefund = db.query(
      `INSERT INTO payment_transactions (id, tenant_id, branch_id, order_id, shift_id, recorded_by_membership_id,
        transaction_type, payment_method, amount_paise, related_payment_id, idempotency_key, note)
       SELECT ?, ?, ?, p.order_id, ?, ?, 'refund', 'cash', 2000, p.id, 'pos-refund-1', 'Test refund'
       FROM payment_transactions p WHERE p.id = ? AND p.tenant_id = ? AND p.transaction_type = 'payment'
         AND 2000 <= p.amount_paise - COALESCE((SELECT SUM(r.amount_paise) FROM payment_transactions r WHERE r.related_payment_id = p.id AND r.transaction_type = 'refund'), 0)`,
    );
    expect(insertRefund.run(refundId, tenantId, branchId, shiftId, cashierMembershipId, paymentId, tenantId).changes).toBe(1);
    const replayedRefund = db.query("SELECT id,related_payment_id,amount_paise,note FROM payment_transactions WHERE tenant_id=? AND idempotency_key=?")
      .get(tenantId, "pos-refund-1") as { id: string; related_payment_id: string; amount_paise: number; note: string };
    expect(replayedRefund).toEqual({ id: refundId, related_payment_id: paymentId, amount_paise: 2000, note: "Test refund" });
    const crossLedgerRefundReplay = db.query("SELECT id,related_payment_id AS relatedPaymentId,branch_id AS branchId,amount_paise AS amountPaise,note FROM payment_transactions WHERE tenant_id=?1 AND idempotency_key=?2 AND transaction_type='refund' UNION ALL SELECT id,related_payment_id AS relatedPaymentId,branch_id AS branchId,amount_paise AS amountPaise,note FROM manual_payment_transactions WHERE tenant_id=?1 AND idempotency_key=?2 AND transaction_type='refund' LIMIT 1")
      .get(tenantId, "pos-refund-1") as { id: string; relatedPaymentId: string; branchId: string; amountPaise: number; note: string };
    expect(crossLedgerRefundReplay).toEqual({ id: refundId, relatedPaymentId: paymentId, branchId, amountPaise: 2000, note: "Test refund" });
    db.query("UPDATE orders SET payment_status = CASE WHEN total_paise <= (SELECT SUM(CASE WHEN transaction_type = 'payment' THEN amount_paise ELSE -amount_paise END) FROM payment_transactions WHERE order_id = orders.id) THEN 'paid' ELSE 'pending' END WHERE id = ?").run(orderId);
    expect((db.query("SELECT payment_status FROM orders WHERE id = ?").get(orderId) as { payment_status: string }).payment_status).toBe("pending");
    const excessRefund = db.query(
      `INSERT INTO payment_transactions (id, tenant_id, branch_id, order_id, shift_id, recorded_by_membership_id,
        transaction_type, payment_method, amount_paise, related_payment_id, idempotency_key, note)
       SELECT ?, ?, ?, p.order_id, ?, ?, 'refund', 'cash', 6000, p.id, 'pos-refund-2', 'Excess refund'
       FROM payment_transactions p WHERE p.id = ? AND p.tenant_id = ? AND p.transaction_type = 'payment'
         AND 6000 <= p.amount_paise - COALESCE((SELECT SUM(r.amount_paise) FROM payment_transactions r WHERE r.related_payment_id = p.id AND r.transaction_type = 'refund'), 0)`,
    ).run(randomUUID(), tenantId, branchId, shiftId, cashierMembershipId, paymentId, tenantId);
    expect(excessRefund.changes).toBe(0);
    const totals = db.query(
      "SELECT SUM(CASE WHEN transaction_type = 'payment' THEN amount_paise ELSE -amount_paise END) AS net FROM payment_transactions WHERE shift_id = ?",
    ).get(shiftId) as { net: number };
    expect(totals.net).toBe(8000);
    const shiftClose = db.query(
      "UPDATE cashier_shifts SET expected_cash_paise = opening_float_paise + ?, closing_cash_paise = 13000, variance_paise = 0, status = 'closed', closed_at = datetime('now') WHERE id = ? AND status = 'open'",
    ).run(totals.net, shiftId);
    expect(shiftClose.changes).toBe(1);
    expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
  } finally {
    db.close();
  }
});

import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import type { D1Database } from "@cloudflare/workers-types";
import { bindings } from "../bindings.server";
import {
  assertSameOriginHeaders, createStaffSession, expiredSessionCookie, getOwnerSession,
  getStaffSession, requireStaffPermission, requireTenantPermission, revokeStaffSession, writeAuditLog,
} from "../auth.server";
import { generateOtp, hashOtp, verifyOtpHash } from "../otp.server";
import { hashPassword, verifyPassword } from "../argon2.server";
import { sendStaffInviteEmail } from "../email.server";
import { requireSubscriptionQuota } from "../subscription.server";

const emailSchema = z.string().trim().email().max(254);
const roleSchema = z.enum([
  "branch_manager", "restaurant_manager", "hotel_manager", "kitchen", "waiter",
  "cashier", "reception", "housekeeping", "laundry", "maintenance",
]);
async function enforceStaffRateLimit(db: D1Database, identifier: string, action: string, maxAttempts: number, windowMinutes: number) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identifier));
  const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  await db.prepare(
    `INSERT INTO auth_rate_limits (identifier_hash, action, window_started_at, attempt_count)
     VALUES (?1, ?2, datetime('now'), 1)
     ON CONFLICT(identifier_hash, action) DO UPDATE SET
       attempt_count = CASE WHEN window_started_at <= datetime('now', ?3) THEN 1 ELSE attempt_count + 1 END,
       window_started_at = CASE WHEN window_started_at <= datetime('now', ?3) THEN datetime('now') ELSE window_started_at END,
       blocked_until = CASE WHEN window_started_at <= datetime('now', ?3) THEN NULL
         WHEN attempt_count + 1 > ?4 THEN datetime('now', ?5) ELSE blocked_until END,
       updated_at = datetime('now')`,
  ).bind(hash, action, `-${windowMinutes} minutes`, maxAttempts, `+${windowMinutes} minutes`).run();
  const row = await db.prepare("SELECT attempt_count, blocked_until FROM auth_rate_limits WHERE identifier_hash = ?1 AND action = ?2")
    .bind(hash, action).first<{ attempt_count: number; blocked_until: string | null }>();
  if (!row || row.attempt_count > maxAttempts || (row.blocked_until && Date.parse(`${row.blocked_until.replace(" ", "T")}Z`) > Date.now())) {
    throw new Error("Too many attempts. Please wait before trying again.");
  }
}

async function staffManagementContext() {
  const { DB } = bindings();
  if (!DB) throw new Error("Staff management is not configured.");
  const cookie = getRequestHeader("cookie");
  const request = new Request("https://staff-admin.invalid/", { headers: cookie ? { cookie } : {} });
  const owner = await getOwnerSession(request, DB);
  if (owner) {
    const tenant = await DB.prepare("SELECT id, name, status FROM tenants WHERE id = ?1 AND status = 'active' LIMIT 1")
      .bind(owner.tenantId).first<{ id: string; name: string; status: string }>();
    if (!tenant) throw new Error("Business account is unavailable.");
    return {
      DB, tenant, actor: { userId: owner.userId, fullName: owner.fullName }, isOwner: true,
      branchScope: null as string | null,
      requirePermission: (key: string, branchId?: string) => requireTenantPermission(DB, owner, tenant.id, key, branchId),
    };
  }
  const staff = await getStaffSession(request, DB);
  if (!staff || !staff.branchId) throw new Error("Please sign in with an authorized branch-management account.");
  const tenant = await DB.prepare("SELECT id, name, status FROM tenants WHERE id = ?1 AND status = 'active' LIMIT 1")
    .bind(staff.tenantId).first<{ id: string; name: string; status: string }>();
  if (!tenant) throw new Error("Business account is unavailable.");
  return {
    DB, tenant, actor: { userId: staff.userId, fullName: staff.fullName }, isOwner: false,
    branchScope: staff.branchId,
    requirePermission: async (key: string, branchId?: string) => {
      if (branchId && branchId !== staff.branchId) throw new Error("Forbidden");
      await requireStaffPermission(DB, staff, key);
    },
  };
}

function assertStaffEmailConfigured(): void {
  const env = bindings();
  if (!env.AUTH_SECRET || env.AUTH_SECRET.length < 32) throw new Error("Staff invitations are not configured. Ask the site administrator to configure AUTH_SECRET.");
  const provider = env.EMAIL_PROVIDER?.toLowerCase();
  if ((provider !== "resend" && provider !== "brevo") || !env.EMAIL_API_KEY || !env.EMAIL_FROM) {
    throw new Error("Staff invitation email is not configured. Ask the site administrator to configure the email provider.");
  }
}

async function sendInvitation(db: D1Database, input: {
  membershipId: string; tenantId: string; email: string; businessName: string; branchName: string;
  roleName: string; invitedBy: string; activationUrl: string;
}) {
  assertStaffEmailConfigured();
  const code = generateOtp();
  const codeHash = await hashOtp(input.email, "staff_invite", code);
  const challengeId = crypto.randomUUID();
  const context = JSON.stringify({ membershipId: input.membershipId });
  await db.prepare(
    `UPDATE otp_challenges SET consumed_at = datetime('now')
      WHERE email_normalized = ?1 AND purpose = 'staff_invite' AND tenant_id = ?2
        AND json_extract(context_json, '$.membershipId') = ?3 AND consumed_at IS NULL`,
  ).bind(input.email, input.tenantId, input.membershipId).run();
  await db.prepare(
    `INSERT INTO otp_challenges (id, email_normalized, purpose, code_hash, context_json, tenant_id, expires_at, resend_after)
     VALUES (?1, ?2, 'staff_invite', ?3, ?4, ?5, datetime('now', '+24 hours'), datetime('now', '+60 seconds'))`,
  ).bind(challengeId, input.email, codeHash, context, input.tenantId).run();
  try {
    await sendStaffInviteEmail({
      to: input.email, code, businessName: input.businessName, branchName: input.branchName,
      roleName: input.roleName, invitedBy: input.invitedBy, activationUrl: input.activationUrl,
    });
  } catch (error) {
    await db.prepare("UPDATE otp_challenges SET consumed_at = datetime('now') WHERE id = ?1").bind(challengeId).run();
    throw error;
  }
}

export const listTenantStaff = createServerFn({ method: "GET" })
  .handler(async () => {
    setResponseHeader("Cache-Control", "private, no-store, max-age=0");
    const { DB, tenant, branchScope, requirePermission } = await staffManagementContext();
    await requirePermission("staff.read");
    const result = await DB.prepare(
      `SELECT m.id AS membershipId, u.id AS userId, u.email, u.full_name AS fullName,
              m.status AS membershipStatus, m.branch_id AS branchId, b.name AS branchName,
              r.role_key AS roleKey, r.name AS roleName, sp.employee_code AS employeeCode,
              sp.phone, sp.department, sp.job_title AS jobTitle, sp.employment_status AS employmentStatus,
              m.created_at AS invitedAt, m.joined_at AS joinedAt
         FROM tenant_memberships m
         JOIN users u ON u.id = m.user_id
         JOIN roles r ON r.id = m.role_id
         LEFT JOIN branches b ON b.id = m.branch_id AND b.tenant_id = m.tenant_id
         LEFT JOIN staff_profiles sp ON sp.membership_id = m.id AND sp.tenant_id = m.tenant_id
        WHERE m.tenant_id = ?1 AND r.role_key NOT IN ('owner', 'super_admin')
          AND (?2 IS NULL OR m.branch_id = ?2)
        ORDER BY CASE m.status WHEN 'active' THEN 0 WHEN 'invited' THEN 1 WHEN 'suspended' THEN 2 ELSE 3 END,
                 u.full_name COLLATE NOCASE`,
    ).bind(tenant.id, branchScope).all<{
      membershipId: string; userId: string; email: string; fullName: string; membershipStatus: string;
      branchId: string | null; branchName: string | null; roleKey: string; roleName: string;
      employeeCode: string | null; phone: string | null; department: string; jobTitle: string;
      employmentStatus: string | null; invitedAt: string; joinedAt: string | null;
    }>();
    return { staff: result.results, canManage: true };
  });

export const inviteTenantStaff = createServerFn({ method: "POST" })
  .validator(z.object({
    fullName: z.string().trim().min(2).max(100), email: emailSchema,
    branchId: z.string().trim().min(1).max(100), roleKey: roleSchema,
    phone: z.string().trim().max(24).optional().default(""),
    employeeCode: z.string().trim().max(32).optional().default(""),
    department: z.string().trim().min(2).max(60).optional().default("general"),
    jobTitle: z.string().trim().max(80).optional().default(""),
  }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const email = data.email.toLowerCase();
    const { DB, actor, tenant, isOwner, branchScope, requirePermission } = await staffManagementContext();
    if (branchScope && data.branchId !== branchScope) throw new Error("You can invite staff only to your assigned branch.");
    if (!isOwner && ["branch_manager", "restaurant_manager", "hotel_manager"].includes(data.roleKey)) throw new Error("Only a business owner can assign manager roles.");
    await requirePermission("staff.manage", data.branchId);
    assertStaffEmailConfigured();
    await enforceStaffRateLimit(DB, `staff-invite:${tenant.id}:${actor.userId}`, "staff_invite_send", 20, 60);
    const branch = await DB.prepare("SELECT id, name FROM branches WHERE id = ?1 AND tenant_id = ?2 AND active = 1 LIMIT 1")
      .bind(data.branchId, tenant.id).first<{ id: string; name: string }>();
    if (!branch) throw new Error("Select an active branch for this staff member.");
    const role = await DB.prepare("SELECT id, name FROM roles WHERE id = ?1 AND tenant_id IS NULL LIMIT 1")
      .bind(`role.${data.roleKey}`).first<{ id: string; name: string }>();
    if (!role) throw new Error("The selected staff role is unavailable.");
    const user = await DB.prepare("SELECT id, status FROM users WHERE email_normalized = ?1 LIMIT 1")
      .bind(email).first<{ id: string; status: string }>();
    if (user && (user.status === "suspended" || user.status === "disabled")) {
      throw new Error("This email belongs to an account that cannot accept invitations.");
    }
    const userId = user?.id ?? crypto.randomUUID();
    const duplicate = await DB.prepare(
      `SELECT m.id, m.status, r.role_key AS roleKey FROM tenant_memberships m
         JOIN roles r ON r.id = m.role_id
        WHERE m.tenant_id = ?1 AND m.user_id = ?2 AND (m.branch_id = ?3 OR m.branch_id IS NULL) LIMIT 1`,
    ).bind(tenant.id, userId, branch.id).first<{ id: string; status: string; roleKey: string }>();
    if (duplicate && duplicate.status !== "revoked") {
      throw new Error(duplicate.status === "invited" ? "An invitation is already pending for this email and branch. Use Resend invitation." : "This person already has a membership at this branch.");
    }
    if (!isOwner && duplicate && ["branch_manager", "restaurant_manager", "hotel_manager"].includes(duplicate.roleKey)) {
      throw new Error("Only a business owner can re-invite a manager account.");
    }
    if (!duplicate) await requireSubscriptionQuota(DB, tenant.id, "employees_limit");
    const membershipId = duplicate?.id ?? crypto.randomUUID();
    const profileId = crypto.randomUUID();
    const origin = getRequestHeader("origin");
    if (!origin) throw new Error("Invalid request origin");
    const activation = new URL("/staff/activate", origin);
    activation.searchParams.set("membershipId", membershipId);
    const results = duplicate ? await DB.batch([
      DB.prepare(
        `UPDATE tenant_memberships SET role_id = ?1, branch_id = ?2, status = 'invited', invited_by_user_id = ?3,
             joined_at = NULL, updated_at = datetime('now') WHERE id = ?4 AND tenant_id = ?5 AND status = 'revoked'
             AND EXISTS (SELECT 1 FROM staff_profiles WHERE membership_id = ?4 AND tenant_id = ?5)`,
      ).bind(role.id, branch.id, actor.userId, membershipId, tenant.id),
      DB.prepare(
        `UPDATE staff_profiles SET employee_code = ?1, phone = ?2, department = ?3, job_title = ?4,
             employment_status = 'active', updated_at = datetime('now') WHERE membership_id = ?5 AND tenant_id = ?6
             AND EXISTS (SELECT 1 FROM tenant_memberships WHERE id = ?5 AND tenant_id = ?6 AND status = 'invited')`,
      ).bind(data.employeeCode || null, data.phone || null, data.department, data.jobTitle, membershipId, tenant.id),
    ]) : await DB.batch([
      DB.prepare(
        `INSERT INTO users (id, email, email_normalized, full_name, status)
         VALUES (?1, ?2, ?2, ?3, 'invited') ON CONFLICT(email_normalized) DO NOTHING`,
      ).bind(userId, email, data.fullName),
      DB.prepare(
        `INSERT INTO tenant_memberships (id, tenant_id, user_id, role_id, branch_id, status, invited_by_user_id)
         SELECT ?1, ?2, ?3, ?4, ?5, 'invited', ?6 FROM users WHERE id = ?3`,
      ).bind(membershipId, tenant.id, userId, role.id, branch.id, actor.userId),
      DB.prepare(
        `INSERT INTO staff_profiles (id, tenant_id, membership_id, employee_code, phone, department, job_title, employment_status)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, 'active' FROM tenant_memberships WHERE id = ?3 AND tenant_id = ?2`,
      ).bind(profileId, tenant.id, membershipId, data.employeeCode || null, data.phone || null, data.department, data.jobTitle),
    ]);
    const expectedChanges = duplicate ? [1, 1] : [1, 1, 1];
    if (expectedChanges.some((expected, index) => (results[index]?.meta?.changes ?? 0) !== expected)) {
      throw new Error("This invitation could not be created. Refresh the staff list and try again.");
    }
    try {
      await sendInvitation(DB, {
        membershipId, tenantId: tenant.id, email, businessName: tenant.name, branchName: branch.name,
        roleName: role.name, invitedBy: actor.fullName, activationUrl: activation.toString(),
      });
    } catch (error) {
      await writeAuditLog(DB, { tenantId: tenant.id, branchId: branch.id, actorUserId: actor.userId, action: "staff.invitation_delivery_failed", entityType: "staff_membership", entityId: membershipId });
      throw error;
    }
    await writeAuditLog(DB, {
      tenantId: tenant.id, branchId: branch.id, actorUserId: actor.userId,
      action: duplicate ? "staff.reinvited" : "staff.invited", entityType: "staff_membership", entityId: membershipId,
      metadata: { roleKey: data.roleKey },
    });
    return { invited: true, membershipId, email, branchName: branch.name, roleName: role.name };
  });

export const resendStaffInvitation = createServerFn({ method: "POST" })
  .validator(z.object({ membershipId: z.string().uuid() }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, actor, tenant, isOwner, branchScope, requirePermission } = await staffManagementContext();
    const invite = await DB.prepare(
      `SELECT m.id, m.branch_id AS branchId, u.email, b.name AS branchName, r.name AS roleName, r.role_key AS roleKey
         FROM tenant_memberships m JOIN users u ON u.id = m.user_id
         JOIN branches b ON b.id = m.branch_id AND b.tenant_id = m.tenant_id
         JOIN roles r ON r.id = m.role_id
        WHERE m.id = ?1 AND m.tenant_id = ?2 AND m.status = 'invited' AND b.active = 1 LIMIT 1`,
    ).bind(data.membershipId, tenant.id).first<{ id: string; branchId: string; email: string; branchName: string; roleName: string; roleKey: string }>();
    if (!invite) throw new Error("Pending invitation not found.");
    if (branchScope && invite.branchId !== branchScope) throw new Error("Forbidden");
    if (!isOwner && ["branch_manager", "restaurant_manager", "hotel_manager"].includes(invite.roleKey)) throw new Error("Only a business owner can manage manager invitations.");
    await requirePermission("staff.manage", invite.branchId);
    const cooldown = await DB.prepare(
      `SELECT id FROM otp_challenges WHERE email_normalized = ?1 AND tenant_id = ?2 AND purpose = 'staff_invite'
        AND json_extract(context_json, '$.membershipId') = ?3
        AND consumed_at IS NULL AND julianday(resend_after) > julianday('now') LIMIT 1`,
    ).bind(invite.email, tenant.id, invite.id).first<{ id: string }>();
    if (cooldown) throw new Error("Please wait 60 seconds before resending this invitation.");
    await enforceStaffRateLimit(DB, `staff-invite:${tenant.id}:${actor.userId}`, "staff_invite_send", 20, 60);
    assertStaffEmailConfigured();
    const origin = getRequestHeader("origin");
    if (!origin) throw new Error("Invalid request origin");
    const activation = new URL("/staff/activate", origin);
    activation.searchParams.set("membershipId", invite.id);
    await sendInvitation(DB, {
      membershipId: invite.id, tenantId: tenant.id, email: invite.email, businessName: tenant.name,
      branchName: invite.branchName, roleName: invite.roleName, invitedBy: actor.fullName,
      activationUrl: activation.toString(),
    });
    await writeAuditLog(DB, { tenantId: tenant.id, branchId: invite.branchId, actorUserId: actor.userId, action: "staff.invitation_resent", entityType: "staff_membership", entityId: invite.id });
    return { resent: true };
  });

export const updateTenantStaffStatus = createServerFn({ method: "POST" })
  .validator(z.object({ membershipId: z.string().uuid(), status: z.enum(["active", "suspended", "revoked"]) }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, actor, tenant, isOwner, branchScope, requirePermission } = await staffManagementContext();
    const membership = await DB.prepare(
      `SELECT m.id, m.user_id AS userId, m.branch_id AS branchId, m.status, r.role_key AS roleKey, u.status AS userStatus
         FROM tenant_memberships m JOIN roles r ON r.id = m.role_id JOIN users u ON u.id = m.user_id
        WHERE m.id = ?1 AND m.tenant_id = ?2 AND r.role_key NOT IN ('owner', 'super_admin') LIMIT 1`,
    ).bind(data.membershipId, tenant.id).first<{ id: string; userId: string; branchId: string | null; status: string; roleKey: string; userStatus: string }>();
    if (!membership) throw new Error("Staff membership not found.");
    if (membership.userId === actor.userId) throw new Error("You cannot suspend or revoke your own staff membership.");
    if (data.status !== "revoked" && membership.userStatus !== "active") throw new Error("This user account is not active. Resolve the account status before changing the membership.");
    if (branchScope && membership.branchId !== branchScope) throw new Error("Forbidden");
    if (!isOwner && ["branch_manager", "restaurant_manager", "hotel_manager"].includes(membership.roleKey)) throw new Error("Only a business owner can manage manager accounts.");
    await requirePermission("staff.manage", membership.branchId ?? undefined);
    if (membership.status === "revoked") throw new Error("This membership is already revoked. Send a new invitation to restore access.");
    if (membership.status === "invited" && data.status !== "revoked") throw new Error("A pending invitation must be accepted before the staff member can be activated or suspended.");
    if (data.status === "active" && membership.status !== "suspended") throw new Error("This staff membership is already active.");
    if (data.status === "suspended" && membership.status !== "active") throw new Error("Only active staff can be suspended.");
    if (data.status === "revoked" && membership.status !== "active" && membership.status !== "suspended" && membership.status !== "invited") throw new Error("This membership cannot be revoked.");
    const updates = await DB.batch([
      DB.prepare(`UPDATE tenant_memberships SET status = ?1, updated_at = datetime('now') WHERE id = ?2 AND tenant_id = ?3
          AND EXISTS (SELECT 1 FROM staff_profiles WHERE membership_id = ?2 AND tenant_id = ?3)`)
        .bind(data.status, membership.id, tenant.id),
      DB.prepare(`UPDATE staff_profiles SET employment_status = ?1, updated_at = datetime('now') WHERE membership_id = ?2 AND tenant_id = ?3
          AND EXISTS (SELECT 1 FROM tenant_memberships WHERE id = ?2 AND tenant_id = ?3 AND status = ?4)`)
        .bind(data.status === "revoked" ? "left" : data.status, membership.id, tenant.id, data.status),
      ...(data.status === "revoked" || data.status === "suspended" ? [DB.prepare(`UPDATE auth_sessions SET revoked_at = datetime('now') WHERE membership_id = ?1 AND subject_type = 'staff' AND revoked_at IS NULL
          AND EXISTS (SELECT 1 FROM tenant_memberships WHERE id = ?1 AND status = ?2)`).bind(membership.id, data.status)] : []),
      ...(data.status === "revoked" && membership.status === "invited" ? [DB.prepare(`UPDATE otp_challenges SET consumed_at = datetime('now')
          WHERE tenant_id = ?1 AND purpose = 'staff_invite' AND consumed_at IS NULL
            AND json_extract(context_json, '$.membershipId') = ?2`).bind(tenant.id, membership.id)] : []),
    ]);
    if ((updates[0]?.meta?.changes ?? 0) !== 1 || (updates[1]?.meta?.changes ?? 0) !== 1) {
      throw new Error("The staff membership could not be updated. Refresh the directory and try again.");
    }
    await writeAuditLog(DB, {
      tenantId: tenant.id, branchId: membership.branchId, actorUserId: actor.userId,
      action: data.status === "revoked" && membership.status === "invited" ? "staff.invitation_cancelled" : `staff.${data.status}`,
      entityType: "staff_membership", entityId: membership.id,
      metadata: { roleKey: membership.roleKey },
    });
    return { membershipId: membership.id, status: data.status };
  });

export const acceptStaffInvitation = createServerFn({ method: "POST" })
  .validator(z.object({
    membershipId: z.string().uuid(), email: emailSchema, code: z.string().regex(/^\d{6}$/),
    password: z.string().min(12).max(256).optional(),
  }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    setResponseHeader("Cache-Control", "private, no-store, max-age=0");
    const { DB } = bindings();
    if (!DB) throw new Error("Staff activation is not configured.");
    const email = data.email.toLowerCase();
    await enforceStaffRateLimit(DB, `staff-accept:${email}`, "staff_invite_accept", 10, 15);
    const ip = getRequestHeader("cf-connecting-ip");
    if (ip) await enforceStaffRateLimit(DB, `staff-accept-ip:${ip}`, "staff_invite_accept_ip", 30, 15);
    const challenge = await DB.prepare(
      `SELECT id, code_hash FROM otp_challenges
        WHERE email_normalized = ?1 AND purpose = 'staff_invite' AND consumed_at IS NULL
          AND json_extract(context_json, '$.membershipId') = ?2
          AND attempts < 5 AND julianday(expires_at) > julianday('now')
        ORDER BY created_at DESC LIMIT 1`,
    ).bind(email, data.membershipId).first<{ id: string; code_hash: string }>();
    if (!challenge) throw new Error("This invitation has expired or was already used. Ask the owner to resend it.");
    if (!(await verifyOtpHash(email, "staff_invite", data.code, challenge.code_hash))) {
      await DB.prepare("UPDATE otp_challenges SET attempts = MIN(attempts + 1, 5) WHERE id = ?1 AND consumed_at IS NULL")
        .bind(challenge.id).run();
      throw new Error("Incorrect invitation code.");
    }
    const account = await DB.prepare(
      `SELECT u.id AS userId, u.password_hash AS passwordHash, u.status AS userStatus,
              m.id AS membershipId, m.tenant_id AS tenantId, m.branch_id AS branchId,
              t.status AS tenantStatus, b.active AS branchActive, m.status AS membershipStatus
         FROM users u JOIN tenant_memberships m ON m.user_id = u.id
         JOIN tenants t ON t.id = m.tenant_id
         JOIN branches b ON b.id = m.branch_id AND b.tenant_id = m.tenant_id
         JOIN roles r ON r.id = m.role_id
        WHERE u.email_normalized = ?1 AND m.id = ?2 AND m.status = 'invited'
          AND r.role_key NOT IN ('owner', 'super_admin')
          AND t.status = 'active' AND b.active = 1 LIMIT 1`,
    ).bind(email, data.membershipId).first<{
      userId: string; passwordHash: string | null; userStatus: string; membershipId: string;
      tenantId: string; branchId: string; tenantStatus: string; branchActive: number; membershipStatus: string;
    }>();
    if (!account || (account.userStatus !== "invited" && account.userStatus !== "active")) throw new Error("This staff invitation is no longer available.");
    if (!account.passwordHash && !data.password) throw new Error("Create a password of at least 12 characters to activate your account.");
    const passwordHash = !account.passwordHash && data.password ? await hashPassword(data.password) : null;
    const claim = crypto.randomUUID();
    const results = await DB.batch([
      DB.prepare(
        `UPDATE otp_challenges SET consumed_at = datetime('now'), context_json = json_set(context_json, '$.claim', ?1)
          WHERE id = ?2 AND consumed_at IS NULL AND attempts < 5 AND julianday(expires_at) > julianday('now')`,
      ).bind(claim, challenge.id),
      DB.prepare(
        `UPDATE tenant_memberships SET status = 'active', joined_at = COALESCE(joined_at, datetime('now')), updated_at = datetime('now')
          WHERE id = ?1 AND user_id = ?2 AND tenant_id = ?3 AND status = 'invited'
            AND EXISTS (SELECT 1 FROM otp_challenges WHERE id = ?4 AND json_extract(context_json, '$.claim') = ?5)`,
      ).bind(account.membershipId, account.userId, account.tenantId, challenge.id, claim),
      DB.prepare(
        `UPDATE users SET password_hash = COALESCE(password_hash, ?1), status = 'active',
             email_verified_at = COALESCE(email_verified_at, datetime('now')), updated_at = datetime('now')
          WHERE id = ?2 AND status IN ('invited', 'active')
            AND EXISTS (SELECT 1 FROM tenant_memberships WHERE id = ?3 AND user_id = ?2 AND status = 'active')
            AND EXISTS (SELECT 1 FROM otp_challenges WHERE id = ?4 AND json_extract(context_json, '$.claim') = ?5)`,
      ).bind(passwordHash, account.userId, account.membershipId, challenge.id, claim),
      DB.prepare("UPDATE staff_profiles SET employment_status = 'active', updated_at = datetime('now') WHERE membership_id = ?1 AND tenant_id = ?2 AND EXISTS (SELECT 1 FROM tenant_memberships WHERE id = ?1 AND status = 'active')")
        .bind(account.membershipId, account.tenantId),
      DB.prepare(
        `INSERT INTO audit_logs (id, tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, metadata_json)
         SELECT ?1, ?2, ?3, ?4, 'staff.invitation_accepted', 'staff_membership', ?5, '{}'
          WHERE EXISTS (SELECT 1 FROM tenant_memberships WHERE id = ?5 AND status = 'active')`,
      ).bind(crypto.randomUUID(), account.tenantId, account.branchId, account.userId, account.membershipId),
    ]);
    if (results.some((result) => (result.meta?.changes ?? 0) !== 1)) throw new Error("This invitation could not be activated. Ask the owner to resend it.");
    const session = await createStaffSession(DB, { userId: account.userId, tenantId: account.tenantId, membershipId: account.membershipId, email });
    setResponseHeader("Set-Cookie", session.cookie);
    return { activated: true, expiresAt: session.expiresAt };
  });

export const loginStaff = createServerFn({ method: "POST" })
  .validator(z.object({ email: emailSchema, password: z.string().min(1).max(256), membershipId: z.string().uuid().optional() }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    setResponseHeader("Cache-Control", "private, no-store, max-age=0");
    const { DB } = bindings();
    if (!DB) throw new Error("Staff sign-in is not configured.");
    const email = data.email.toLowerCase();
    await enforceStaffRateLimit(DB, `staff-login:${email}`, "staff_login", 10, 15);
    const ip = getRequestHeader("cf-connecting-ip");
    if (ip) await enforceStaffRateLimit(DB, `staff-login-ip:${ip}`, "staff_login_ip", 30, 15);
    const user = await DB.prepare("SELECT id, email, password_hash, status FROM users WHERE email_normalized = ?1 LIMIT 1")
      .bind(email).first<{ id: string; email: string; password_hash: string | null; status: string }>();
    if (!user || user.status !== "active" || !user.password_hash || !(await verifyPassword(data.password, user.password_hash))) {
      throw new Error("Email or password is incorrect.");
    }
    const rows = await DB.prepare(
      `SELECT m.id AS membershipId, m.tenant_id AS tenantId, t.name AS businessName,
              m.branch_id AS branchId, b.name AS branchName, r.role_key AS roleKey, r.name AS roleName
         FROM tenant_memberships m JOIN tenants t ON t.id = m.tenant_id
         JOIN roles r ON r.id = m.role_id
         LEFT JOIN branches b ON b.id = m.branch_id AND b.tenant_id = m.tenant_id
        WHERE m.user_id = ?1 AND m.status = 'active' AND t.status = 'active'
          AND (m.branch_id IS NULL OR b.active = 1) AND r.role_key NOT IN ('owner', 'super_admin')
        ORDER BY t.name COLLATE NOCASE, b.name COLLATE NOCASE`,
    ).bind(user.id).all<{ membershipId: string; tenantId: string; businessName: string; branchId: string | null; branchName: string | null; roleKey: string; roleName: string }>();
    const memberships = rows.results;
    if (memberships.length === 0) throw new Error("No active staff membership is linked to this login.");
    if (!data.membershipId && memberships.length > 1) return { requiresMembershipSelection: true as const, memberships };
    const selected = data.membershipId ? memberships.find((item) => item.membershipId === data.membershipId) : memberships[0];
    if (!selected) throw new Error("You do not have staff access to this workspace.");
    await DB.prepare("UPDATE users SET last_login_at = datetime('now'), updated_at = datetime('now') WHERE id = ?1").bind(user.id).run();
    const session = await createStaffSession(DB, { userId: user.id, tenantId: selected.tenantId, membershipId: selected.membershipId, email: user.email });
    setResponseHeader("Set-Cookie", session.cookie);
    return { requiresMembershipSelection: false as const, membership: selected, expiresAt: session.expiresAt };
  });

export const getStaffProfile = createServerFn({ method: "GET" })
  .handler(async () => {
    setResponseHeader("Cache-Control", "private, no-store, max-age=0");
    const { DB } = bindings();
    if (!DB) throw new Error("Staff workspace is not configured.");
    const cookie = getRequestHeader("cookie");
    const session = await getStaffSession(new Request("https://staff-profile.invalid/", { headers: cookie ? { cookie } : {} }), DB);
    if (!session) return { authenticated: false as const };
    const tenant = await DB.prepare("SELECT name, business_type FROM tenants WHERE id = ?1 LIMIT 1")
      .bind(session.tenantId).first<{ name: string; business_type: string }>();
    if (!tenant) return { authenticated: false as const };
    const branch = session.branchId ? await DB.prepare("SELECT name FROM branches WHERE id = ?1 AND tenant_id = ?2 LIMIT 1")
      .bind(session.branchId, session.tenantId).first<{ name: string }>() : null;
    const permissions = await DB.prepare(
      `SELECT p.permission_key AS permissionKey FROM tenant_memberships m
         JOIN role_permissions rp ON rp.role_id = m.role_id JOIN permissions p ON p.id = rp.permission_id
        WHERE m.id = ?1 ORDER BY p.permission_key`,
    ).bind(session.membershipId).all<{ permissionKey: string }>();
    return {
      authenticated: true as const,
      user: { id: session.userId, email: session.email, fullName: session.fullName },
      business: tenant, branch: branch ? { id: session.branchId, name: branch.name } : null,
      role: { key: session.roleKey, name: session.roleName },
      permissions: permissions.results.map((item) => item.permissionKey), expiresAt: session.expiresAt,
    };
  });

export const logoutStaff = createServerFn({ method: "POST" })
  .handler(async () => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB } = bindings();
    if (DB) {
      const cookie = getRequestHeader("cookie");
      await revokeStaffSession(DB, new Request("https://staff-logout.invalid/", { headers: cookie ? { cookie } : {} }));
    }
    setResponseHeader("Set-Cookie", expiredSessionCookie());
    return { loggedOut: true };
  });

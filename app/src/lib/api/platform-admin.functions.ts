import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { bindings } from "../bindings.server";
import {
  assertSameOriginHeaders, createPlatformAdminSession, expiredPlatformAdminCookie,
  getPlatformAdminSession, revokePlatformAdminSession,
} from "../auth.server";
import { generateOtp, hashOtp, verifyOtpHash } from "../otp.server";
import { sendOtpEmail } from "../email.server";
import { verifyPassword } from "../argon2.server";

const emailSchema = z.string().trim().email().max(254);
const platformLoginContext = JSON.stringify({ purpose: "platform_admin_login" });

async function rateLimit(db: NonNullable<ReturnType<typeof bindings>["DB"]>, identifier: string, action: string, limit: number) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identifier));
  const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  await db.prepare(`INSERT INTO auth_rate_limits(identifier_hash,action,window_started_at,attempt_count)
    VALUES(?1,?2,datetime('now'),1) ON CONFLICT(identifier_hash,action) DO UPDATE SET
      attempt_count=CASE WHEN window_started_at<=datetime('now','-15 minutes') THEN 1 ELSE attempt_count+1 END,
      window_started_at=CASE WHEN window_started_at<=datetime('now','-15 minutes') THEN datetime('now') ELSE window_started_at END,
      blocked_until=CASE WHEN window_started_at<=datetime('now','-15 minutes') THEN NULL
        WHEN attempt_count+1>?3 THEN datetime('now','+15 minutes') ELSE blocked_until END,
      updated_at=datetime('now')`).bind(hash, action, limit).run();
  const state = await db.prepare("SELECT attempt_count,blocked_until FROM auth_rate_limits WHERE identifier_hash=?1 AND action=?2")
    .bind(hash, action).first<{ attempt_count: number; blocked_until: string | null }>();
  if (!state || state.attempt_count > limit || (state.blocked_until && Date.parse(`${state.blocked_until.replace(" ", "T")}Z`) > Date.now())) {
    throw new Error("Too many attempts. Wait 15 minutes before trying again.");
  }
}

async function platformContext() {
  const { DB } = bindings();
  if (!DB) throw new Error("Platform administration is not configured.");
  const cookie = getRequestHeader("cookie");
  const session = await getPlatformAdminSession(new Request("https://platform-admin.invalid/", { headers: cookie ? { cookie } : {} }), DB);
  if (!session) throw new Error("Your platform-admin session has expired. Sign in again.");
  return { DB, session };
}

async function writePlatformAudit(db: NonNullable<ReturnType<typeof bindings>["DB"]>, userId: string, action: string, entityType: string, entityId: string | null, metadata: Record<string, string | number | boolean | null> = {}) {
  await db.prepare(`INSERT INTO audit_logs(id,tenant_id,actor_user_id,action,entity_type,entity_id,metadata_json)
    VALUES(?1,NULL,?2,?3,?4,?5,?6)`).bind(crypto.randomUUID(), userId, action, entityType, entityId, JSON.stringify(metadata)).run();
}

export const requestPlatformAdminLoginOtp = createServerFn({ method: "POST" })
  .validator(z.object({ email: emailSchema, password: z.string().min(1).max(256) }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, AUTH_SECRET } = bindings();
    if (!DB || !AUTH_SECRET || AUTH_SECRET.length < 32) throw new Error("Platform-admin authentication is not configured.");
    const email = data.email.toLowerCase();
    await rateLimit(DB, `platform-admin:${email}`, "platform_admin_login", 5);
    const ip = getRequestHeader("cf-connecting-ip");
    if (ip) await rateLimit(DB, `platform-admin-ip:${ip}`, "platform_admin_login_ip", 10);
    const user = await DB.prepare(`SELECT u.id,u.email_normalized,u.password_hash,u.status,u.email_verified_at
      FROM users u JOIN platform_admins a ON a.user_id=u.id AND a.status='active'
      WHERE u.email_normalized=?1 LIMIT 1`).bind(email).first<{
        id: string; email_normalized: string; password_hash: string | null; status: string; email_verified_at: string | null;
      }>();
    if (!user || user.status !== "active" || !user.email_verified_at || !user.password_hash || !(await verifyPassword(data.password, user.password_hash))) {
      throw new Error("Email or password is incorrect, or platform access is not enabled.");
    }
    const cooldown = await DB.prepare(`SELECT id FROM otp_challenges WHERE email_normalized=?1 AND purpose='owner_login'
      AND tenant_id IS NULL AND service_point_id IS NULL AND context_json=?2 AND consumed_at IS NULL
      AND julianday(resend_after)>julianday('now') ORDER BY created_at DESC LIMIT 1`)
      .bind(email, platformLoginContext).first<{ id: string }>();
    if (cooldown) throw new Error("A verification code was sent recently. Please wait before requesting another.");
    const code = generateOtp();
    const codeHash = await hashOtp(email, "owner_login", code);
    await DB.prepare(`UPDATE otp_challenges SET consumed_at=datetime('now') WHERE email_normalized=?1
      AND purpose='owner_login' AND tenant_id IS NULL AND context_json=?2 AND consumed_at IS NULL`)
      .bind(email, platformLoginContext).run();
    const challengeId = crypto.randomUUID();
    await DB.prepare(`INSERT INTO otp_challenges(id,email_normalized,purpose,code_hash,context_json,expires_at,resend_after)
      VALUES(?1,?2,'owner_login',?3,?4,datetime('now','+5 minutes'),datetime('now','+60 seconds'))`)
      .bind(challengeId, email, codeHash, platformLoginContext).run();
    try {
      await sendOtpEmail(email, code, "owner_login");
    } catch (error) {
      await DB.prepare("UPDATE otp_challenges SET consumed_at=datetime('now') WHERE id=?1 AND consumed_at IS NULL").bind(challengeId).run();
      throw error;
    }
    return { sent: true as const, expiresInSeconds: 300, resendAfterSeconds: 60 };
  });

export const verifyPlatformAdminLoginOtp = createServerFn({ method: "POST" })
  .validator(z.object({ email: emailSchema, code: z.string().regex(/^\d{6}$/) }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB } = bindings();
    if (!DB) throw new Error("Platform-admin authentication is not configured.");
    const email = data.email.toLowerCase();
    await rateLimit(DB, `platform-admin-verify:${email}`, "platform_admin_verify", 8);
    const ip = getRequestHeader("cf-connecting-ip");
    if (ip) await rateLimit(DB, `platform-admin-verify-ip:${ip}`, "platform_admin_verify_ip", 15);
    const challenge = await DB.prepare(`SELECT id,code_hash,attempts FROM otp_challenges WHERE email_normalized=?1
      AND purpose='owner_login' AND tenant_id IS NULL AND service_point_id IS NULL AND context_json=?2
      AND consumed_at IS NULL AND attempts<5 AND julianday(expires_at)>julianday('now')
      ORDER BY created_at DESC LIMIT 1`).bind(email, platformLoginContext)
      .first<{ id: string; code_hash: string; attempts: number }>();
    if (!challenge) throw new Error("This verification code has expired. Sign in again.");
    if (!(await verifyOtpHash(email, "owner_login", data.code, challenge.code_hash))) {
      await DB.prepare("UPDATE otp_challenges SET attempts=MIN(attempts+1,5) WHERE id=?1 AND consumed_at IS NULL").bind(challenge.id).run();
      throw new Error("Incorrect verification code.");
    }
    const consumed = await DB.prepare(`UPDATE otp_challenges SET consumed_at=datetime('now')
      WHERE id=?1 AND consumed_at IS NULL AND attempts<5 AND julianday(expires_at)>julianday('now')`).bind(challenge.id).run();
    if ((consumed.meta?.changes ?? 0) !== 1) throw new Error("This verification code was already used. Sign in again.");
    const user = await DB.prepare(`SELECT u.id FROM users u JOIN platform_admins a ON a.user_id=u.id AND a.status='active'
      WHERE u.email_normalized=?1 AND u.status='active' AND u.email_verified_at IS NOT NULL LIMIT 1`)
      .bind(email).first<{ id: string }>();
    if (!user) throw new Error("Platform access is no longer enabled for this account.");
    const session = await createPlatformAdminSession(DB, { userId: user.id });
    setResponseHeader("Set-Cookie", session.cookie);
    await writePlatformAudit(DB, user.id, "platform_admin.login", "platform_admin_session", session.sessionId);
    return { authenticated: true as const, expiresAt: session.expiresAt };
  });

export const getPlatformAdminProfile = createServerFn({ method: "GET" }).handler(async () => {
  setResponseHeader("Cache-Control", "private, no-store, max-age=0");
  const { DB } = bindings();
  if (!DB) return { authenticated: false as const };
  const cookie = getRequestHeader("cookie");
  const session = await getPlatformAdminSession(new Request("https://platform-admin-profile.invalid/", { headers: cookie ? { cookie } : {} }), DB);
  if (!session) return { authenticated: false as const };
  return { authenticated: true as const, user: { id: session.userId, email: session.email, fullName: session.fullName }, expiresAt: session.expiresAt };
});

export const logoutPlatformAdmin = createServerFn({ method: "POST" }).handler(async () => {
  assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
  const { DB } = bindings();
  if (DB) {
    const cookie = getRequestHeader("cookie");
    const request = new Request("https://platform-admin-logout.invalid/", { headers: cookie ? { cookie } : {} });
    const session = await getPlatformAdminSession(request, DB);
    await revokePlatformAdminSession(DB, request);
    if (session) await writePlatformAudit(DB, session.userId, "platform_admin.logout", "platform_admin_session", session.sessionId);
  }
  setResponseHeader("Set-Cookie", expiredPlatformAdminCookie());
  return { loggedOut: true as const };
});

const overviewSchema = z.object({ query: z.string().trim().max(100).optional().default(""), status: z.enum(["all", "active", "suspended", "closed"]).optional().default("all") });
export const getPlatformAdminOverview = createServerFn({ method: "GET" })
  .validator(overviewSchema)
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store, max-age=0");
    const { DB } = await platformContext();
    const [totals, emailTotals, tenants, emailRecent, auditLogs] = await Promise.all([
      DB.prepare(`SELECT COUNT(*) tenantCount,
        COALESCE(SUM(CASE WHEN status='active' THEN 1 ELSE 0 END),0) activeBusinesses,
        COALESCE(SUM(CASE WHEN status='suspended' THEN 1 ELSE 0 END),0) suspendedBusinesses,
        (SELECT COUNT(*) FROM tenants WHERE is_demo=1) demoTenantCount,
        (SELECT COUNT(*) FROM branches b JOIN tenants t ON t.id=b.tenant_id WHERE t.is_demo=0) branchCount,
        (SELECT COUNT(DISTINCT m.user_id) FROM tenant_memberships m JOIN tenants t ON t.id=m.tenant_id
          JOIN users u ON u.id=m.user_id AND u.status='active' WHERE t.is_demo=0 AND m.status='active') activeUsers
        FROM tenants WHERE is_demo=0`).first<{ tenantCount: number; activeBusinesses: number; suspendedBusinesses: number; demoTenantCount: number; branchCount: number; activeUsers: number }>(),
      DB.prepare(`SELECT COUNT(*) deliveryCount,COALESCE(SUM(CASE WHEN status='sent' THEN 1 ELSE 0 END),0) sentCount,
        COALESCE(SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END),0) failedCount FROM email_delivery_logs
        WHERE created_at>=datetime('now','-7 days')`).first<{ deliveryCount: number; sentCount: number; failedCount: number }>(),
      DB.prepare(`SELECT t.id,t.name,t.slug,t.kind,t.status,t.is_demo isDemo,t.created_at createdAt,t.updated_at updatedAt,
        (SELECT COUNT(*) FROM branches b WHERE b.tenant_id=t.id) branchCount,
        (SELECT COUNT(*) FROM service_points sp WHERE sp.tenant_id=t.id) servicePointCount,
        (SELECT COUNT(*) FROM tenant_memberships m JOIN roles r ON r.id=m.role_id JOIN users u ON u.id=m.user_id AND u.status='active'
          WHERE m.tenant_id=t.id AND m.status='active' AND r.role_key NOT IN ('owner','super_admin')) activeStaff,
        (SELECT COUNT(*) FROM orders o WHERE o.tenant_id=t.id) orderCount
        FROM tenants t WHERE (?1='all' OR t.status=?1)
          AND (?2='' OR lower(t.name) LIKE '%'||lower(?2)||'%' OR lower(t.slug) LIKE '%'||lower(?2)||'%')
        ORDER BY CASE t.status WHEN 'active' THEN 0 WHEN 'suspended' THEN 1 ELSE 2 END,t.created_at DESC LIMIT 100`)
        .bind(data.status, data.query).all<{
          id: string; name: string; slug: string; kind: string; status: string; isDemo: number; createdAt: string; updatedAt: string;
          branchCount: number; servicePointCount: number; activeStaff: number; orderCount: number;
        }>(),
      DB.prepare(`SELECT id,purpose,provider,status,failure_code failureCode,created_at createdAt
        FROM email_delivery_logs WHERE created_at>=datetime('now','-7 days') ORDER BY created_at DESC LIMIT 25`).all<{
          id: string; purpose: string; provider: string; status: string; failureCode: string | null; createdAt: string;
        }>(),
      DB.prepare(`SELECT a.id,a.action,a.entity_type entityType,a.entity_id entityId,a.created_at createdAt,
          CASE WHEN a.action LIKE 'platform.tenant.%' THEN json_extract(a.metadata_json,'$.reason') ELSE NULL END reason,
          u.full_name actorName,t.name tenantName FROM audit_logs a
        LEFT JOIN users u ON u.id=a.actor_user_id LEFT JOIN tenants t ON t.id=a.tenant_id
        ORDER BY a.created_at DESC LIMIT 100`).all<{
          id: string; action: string; entityType: string; entityId: string | null; createdAt: string; reason: string | null; actorName: string | null; tenantName: string | null;
        }>(),
    ]);
    return {
      totals: totals ?? { tenantCount: 0, activeBusinesses: 0, suspendedBusinesses: 0, demoTenantCount: 0, branchCount: 0, activeUsers: 0 },
      emailTotals: emailTotals ?? { deliveryCount: 0, sentCount: 0, failedCount: 0 },
      tenants: tenants.results,
      emailRecent: emailRecent.results,
      auditLogs: auditLogs.results,
      coverage: { subscriptions: "Plan configuration and manual upgrade approvals are available in the subscription console; no recurring payment provider is connected", databaseUsage: "D1 storage usage is not exposed by the current application binding", storageUsage: "Object storage is not configured", systemErrors: "Central error telemetry is not configured", supportAccess: "Direct tenant-data support access is disabled" },
    };
  });

export const updatePlatformTenantStatus = createServerFn({ method: "POST" })
  .validator(z.object({ tenantId: z.string().uuid(), status: z.enum(["active", "suspended"]), confirmation: z.string().min(1).max(30), reason: z.string().trim().min(5).max(300) }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, session } = await platformContext();
    const expectedConfirmation = data.status === "suspended" ? "SUSPEND" : "REACTIVATE";
    if (data.confirmation !== expectedConfirmation) throw new Error(`Type ${expectedConfirmation} to confirm this action.`);
    const current = await DB.prepare("SELECT id,status,is_demo isDemo FROM tenants WHERE id=?1 LIMIT 1").bind(data.tenantId).first<{ id: string; status: string; isDemo: number }>();
    if (!current) throw new Error("Business not found.");
    if (current.isDemo) throw new Error("Seeded demo businesses cannot be suspended from the platform console.");
    if (current.status === data.status) throw new Error(`This business is already ${data.status}.`);
    if (current.status === "closed") throw new Error("Closed businesses cannot be reactivated from this console.");
    const result = await DB.batch([
      DB.prepare("UPDATE tenants SET status=?1,updated_at=datetime('now') WHERE id=?2 AND status=?3")
        .bind(data.status, data.tenantId, current.status),
      DB.prepare(`INSERT INTO audit_logs(id,tenant_id,actor_user_id,action,entity_type,entity_id,metadata_json)
        SELECT ?1,?2,?3,?4,'tenant',?2,?6 FROM tenants WHERE id=?2 AND status=?5`)
        .bind(crypto.randomUUID(), data.tenantId, session.userId, `platform.tenant.${data.status}`, data.status, JSON.stringify({ reason: data.reason, platformAction: true })),
    ]);
    if ((result[0]?.meta?.changes ?? 0) !== 1 || (result[1]?.meta?.changes ?? 0) !== 1) throw new Error("Business status changed concurrently. Refresh and try again.");
    return { updated: true as const, status: data.status };
  });

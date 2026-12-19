import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import type { D1Database } from "@cloudflare/workers-types";
import { bindings } from "../bindings.server";
import { assertSameOriginHeaders, createOwnerSession, expiredSessionCookie, getOwnerSession, revokeOwnerSession } from "../auth.server";
import { generateOtp, hashOtp, verifyOtpHash } from "../otp.server";
import { sendOtpEmail } from "../email.server";
import { hashPassword, verifyPassword } from "../argon2.server";

const emailSchema = z.string().trim().email().max(254);
const businessTypeSchema = z.enum(["restaurant", "cafe", "hotel", "resort", "both"]);

async function enforceRateLimit(db: D1Database, identifier: string, action: string, maxAttempts: number, windowMinutes: number): Promise<void> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identifier));
  const identifierHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  await db.prepare(
    `INSERT INTO auth_rate_limits (identifier_hash, action, window_started_at, attempt_count)
     VALUES (?1, ?2, datetime('now'), 1)
     ON CONFLICT(identifier_hash, action) DO UPDATE SET
       attempt_count = CASE WHEN window_started_at <= datetime('now', ?3) THEN 1 ELSE attempt_count + 1 END,
       window_started_at = CASE WHEN window_started_at <= datetime('now', ?3) THEN datetime('now') ELSE window_started_at END,
       blocked_until = CASE
         WHEN window_started_at <= datetime('now', ?3) THEN NULL
         WHEN attempt_count + 1 > ?4 THEN datetime('now', ?5)
         ELSE blocked_until END,
       updated_at = datetime('now')`,
  ).bind(identifierHash, action, `-${windowMinutes} minutes`, maxAttempts, `+${windowMinutes} minutes`).run();
  const row = await db.prepare(
    "SELECT attempt_count, blocked_until FROM auth_rate_limits WHERE identifier_hash = ?1 AND action = ?2",
  ).bind(identifierHash, action).first<{ attempt_count: number; blocked_until: string | null }>();
  if (!row || row.attempt_count > maxAttempts || (row.blocked_until && Date.parse(`${row.blocked_until.replace(" ", "T")}Z`) > Date.now())) {
    throw new Error("Too many attempts. Please wait before trying again.");
  }
}

function createBusinessSlug(name: string): string {
  const base = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 36) || "business";
  const suffix = Array.from(crypto.getRandomValues(new Uint8Array(4)), (byte) => (byte % 36).toString(36)).join("");
  return `${base}-${suffix}`;
}

export const requestOwnerRegistrationOtp = createServerFn({ method: "POST" })
  .validator(z.object({
    ownerName: z.string().trim().min(2).max(100),
    email: emailSchema,
    businessName: z.string().trim().min(2).max(120),
    businessType: businessTypeSchema,
  }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, AUTH_SECRET } = bindings();
    if (!DB) throw new Error("Business registration is not configured.");
    if (!AUTH_SECRET || AUTH_SECRET.length < 32) throw new Error("Email verification is not configured yet.");
    const email = data.email.toLowerCase();
    const existing = await DB.prepare("SELECT id FROM users WHERE email_normalized = ?1 LIMIT 1")
      .bind(email).first<{ id: string }>();
    if (existing) throw new Error("This email is already registered. Please sign in instead.");

    await enforceRateLimit(DB, `owner-register:${email}`, "owner_registration_otp", 5, 15);
    const ip = getRequestHeader("cf-connecting-ip");
    if (ip) await enforceRateLimit(DB, `owner-register-ip:${ip}`, "owner_registration_otp_ip", 15, 15);
    const cooldown = await DB.prepare(
      `SELECT id FROM otp_challenges WHERE email_normalized = ?1 AND purpose = 'owner_registration'
        AND consumed_at IS NULL AND julianday(resend_after) > julianday('now')
        ORDER BY created_at DESC LIMIT 1`,
    ).bind(email).first<{ id: string }>();
    if (cooldown) throw new Error("Please wait 60 seconds before requesting another code.");

    const code = generateOtp();
    const codeHash = await hashOtp(email, "owner_registration", code);
    await DB.prepare(
      `UPDATE otp_challenges SET consumed_at = datetime('now')
        WHERE email_normalized = ?1 AND purpose = 'owner_registration' AND consumed_at IS NULL`,
    ).bind(email).run();
    const challengeId = crypto.randomUUID();
    const context = JSON.stringify({
      ownerName: data.ownerName,
      businessName: data.businessName,
      businessType: data.businessType,
      businessSlug: createBusinessSlug(data.businessName),
    });
    await DB.prepare(
      `INSERT INTO otp_challenges (id, email_normalized, purpose, code_hash, context_json, expires_at, resend_after)
       VALUES (?1, ?2, 'owner_registration', ?3, ?4, datetime('now', '+5 minutes'), datetime('now', '+60 seconds'))`,
    ).bind(challengeId, email, codeHash, context).run();
    try {
      await sendOtpEmail(email, code, "owner_registration");
    } catch (error) {
      await DB.prepare("UPDATE otp_challenges SET consumed_at = datetime('now') WHERE id = ?1").bind(challengeId).run();
      throw error;
    }
    return { sent: true, expiresInSeconds: 300, resendAfterSeconds: 60 };
  });

export const verifyOwnerRegistrationOtp = createServerFn({ method: "POST" })
  .validator(z.object({ email: emailSchema, code: z.string().regex(/^\d{6}$/), password: z.string().min(12).max(256) }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB } = bindings();
    if (!DB) throw new Error("Business registration is not configured.");
    const email = data.email.toLowerCase();
    await enforceRateLimit(DB, `owner-register-verify:${email}`, "owner_registration_verify", 10, 15);
    const ip = getRequestHeader("cf-connecting-ip");
    if (ip) await enforceRateLimit(DB, `owner-register-verify-ip:${ip}`, "owner_registration_verify_ip", 30, 15);
    const challenge = await DB.prepare(
      `SELECT id, code_hash, context_json, attempts FROM otp_challenges
        WHERE email_normalized = ?1 AND purpose = 'owner_registration' AND tenant_id IS NULL
          AND consumed_at IS NULL AND attempts < 5 AND julianday(expires_at) > julianday('now')
        ORDER BY created_at DESC LIMIT 1`,
    ).bind(email).first<{ id: string; code_hash: string; context_json: string; attempts: number }>();
    if (!challenge) throw new Error("This code has expired. Request a new code.");
    if (!(await verifyOtpHash(email, "owner_registration", data.code, challenge.code_hash))) {
      await DB.prepare("UPDATE otp_challenges SET attempts = MIN(attempts + 1, 5) WHERE id = ?1 AND consumed_at IS NULL")
        .bind(challenge.id).run();
      throw new Error("Incorrect verification code.");
    }

    let context: { ownerName: string; businessName: string; businessType: z.infer<typeof businessTypeSchema>; businessSlug: string };
    try { context = JSON.parse(challenge.context_json) as typeof context; }
    catch { throw new Error("Registration details are invalid. Please start again."); }
    const businessKind = context.businessType === "hotel" || context.businessType === "resort"
      ? "hotel" : context.businessType === "both" ? "both" : "restaurant";
    const userId = crypto.randomUUID();
    const tenantId = crypto.randomUUID();
    const branchId = crypto.randomUUID();
    const membershipId = crypto.randomUUID();
    const settingsId = crypto.randomUUID();
    const claim = crypto.randomUUID();
    const passwordHash = await hashPassword(data.password);

    const results = await DB.batch([
      DB.prepare(
        `UPDATE otp_challenges SET consumed_at = datetime('now'), context_json = json_set(context_json, '$.claim', ?1)
          WHERE id = ?2 AND consumed_at IS NULL AND attempts < 5 AND julianday(expires_at) > julianday('now')`,
      ).bind(claim, challenge.id),
      DB.prepare(
        `INSERT INTO users (id, email, email_normalized, full_name, password_hash, email_verified_at, status)
         SELECT ?1, ?2, ?3, ?4, ?5, datetime('now'), 'active' FROM otp_challenges
          WHERE id = ?6 AND json_extract(context_json, '$.claim') = ?7
            AND NOT EXISTS (SELECT 1 FROM tenants WHERE slug = ?8)
         ON CONFLICT(email_normalized) DO NOTHING`,
      ).bind(userId, email, email, context.ownerName, passwordHash, challenge.id, claim, context.businessSlug),
      DB.prepare(
        `INSERT INTO tenants (id, slug, name, kind, email, business_type, updated_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, datetime('now') FROM users WHERE id = ?7`,
      ).bind(tenantId, context.businessSlug, context.businessName, businessKind, email, context.businessType, userId),
      DB.prepare(
        `INSERT INTO branches (id, tenant_id, slug, name, email, currency)
         SELECT ?1, ?2, 'main', ?3, ?4, 'INR' FROM tenants WHERE id = ?2`,
      ).bind(branchId, tenantId, context.businessName, email),
      DB.prepare(
        `INSERT INTO tenant_memberships (id, tenant_id, user_id, role_id, branch_id, status, joined_at)
         SELECT ?1, ?2, ?3, 'role.owner', NULL, 'active', datetime('now')
          WHERE EXISTS (SELECT 1 FROM tenants WHERE id = ?2)
            AND EXISTS (SELECT 1 FROM branches WHERE id = ?4 AND tenant_id = ?2)`,
      ).bind(membershipId, tenantId, userId, branchId),
      DB.prepare(
        `INSERT INTO business_settings (id, tenant_id, display_timezone, currency)
         SELECT ?1, ?2, 'Asia/Kolkata', 'INR' FROM tenants WHERE id = ?2`,
      ).bind(settingsId, tenantId),
      DB.prepare(
        `INSERT INTO tenant_subscriptions (id,tenant_id,plan_id,status,started_at,trial_ends_at,current_period_start,notes)
         SELECT ?1,?2,'plan-starter','trial',datetime('now'),datetime('now','+14 days'),datetime('now'),
           'Starter trial assigned automatically at business registration.' FROM tenants WHERE id=?2`,
      ).bind(`sub-${tenantId}`, tenantId),
      DB.prepare(
        `INSERT INTO audit_logs (id, tenant_id, actor_user_id, action, entity_type, entity_id, metadata_json)
         SELECT ?1, ?2, ?3, 'tenant.registered', 'tenant', ?2, ?4 FROM tenants WHERE id = ?2`,
      ).bind(crypto.randomUUID(), tenantId, userId, JSON.stringify({ businessType: context.businessType })),
    ]);
    if ((results[0]?.meta?.changes ?? 0) !== 1 || (results[1]?.meta?.changes ?? 0) !== 1 || (results[2]?.meta?.changes ?? 0) !== 1 || (results[3]?.meta?.changes ?? 0) !== 1 || (results[4]?.meta?.changes ?? 0) !== 1 || (results[5]?.meta?.changes ?? 0) !== 1 || (results[6]?.meta?.changes ?? 0) !== 1 || (results[7]?.meta?.changes ?? 0) !== 1) {
      throw new Error("This registration could not be completed. Check the email and try again.");
    }
    const session = await createOwnerSession(DB, { userId, tenantId, email });
    setResponseHeader("Set-Cookie", session.cookie);
    return { registered: true, tenantId, businessSlug: context.businessSlug, expiresAt: session.expiresAt };
  });

export const loginOwner = createServerFn({ method: "POST" })
  .validator(z.object({ email: emailSchema, password: z.string().min(1).max(256), tenantId: z.string().uuid().optional() }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB } = bindings();
    if (!DB) throw new Error("Owner sign-in is not configured.");
    const email = data.email.toLowerCase();
    await enforceRateLimit(DB, `owner-login:${email}`, "owner_login", 10, 15);
    const ip = getRequestHeader("cf-connecting-ip");
    if (ip) await enforceRateLimit(DB, `owner-login-ip:${ip}`, "owner_login_ip", 30, 15);
    const user = await DB.prepare(
      `SELECT id, email, email_normalized, full_name, password_hash, status, email_verified_at
         FROM users WHERE email_normalized = ?1 LIMIT 1`,
    ).bind(email).first<{ id: string; email: string; email_normalized: string; full_name: string; password_hash: string | null; status: string; email_verified_at: string | null }>();
    if (!user || user.status !== "active" || !user.email_verified_at || !user.password_hash || !(await verifyPassword(data.password, user.password_hash))) {
      throw new Error("Email or password is incorrect.");
    }
    const memberships = await DB.prepare(
      `SELECT t.id AS tenantId, t.name AS businessName, t.slug AS businessSlug, t.business_type AS businessType
         FROM tenant_memberships m JOIN roles r ON r.id = m.role_id JOIN tenants t ON t.id = m.tenant_id
        WHERE m.user_id = ?1 AND m.status = 'active' AND r.role_key = 'owner' AND t.status = 'active'
        ORDER BY t.name COLLATE NOCASE`,
    ).bind(user.id).all<{ tenantId: string; businessName: string; businessSlug: string; businessType: string }>();
    const businesses = memberships.results;
    if (businesses.length === 0) throw new Error("No active business account is linked to this login.");
    if (!data.tenantId && businesses.length > 1) return { requiresBusinessSelection: true as const, businesses };
    const selected = data.tenantId ? businesses.find((business) => business.tenantId === data.tenantId) : businesses[0];
    if (!selected) throw new Error("You do not have owner access to this business.");
    await DB.prepare("UPDATE users SET last_login_at = datetime('now'), updated_at = datetime('now') WHERE id = ?1").bind(user.id).run();
    const session = await createOwnerSession(DB, { userId: user.id, tenantId: selected.tenantId, email: user.email });
    setResponseHeader("Set-Cookie", session.cookie);
    return { requiresBusinessSelection: false as const, business: selected, expiresAt: session.expiresAt };
  });

export const logoutOwner = createServerFn({ method: "POST" })
  .handler(async () => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB } = bindings();
    if (DB) {
      const cookie = getRequestHeader("cookie");
      await revokeOwnerSession(DB, new Request("https://owner-logout.invalid/", { headers: cookie ? { cookie } : {} }));
    }
    setResponseHeader("Set-Cookie", expiredSessionCookie());
    return { loggedOut: true };
  });

export const getOwnerProfile = createServerFn({ method: "GET" })
  .handler(async () => {
    setResponseHeader("Cache-Control", "private, no-store, max-age=0");
    const { DB } = bindings();
    if (!DB) throw new Error("Owner profile is not configured.");
    const cookie = getRequestHeader("cookie");
    const session = await getOwnerSession(new Request("https://owner-profile.invalid/", { headers: cookie ? { cookie } : {} }), DB);
    if (!session) return { authenticated: false as const };
    const membership = await DB.prepare(
      `SELECT m.id FROM tenant_memberships m JOIN roles r ON r.id = m.role_id
        WHERE m.user_id = ?1 AND m.tenant_id = ?2 AND m.status = 'active' AND r.role_key = 'owner' LIMIT 1`,
    ).bind(session.userId, session.tenantId).first<{ id: string }>();
    if (!membership) return { authenticated: false as const };
    const business = await DB.prepare(
      "SELECT id, slug, name, kind, business_type, currency FROM tenants WHERE id = ?1 AND status = 'active' LIMIT 1",
    ).bind(session.tenantId).first<{ id: string; slug: string; name: string; kind: string; business_type: string; currency: string }>();
    if (!business) return { authenticated: false as const };
    return { authenticated: true as const, user: { id: session.userId, email: session.email, fullName: session.fullName }, business, expiresAt: session.expiresAt };
  });

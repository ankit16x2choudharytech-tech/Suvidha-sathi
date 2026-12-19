import type { D1Database } from "@cloudflare/workers-types";

export type OwnerSession = {
  sessionId: string;
  userId: string;
  tenantId: string;
  email: string;
  fullName: string;
  expiresAt: string;
};

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function readCookie(request: Request, name: string): string | null {
  const cookie = request.headers.get("cookie");
  if (!cookie) return null;
  for (const part of cookie.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === name) {
      const value = part.slice(separator + 1).trim();
      try { return decodeURIComponent(value); } catch { return null; }
    }
  }
  return null;
}

export async function createOwnerSession(
  db: D1Database,
  input: { userId: string; tenantId: string; email: string; lifetimeSeconds?: number },
): Promise<{ sessionId: string; cookie: string; expiresAt: string }> {
  const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
  const token = bytesToBase64Url(tokenBytes);
  const tokenHash = await hashToken(token);
  const sessionId = crypto.randomUUID();
  const lifetimeSeconds = Math.min(Math.max(input.lifetimeSeconds ?? 60 * 60 * 24 * 7, 60 * 15), 60 * 60 * 24 * 30);
  const expiresAt = new Date(Date.now() + lifetimeSeconds * 1000).toISOString();

  await db.prepare(
    `INSERT INTO auth_sessions
      (id, token_hash, subject_type, user_id, tenant_id, email_normalized, expires_at)
     VALUES (?1, ?2, 'owner', ?3, ?4, ?5, ?6)`,
  ).bind(sessionId, tokenHash, input.userId, input.tenantId, input.email.trim().toLowerCase(), expiresAt).run();

  const cookie = `ss_session=${encodeURIComponent(token)}; Path=/; Max-Age=${lifetimeSeconds}; HttpOnly; Secure; SameSite=Strict`;
  return { sessionId, cookie, expiresAt };
}

export async function getOwnerSession(request: Request, db: D1Database): Promise<OwnerSession | null> {
  const token = readCookie(request, "ss_session");
  if (!token || token.length < 40 || token.length > 100) return null;
  const tokenHash = await hashToken(token);
  return db.prepare(
    `SELECT s.id AS sessionId, s.user_id AS userId, s.tenant_id AS tenantId,
            s.email_normalized AS email, u.full_name AS fullName, s.expires_at AS expiresAt
       FROM auth_sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?1 AND s.subject_type = 'owner'
        AND s.revoked_at IS NULL AND julianday(s.expires_at) > julianday('now')
        AND u.status = 'active'
      LIMIT 1`,
  ).bind(tokenHash).first<OwnerSession>();
}

export type StaffSession = {
  sessionId: string;
  userId: string;
  tenantId: string;
  membershipId: string;
  branchId: string | null;
  email: string;
  fullName: string;
  roleKey: string;
  roleName: string;
  expiresAt: string;
};

export async function createStaffSession(
  db: D1Database,
  input: { userId: string; tenantId: string; membershipId: string; email: string; lifetimeSeconds?: number },
): Promise<{ sessionId: string; cookie: string; expiresAt: string }> {
  const token = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await hashToken(token);
  const sessionId = crypto.randomUUID();
  const lifetimeSeconds = Math.min(Math.max(input.lifetimeSeconds ?? 60 * 60 * 12, 60 * 15), 60 * 60 * 24 * 7);
  const expiresAt = new Date(Date.now() + lifetimeSeconds * 1000).toISOString();
  await db.prepare(
    `INSERT INTO auth_sessions
      (id, token_hash, subject_type, user_id, tenant_id, membership_id, email_normalized, expires_at)
     VALUES (?1, ?2, 'staff', ?3, ?4, ?5, ?6, ?7)`,
  ).bind(sessionId, tokenHash, input.userId, input.tenantId, input.membershipId, input.email.trim().toLowerCase(), expiresAt).run();
  const cookie = `ss_session=${encodeURIComponent(token)}; Path=/; Max-Age=${lifetimeSeconds}; HttpOnly; Secure; SameSite=Strict`;
  return { sessionId, cookie, expiresAt };
}

export async function getStaffSession(request: Request, db: D1Database): Promise<StaffSession | null> {
  const token = readCookie(request, "ss_session");
  if (!token || token.length < 40 || token.length > 100) return null;
  const tokenHash = await hashToken(token);
  return db.prepare(
    `SELECT s.id AS sessionId, s.user_id AS userId, s.tenant_id AS tenantId,
            s.membership_id AS membershipId, m.branch_id AS branchId,
            s.email_normalized AS email, u.full_name AS fullName,
            r.role_key AS roleKey, r.name AS roleName, s.expires_at AS expiresAt
       FROM auth_sessions s
       JOIN users u ON u.id = s.user_id
       JOIN tenant_memberships m ON m.id = s.membership_id AND m.user_id = s.user_id AND m.tenant_id = s.tenant_id
       JOIN roles r ON r.id = m.role_id
       JOIN tenants t ON t.id = m.tenant_id
       LEFT JOIN branches b ON b.id = m.branch_id AND b.tenant_id = m.tenant_id
      WHERE s.token_hash = ?1 AND s.subject_type = 'staff'
        AND s.revoked_at IS NULL AND julianday(s.expires_at) > julianday('now')
        AND u.status = 'active' AND m.status = 'active' AND t.status = 'active'
        AND (m.branch_id IS NULL OR b.active = 1)
        AND r.role_key NOT IN ('owner', 'super_admin')
      LIMIT 1`,
  ).bind(tokenHash).first<StaffSession>();
}

export type PlatformAdminSession = {
  sessionId: string;
  userId: string;
  email: string;
  fullName: string;
  expiresAt: string;
};

export async function createPlatformAdminSession(
  db: D1Database,
  input: { userId: string; lifetimeSeconds?: number },
): Promise<{ sessionId: string; cookie: string; expiresAt: string }> {
  const token = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await hashToken(token);
  const sessionId = crypto.randomUUID();
  const lifetimeSeconds = Math.min(Math.max(input.lifetimeSeconds ?? 60 * 60 * 4, 60 * 15), 60 * 60 * 12);
  const expiresAt = new Date(Date.now() + lifetimeSeconds * 1000).toISOString();
  const inserted = await db.prepare(`INSERT INTO platform_admin_sessions(id,token_hash,user_id,expires_at)
    SELECT ?1,?2,?3,?4 WHERE EXISTS(SELECT 1 FROM platform_admins WHERE user_id=?3 AND status='active')`)
    .bind(sessionId, tokenHash, input.userId, expiresAt).run();
  if ((inserted.meta?.changes ?? 0) !== 1) throw new Error("Platform-admin access is no longer active.");
  const cookie = `ss_admin_session=${encodeURIComponent(token)}; Path=/; Max-Age=${lifetimeSeconds}; HttpOnly; Secure; SameSite=Strict`;
  return { sessionId, cookie, expiresAt };
}

export async function getPlatformAdminSession(request: Request, db: D1Database): Promise<PlatformAdminSession | null> {
  const token = readCookie(request, "ss_admin_session");
  if (!token || token.length < 40 || token.length > 100) return null;
  const tokenHash = await hashToken(token);
  return db.prepare(`SELECT s.id AS sessionId,s.user_id AS userId,u.email_normalized AS email,
      u.full_name AS fullName,s.expires_at AS expiresAt
    FROM platform_admin_sessions s JOIN users u ON u.id=s.user_id
    JOIN platform_admins a ON a.user_id=s.user_id AND a.status='active'
    WHERE s.token_hash=?1 AND s.revoked_at IS NULL AND julianday(s.expires_at)>julianday('now')
      AND u.status='active' AND u.email_verified_at IS NOT NULL LIMIT 1`)
    .bind(tokenHash).first<PlatformAdminSession>();
}

export async function revokePlatformAdminSession(db: D1Database, request: Request): Promise<void> {
  const token = readCookie(request, "ss_admin_session");
  if (!token) return;
  const tokenHash = await hashToken(token);
  await db.prepare("UPDATE platform_admin_sessions SET revoked_at=datetime('now') WHERE token_hash=?1 AND revoked_at IS NULL")
    .bind(tokenHash).run();
}

export function expiredPlatformAdminCookie(): string {
  return "ss_admin_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict";
}

export async function revokeStaffSession(db: D1Database, request: Request): Promise<void> {
  const token = readCookie(request, "ss_session");
  if (!token) return;
  const tokenHash = await hashToken(token);
  await db.prepare(
    "UPDATE auth_sessions SET revoked_at = datetime('now') WHERE token_hash = ?1 AND subject_type = 'staff' AND revoked_at IS NULL",
  ).bind(tokenHash).run();
}

export async function requireStaffPermission(
  db: D1Database,
  session: StaffSession,
  permissionKey: string,
): Promise<void> {
  const permission = await db.prepare(
    `SELECT p.id FROM tenant_memberships m
       JOIN roles r ON r.id = m.role_id
       JOIN role_permissions rp ON rp.role_id = r.id
       JOIN permissions p ON p.id = rp.permission_id
      WHERE m.id = ?1 AND m.user_id = ?2 AND m.tenant_id = ?3 AND m.status = 'active'
        AND p.permission_key = ?4 AND (r.tenant_id IS NULL OR r.tenant_id = m.tenant_id)
      LIMIT 1`,
  ).bind(session.membershipId, session.userId, session.tenantId, permissionKey).first<{ id: string }>();
  if (!permission) throw new Error("Forbidden");
}

export function expiredSessionCookie(): string {
  return "ss_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict";
}

export async function revokeOwnerSession(db: D1Database, request: Request): Promise<void> {
  const token = readCookie(request, "ss_session");
  if (!token) return;
  const tokenHash = await hashToken(token);
  await db.prepare(
    "UPDATE auth_sessions SET revoked_at = datetime('now') WHERE token_hash = ?1 AND subject_type = 'owner' AND revoked_at IS NULL",
  ).bind(tokenHash).run();
}


export type CustomerSession = {
  sessionId: string;
  tenantId: string;
  servicePointId: string;
  email: string;
  expiresAt: string;
};

export async function createCustomerSession(
  db: D1Database,
  input: { tenantId: string; servicePointId: string; email: string; lifetimeSeconds?: number },
): Promise<{ sessionId: string; cookie: string; expiresAt: string }> {
  const token = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await hashToken(token);
  const sessionId = crypto.randomUUID();
  const lifetimeSeconds = Math.min(Math.max(input.lifetimeSeconds ?? 60 * 60 * 12, 60 * 15), 60 * 60 * 24);
  const expiresAt = new Date(Date.now() + lifetimeSeconds * 1000).toISOString();
  await db.prepare(
    `INSERT INTO auth_sessions
      (id, token_hash, subject_type, tenant_id, email_normalized, service_point_id, expires_at)
     VALUES (?1, ?2, 'customer', ?3, ?4, ?5, ?6)`,
  ).bind(sessionId, tokenHash, input.tenantId, input.email.trim().toLowerCase(), input.servicePointId, expiresAt).run();
  const cookie = `ss_guest_session=${encodeURIComponent(token)}; Path=/; Max-Age=${lifetimeSeconds}; HttpOnly; Secure; SameSite=Strict`;
  return { sessionId, cookie, expiresAt };
}

export async function getCustomerSession(
  db: D1Database,
  cookieHeader: string | undefined,
  tenantId: string,
  _servicePointId: string,
): Promise<CustomerSession | null> {
  if (!cookieHeader) return null;
  const token = readCookie(new Request("https://session.invalid/", { headers: { cookie: cookieHeader } }), "ss_guest_session");
  if (!token || token.length < 40 || token.length > 100) return null;
  const tokenHash = await hashToken(token);
  return db.prepare(
    `SELECT id AS sessionId, tenant_id AS tenantId, service_point_id AS servicePointId,
            email_normalized AS email, expires_at AS expiresAt
       FROM auth_sessions
      WHERE token_hash = ?1 AND subject_type = 'customer'
        AND tenant_id = ?2
        AND revoked_at IS NULL AND julianday(expires_at) > julianday('now')
      LIMIT 1`,
  ).bind(tokenHash, tenantId).first<CustomerSession>();
}

export function expiredCustomerSessionCookie(): string {
  return "ss_guest_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict";
}

export async function requireTenantPermission(
  db: D1Database,
  session: OwnerSession,
  tenantId: string,
  permissionKey: string,
  branchId?: string,
): Promise<void> {
  if (session.tenantId !== tenantId) throw new Error("Forbidden");
  const membership = await db.prepare(
    `SELECT m.id
       FROM tenant_memberships m
       JOIN roles r ON r.id = m.role_id
       JOIN role_permissions rp ON rp.role_id = r.id
       JOIN permissions p ON p.id = rp.permission_id
      WHERE m.tenant_id = ?1 AND m.user_id = ?2 AND m.status = 'active'
        AND p.permission_key = ?3
        AND (r.tenant_id IS NULL OR r.tenant_id = m.tenant_id)
        AND (m.branch_id IS NULL OR m.branch_id = ?4)
      LIMIT 1`,
  ).bind(tenantId, session.userId, permissionKey, branchId ?? null).first<{ id: string }>();
  if (!membership) throw new Error("Forbidden");
}

export function assertSameOriginHeaders(origin: string | undefined, host: string | undefined): void {
  if (!origin || !host) throw new Error("Invalid request origin");
  let parsed: URL;
  try { parsed = new URL(origin); } catch { throw new Error("Invalid request origin"); }
  if (parsed.host.toLowerCase() !== host.toLowerCase()) throw new Error("Invalid request origin");
  const isLoopback = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]" || parsed.hostname === "::1";
  if (parsed.protocol !== "https:" && !isLoopback) throw new Error("Invalid request origin");
}

export function assertSameOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  if (!origin) throw new Error("Invalid request origin");
  const requestOrigin = new URL(request.url).origin;
  if (origin !== requestOrigin) throw new Error("Invalid request origin");
}

export async function writeAuditLog(
  db: D1Database,
  input: { tenantId: string; branchId?: string | null; actorUserId?: string | null; action: string; entityType: string; entityId?: string | null; metadata?: Record<string, string | number | boolean | null> },
): Promise<void> {
  await db.prepare(
    `INSERT INTO audit_logs
      (id, tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, metadata_json)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
  ).bind(
    crypto.randomUUID(), input.tenantId, input.branchId ?? null, input.actorUserId ?? null,
    input.action.slice(0, 100), input.entityType.slice(0, 80), input.entityId ?? null,
    JSON.stringify(input.metadata ?? {}),
  ).run();
}

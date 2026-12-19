import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import type { D1Database } from "@cloudflare/workers-types";
import { bindings } from "../bindings.server";
import { assertSameOriginHeaders, createCustomerSession } from "../auth.server";
import { generateOtp, hashOtp, verifyOtpHash } from "../otp.server";
import { sendOtpEmail } from "../email.server";
import { resolveActiveQrPoint } from "../qr.server";

const slugSchema = z.string().min(2).max(80).regex(/^[a-z0-9-]+$/);
const emailSchema = z.string().trim().email().max(254);

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function enforceRateLimit(db: D1Database, identifier: string, action: string, maxAttempts: number, windowMinutes: number): Promise<void> {
  const identifierHash = await sha256(identifier);
  await db.prepare(
    `INSERT INTO auth_rate_limits (identifier_hash, action, window_started_at, attempt_count)
     VALUES (?1, ?2, datetime('now'), 1)
     ON CONFLICT(identifier_hash, action) DO UPDATE SET
       attempt_count = CASE WHEN window_started_at <= datetime('now', ?3) THEN 1 ELSE attempt_count + 1 END,
       window_started_at = CASE WHEN window_started_at <= datetime('now', ?3) THEN datetime('now') ELSE window_started_at END,
       blocked_until = CASE
         WHEN window_started_at <= datetime('now', ?3) THEN NULL
         WHEN attempt_count + 1 >= ?4 THEN datetime('now', ?5)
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

export const requestCustomerOtp = createServerFn({ method: "POST" })
  .validator(z.object({ slug: slugSchema, qrToken: z.string().trim().regex(/^[a-f0-9]{64}$/), email: emailSchema }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, AUTH_SECRET } = bindings();
    if (!DB) throw new Error("Customer verification is not configured.");
    if (!AUTH_SECRET || AUTH_SECRET.length < 32) throw new Error("Email verification is not configured yet.");
    const email = data.email.toLowerCase();
    const resolved = await resolveActiveQrPoint(DB,data.slug,data.qrToken);
    const point = resolved ? {service_point_id:resolved.point_id,tenant_id:resolved.tenant_id} : null;
    if (!point) throw new Error("This table or room QR is not active.");

    await enforceRateLimit(DB, `email:${point.tenant_id}:${email}`, "customer_otp_request", 5, 15);
    const ip = getRequestHeader("cf-connecting-ip");
    if (ip) await enforceRateLimit(DB, `ip:${ip}`, "customer_otp_request_ip", 15, 15);

    const cooldown = await DB.prepare(
      `SELECT id FROM otp_challenges
        WHERE email_normalized = ?1 AND purpose = 'customer_action'
          AND tenant_id = ?2 AND service_point_id = ?3
          AND consumed_at IS NULL AND julianday(resend_after) > julianday('now')
        ORDER BY created_at DESC LIMIT 1`,
    ).bind(email, point.tenant_id, point.service_point_id).first<{ id: string }>();
    if (cooldown) throw new Error("Please wait 60 seconds before requesting another code.");

    const code = generateOtp();
    const codeHash = await hashOtp(email, "customer_action", code);
    await DB.prepare(
      `UPDATE otp_challenges SET consumed_at = datetime('now')
        WHERE email_normalized = ?1 AND purpose = 'customer_action'
          AND tenant_id = ?2 AND service_point_id = ?3 AND consumed_at IS NULL`,
    ).bind(email, point.tenant_id, point.service_point_id).run();
    const challengeId = crypto.randomUUID();
    await DB.prepare(
      `INSERT INTO otp_challenges
        (id, email_normalized, purpose, code_hash, tenant_id, service_point_id, expires_at, resend_after)
       VALUES (?1, ?2, 'customer_action', ?3, ?4, ?5, datetime('now', '+5 minutes'), datetime('now', '+60 seconds'))`,
    ).bind(challengeId, email, codeHash, point.tenant_id, point.service_point_id).run();

    try {
      await sendOtpEmail(email, code, "customer_action");
    } catch (error) {
      await DB.prepare("UPDATE otp_challenges SET consumed_at = datetime('now') WHERE id = ?1").bind(challengeId).run();
      throw error;
    }
    return { sent: true, expiresInSeconds: 300, resendAfterSeconds: 60 };
  });

export const verifyCustomerOtp = createServerFn({ method: "POST" })
  .validator(z.object({ slug: slugSchema, qrToken: z.string().trim().regex(/^[a-f0-9]{64}$/), email: emailSchema, code: z.string().regex(/^\d{6}$/) }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB } = bindings();
    if (!DB) throw new Error("Customer verification is not configured.");
    const email = data.email.toLowerCase();
    const resolved = await resolveActiveQrPoint(DB,data.slug,data.qrToken);
    const point = resolved ? {service_point_id:resolved.point_id,tenant_id:resolved.tenant_id} : null;
    if (!point) throw new Error("This table or room QR is not active.");
    await enforceRateLimit(DB, `verify:${point.tenant_id}:${email}`, "customer_otp_verify", 10, 15);

    const challenge = await DB.prepare(
      `SELECT id, code_hash, attempts
         FROM otp_challenges
        WHERE email_normalized = ?1 AND purpose = 'customer_action'
          AND tenant_id = ?2 AND service_point_id = ?3
          AND consumed_at IS NULL AND attempts < 5 AND julianday(expires_at) > julianday('now')
        ORDER BY created_at DESC LIMIT 1`,
    ).bind(email, point.tenant_id, point.service_point_id).first<{ id: string; code_hash: string; attempts: number }>();
    if (!challenge) throw new Error("This code has expired. Request a new code.");

    const valid = await verifyOtpHash(email, "customer_action", data.code, challenge.code_hash);
    if (!valid) {
      await DB.prepare("UPDATE otp_challenges SET attempts = MIN(attempts + 1, 5) WHERE id = ?1 AND consumed_at IS NULL")
        .bind(challenge.id).run();
      throw new Error("Incorrect verification code.");
    }

    const consumed = await DB.prepare(
      "UPDATE otp_challenges SET consumed_at = datetime('now') WHERE id = ?1 AND consumed_at IS NULL AND attempts < 5",
    ).bind(challenge.id).run();
    if ((consumed.meta?.changes ?? 0) !== 1) throw new Error("This code has already been used. Request a new code.");

    const session = await createCustomerSession(DB, {
      tenantId: point.tenant_id,
      servicePointId: point.service_point_id,
      email,
    });
    setResponseHeader("Set-Cookie", session.cookie);
    return { verified: true, expiresAt: session.expiresAt };
  });

import type { D1Database } from "@cloudflare/workers-types";

export type ActiveQrPoint = {
  point_id: string;
  tenant_id: string;
  branch_id: string;
  point_type: "table" | "room";
  label: string;
  code: string;
  timezone: string;
  currency: string;
};

export async function hashQrToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function generateQrToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function resolveActiveQrPoint(
  DB: D1Database,
  slug: string,
  token: string,
  expectedType?: "table" | "room",
): Promise<ActiveQrPoint | null> {
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const tokenHash = await hashQrToken(token);
  return DB.prepare(`
    SELECT p.id AS point_id,p.tenant_id AS tenant_id,p.branch_id AS branch_id,
      p.point_type AS point_type,p.label AS label,p.code AS code,b.timezone AS timezone,t.currency AS currency
    FROM service_points p
    JOIN tenants t ON t.id=p.tenant_id AND t.slug=?1 AND t.status='active'
    JOIN branches b ON b.id=p.branch_id AND b.tenant_id=p.tenant_id AND b.active=1
    LEFT JOIN hotel_rooms r ON r.service_point_id=p.id AND r.tenant_id=p.tenant_id
      AND r.branch_id=p.branch_id AND r.active=1
    WHERE p.qr_token_hash=?2 AND p.active=1 AND p.qr_activated_at IS NOT NULL AND p.qr_revoked_at IS NULL
      AND (p.qr_expires_at IS NULL OR julianday(p.qr_expires_at)>julianday('now'))
      AND (?3 IS NULL OR p.point_type=?3)
      AND ((p.point_type='table' AND t.kind IN ('restaurant','both'))
        OR (p.point_type='room' AND t.kind IN ('hotel','both') AND r.id IS NOT NULL))
    LIMIT 1
  `).bind(slug, tokenHash, expectedType ?? null).first<ActiveQrPoint>();
}

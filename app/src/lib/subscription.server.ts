import type { D1Database } from "@cloudflare/workers-types";

export type SubscriptionFeature = "analytics_enabled" | "loyalty_enabled" | "inventory_enabled" | "advanced_reports_enabled";
export type SubscriptionQuota = "branches_limit" | "tables_limit" | "rooms_limit" | "employees_limit";

export async function requireSubscriptionFeature(DB: D1Database, tenantId: string, feature: SubscriptionFeature): Promise<void> {
  const row = await DB.prepare(`SELECT p.${feature} enabled,p.name planName,CASE WHEN s.status='trial' AND s.trial_ends_at IS NOT NULL AND julianday(s.trial_ends_at)<=julianday('now') THEN 'expired' ELSE s.status END status,s.trial_ends_at trialEndsAt FROM tenant_subscriptions s
    JOIN subscription_plans p ON p.id=s.plan_id WHERE s.tenant_id=?1 LIMIT 1`).bind(tenantId)
    .first<{ enabled: number; planName: string; status: string; trialEndsAt: string | null }>();
  if (!row) throw new Error("No subscription is assigned to this business. Contact the platform administrator.");
  if (["past_due","cancelled","expired"].includes(row.status) || (row.status === "trial" && row.trialEndsAt && Date.parse(`${row.trialEndsAt.replace(" ","T")}Z`) <= Date.now())) throw new Error(`Your subscription is ${row.status.replaceAll("_"," ")}. Contact the platform team to restore premium feature access.`);
  if (!row.enabled) throw new Error(`${feature.replace("_enabled", "").replaceAll("_", " ")} is not included in the ${row.planName} plan. Upgrade your plan to unlock it.`);
}

export async function requireSubscriptionQuota(DB: D1Database, tenantId: string, quota: SubscriptionQuota): Promise<void> {
  const row = await DB.prepare(`SELECT p.${quota} quota,p.name planName,CASE WHEN s.status='trial' AND s.trial_ends_at IS NOT NULL AND julianday(s.trial_ends_at)<=julianday('now') THEN 'expired' ELSE s.status END status,s.trial_ends_at trialEndsAt FROM tenant_subscriptions s
    JOIN subscription_plans p ON p.id=s.plan_id WHERE s.tenant_id=?1 LIMIT 1`).bind(tenantId)
    .first<{ quota: number; planName: string; status: string; trialEndsAt: string | null }>();
  if (!row) throw new Error("No subscription is assigned to this business. Contact the platform administrator.");
  if (["past_due","cancelled","expired"].includes(row.status) || (row.status === "trial" && row.trialEndsAt && Date.parse(`${row.trialEndsAt.replace(" ","T")}Z`) <= Date.now())) throw new Error("Your subscription period has ended. Contact the platform team to continue adding resources.");
  if (row.quota < 0) return;
  const usageQueries: Record<SubscriptionQuota, string> = {
    branches_limit: "SELECT COUNT(*) count FROM branches WHERE tenant_id=?1 AND active=1",
    tables_limit: "SELECT COUNT(*) count FROM service_points WHERE tenant_id=?1 AND point_type='table' AND active=1",
    rooms_limit: "SELECT COUNT(*) count FROM service_points WHERE tenant_id=?1 AND point_type='room' AND active=1",
    employees_limit: `SELECT COUNT(*) count FROM tenant_memberships m JOIN roles r ON r.id=m.role_id
      LEFT JOIN staff_profiles sf ON sf.membership_id=m.id AND sf.tenant_id=m.tenant_id
      WHERE m.tenant_id=?1 AND m.status IN ('active','invited') AND r.role_key NOT IN ('owner','super_admin')
      AND COALESCE(sf.employment_status,'active') IN ('active','on_leave')`,
  };
  const usage = await DB.prepare(usageQueries[quota]).bind(tenantId).first<{ count: number }>();
  const used = usage?.count ?? 0;
  if (used >= row.quota) {
    const resource = quota.replace("_limit", "").replaceAll("_", " ");
    throw new Error(`Your ${row.planName} plan allows ${row.quota} ${resource}. You are already using ${used}. Upgrade your plan to add more.`);
  }
}

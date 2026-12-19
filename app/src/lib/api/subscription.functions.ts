import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { bindings } from "../bindings.server";
import { assertSameOriginHeaders, getOwnerSession, writeAuditLog } from "../auth.server";

type OwnerPlanRow = { id:string;planKey:string;name:string;description:string;pricePaise:number|null;currency:string;billingInterval:string;branchesLimit:number;tablesLimit:number;roomsLimit:number;employeesLimit:number;analyticsEnabled:number;loyaltyEnabled:number;inventoryEnabled:number;advancedReportsEnabled:number;isPublic:number;isActive:number;sortOrder:number };
type OwnerSubscriptionRow = { id:string;status:string;startedAt:string;trialEndsAt:string|null;periodStart:string|null;periodEnd:string|null;renewalAt:string|null;cancelAtPeriodEnd:number;notes:string;planId:string;planKey:string;planName:string;description:string;pricePaise:number|null;currency:string;billingInterval:string;branchesLimit:number;tablesLimit:number;roomsLimit:number;employeesLimit:number;analyticsEnabled:number;loyaltyEnabled:number;inventoryEnabled:number;advancedReportsEnabled:number;sortOrder:number };

async function ownerContext() {
  const { DB } = bindings();
  if (!DB) throw new Error("Subscription information is not configured.");
  const cookie = getRequestHeader("cookie");
  const session = await getOwnerSession(new Request("https://subscription-owner.invalid/", { headers: cookie ? { cookie } : {} }), DB);
  if (!session) throw new Error("Please sign in to continue.");
  const owner = await DB.prepare(`SELECT m.id FROM tenant_memberships m JOIN roles r ON r.id=m.role_id
    WHERE m.user_id=?1 AND m.tenant_id=?2 AND m.status='active' AND r.role_key='owner' LIMIT 1`)
    .bind(session.userId, session.tenantId).first<{ id: string }>();
  if (!owner) throw new Error("Owner access is no longer active.");
  const tenant = await DB.prepare("SELECT id,currency FROM tenants WHERE id=?1 AND status='active' LIMIT 1")
    .bind(session.tenantId).first<{ id: string; currency: string }>();
  if (!tenant) throw new Error("Business account is unavailable.");
  return { DB, session, tenant };
}

export const getOwnerSubscription = createServerFn({ method: "GET" }).handler(async () => {
  setResponseHeader("Cache-Control", "private, no-store, max-age=0");
  const { DB, tenant } = await ownerContext();
  const [subscription, plans, usage, request] = await Promise.all([
    DB.prepare(`SELECT s.id,CASE WHEN s.status='trial' AND s.trial_ends_at IS NOT NULL AND julianday(s.trial_ends_at)<=julianday('now') THEN 'expired' ELSE s.status END status,s.started_at startedAt,s.trial_ends_at trialEndsAt,s.current_period_start periodStart,
      s.current_period_end periodEnd,s.renewal_at renewalAt,s.cancel_at_period_end cancelAtPeriodEnd,s.notes,
      p.id planId,p.plan_key planKey,p.name planName,p.description,p.price_paise pricePaise,p.currency,p.billing_interval billingInterval,
      p.branches_limit branchesLimit,p.tables_limit tablesLimit,p.rooms_limit roomsLimit,p.employees_limit employeesLimit,
      p.analytics_enabled analyticsEnabled,p.loyalty_enabled loyaltyEnabled,p.inventory_enabled inventoryEnabled,
      p.advanced_reports_enabled advancedReportsEnabled,p.sort_order sortOrder
      FROM tenant_subscriptions s JOIN subscription_plans p ON p.id=s.plan_id WHERE s.tenant_id=?1 LIMIT 1`).bind(tenant.id)
      .first<OwnerSubscriptionRow>(),
    DB.prepare(`SELECT id,plan_key planKey,name,description,price_paise pricePaise,currency,billing_interval billingInterval,
      branches_limit branchesLimit,tables_limit tablesLimit,rooms_limit roomsLimit,employees_limit employeesLimit,
      analytics_enabled analyticsEnabled,loyalty_enabled loyaltyEnabled,inventory_enabled inventoryEnabled,
      advanced_reports_enabled advancedReportsEnabled,is_public isPublic,is_active isActive,sort_order sortOrder FROM subscription_plans
      WHERE is_active=1 AND is_public=1 ORDER BY sort_order,name`).all<OwnerPlanRow>(),
    DB.prepare(`SELECT
      (SELECT COUNT(*) FROM branches WHERE tenant_id=?1 AND active=1) branches,
      (SELECT COUNT(*) FROM service_points WHERE tenant_id=?1 AND point_type='table' AND active=1) tables,
      (SELECT COUNT(*) FROM service_points WHERE tenant_id=?1 AND point_type='room' AND active=1) rooms,
      (SELECT COUNT(*) FROM tenant_memberships m JOIN roles r ON r.id=m.role_id LEFT JOIN staff_profiles sf ON sf.membership_id=m.id AND sf.tenant_id=m.tenant_id
        WHERE m.tenant_id=?1 AND m.status IN ('active','invited') AND r.role_key NOT IN ('owner','super_admin') AND COALESCE(sf.employment_status,'active') IN ('active','on_leave')) employees`).bind(tenant.id)
      .first<{ branches: number; tables: number; rooms: number; employees: number }>(),
    DB.prepare(`SELECT id,status,requested_plan_id requestedPlanId,created_at createdAt,message FROM subscription_upgrade_requests
      WHERE tenant_id=?1 AND status='pending' LIMIT 1`).bind(tenant.id).first<{ id: string; status: string; requestedPlanId: string; createdAt: string; message: string }>(),
  ]);
  return { subscription, plans: plans.results, usage: usage ?? { branches: 0, tables: 0, rooms: 0, employees: 0 }, pendingRequest: request };
});

export const requestSubscriptionUpgrade = createServerFn({ method: "POST" })
  .validator(z.object({ planId: z.string().min(1).max(100), message: z.string().trim().max(500).default("") }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, session, tenant } = await ownerContext();
    const [plan, current, pending] = await Promise.all([
      DB.prepare("SELECT id,name FROM subscription_plans WHERE id=?1 AND is_public=1 AND is_active=1 LIMIT 1").bind(data.planId).first<{ id: string; name: string }>(),
      DB.prepare("SELECT plan_id planId FROM tenant_subscriptions WHERE tenant_id=?1 LIMIT 1").bind(tenant.id).first<{ planId: string }>(),
      DB.prepare("SELECT id FROM subscription_upgrade_requests WHERE tenant_id=?1 AND status='pending' LIMIT 1").bind(tenant.id).first<{ id: string }>(),
    ]);
    if (!plan) throw new Error("This plan is not currently available.");
    if (current?.planId === plan.id) throw new Error("This is already your current plan.");
    if (pending) throw new Error("You already have a pending plan request. The platform team will review it shortly.");
    const id = crypto.randomUUID();
    await DB.prepare(`INSERT INTO subscription_upgrade_requests(id,tenant_id,current_plan_id,requested_plan_id,message)
      VALUES(?1,?2,?3,?4,?5)`).bind(id, tenant.id, current?.planId ?? null, plan.id, data.message).run();
    await writeAuditLog(DB, { tenantId: tenant.id, actorUserId: session.userId, action: "subscription.upgrade_requested", entityType: "subscription_upgrade_request", entityId: id, metadata: { requestedPlan: plan.name } });
    return { requested: true as const, requestId: id };
  });

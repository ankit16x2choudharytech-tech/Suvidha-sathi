import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { bindings } from "../bindings.server";
import { assertSameOriginHeaders, getPlatformAdminSession } from "../auth.server";

type PlatformPlanRow = {id:string;planKey:string;name:string;description:string;pricePaise:number|null;currency:string;billingInterval:"monthly"|"yearly"|"custom";branchesLimit:number;tablesLimit:number;roomsLimit:number;employeesLimit:number;analyticsEnabled:number;loyaltyEnabled:number;inventoryEnabled:number;advancedReportsEnabled:number;isPublic:number;isActive:number;sortOrder:number;tenantCount:number};
type SubscriptionTotals = {total:number;trials:number;active:number;pastDue:number;cancelled:number;expired:number;grandfathered:number};
type PlatformSubscriptionRow = {id:string;tenantId:string;tenantName:string;slug:string;isDemo:number;planName:string;planKey:string;status:string;startedAt:string;trialEndsAt:string|null;renewalAt:string|null;periodEnd:string|null};
type UpgradeRequestRow = {id:string;tenantId:string;tenantName:string;slug:string;status:string;message:string;createdAt:string;currentPlanName:string|null;requestedPlanName:string;requestedPricePaise:number|null;currency:string};

async function platformContext() {
  const { DB } = bindings();
  if (!DB) throw new Error("Platform subscriptions are not configured.");
  const cookie = getRequestHeader("cookie");
  const session = await getPlatformAdminSession(new Request("https://platform-subscriptions.invalid/", { headers: cookie ? { cookie } : {} }), DB);
  if (!session) throw new Error("Your platform-admin session has expired. Sign in again.");
  return { DB, session };
}

const planSchema = z.object({
  id: z.string().min(1).max(100), name: z.string().trim().min(2).max(60), description: z.string().trim().max(300),
  pricePaise: z.number().int().min(0).max(100_000_000).nullable(), currency: z.string().regex(/^[A-Z]{3}$/),
  billingInterval: z.enum(["monthly", "yearly", "custom"]),
  branchesLimit: z.number().int().min(-1).max(100_000), tablesLimit: z.number().int().min(-1).max(100_000),
  roomsLimit: z.number().int().min(-1).max(100_000), employeesLimit: z.number().int().min(-1).max(100_000),
  analyticsEnabled: z.boolean(), loyaltyEnabled: z.boolean(), inventoryEnabled: z.boolean(), advancedReportsEnabled: z.boolean(),
  isPublic: z.boolean(), isActive: z.boolean(), sortOrder: z.number().int().min(0).max(1000),
  confirmation: z.string().min(1).max(30), reason: z.string().trim().min(5).max(300),
});

export const getPlatformSubscriptionOverview = createServerFn({ method: "GET" }).handler(async () => {
  setResponseHeader("Cache-Control", "private, no-store, max-age=0");
  const { DB } = await platformContext();
  const [plans, totals, subscriptions, requests] = await Promise.all([
    DB.prepare(`SELECT p.id,p.plan_key planKey,p.name,p.description,p.price_paise pricePaise,p.currency,p.billing_interval billingInterval,
      p.branches_limit branchesLimit,p.tables_limit tablesLimit,p.rooms_limit roomsLimit,p.employees_limit employeesLimit,
      p.analytics_enabled analyticsEnabled,p.loyalty_enabled loyaltyEnabled,p.inventory_enabled inventoryEnabled,
      p.advanced_reports_enabled advancedReportsEnabled,p.is_public isPublic,p.is_active isActive,p.sort_order sortOrder,
      (SELECT COUNT(*) FROM tenant_subscriptions s JOIN tenants t ON t.id=s.tenant_id WHERE s.plan_id=p.id AND t.is_demo=0) tenantCount
      FROM subscription_plans p ORDER BY p.sort_order,p.name`).all<PlatformPlanRow>(),
    DB.prepare(`SELECT COUNT(*) total,COALESCE(SUM(s.status='trial' AND (trial_ends_at IS NULL OR julianday(trial_ends_at)>julianday('now'))),0) trials,COALESCE(SUM(s.status='active'),0) active,
      COALESCE(SUM(s.status='past_due'),0) pastDue,COALESCE(SUM(s.status='cancelled'),0) cancelled,
      COALESCE(SUM(s.status='expired' OR (s.status='trial' AND trial_ends_at IS NOT NULL AND julianday(trial_ends_at)<=julianday('now'))),0) expired,COALESCE(SUM(s.status='grandfathered'),0) grandfathered
      FROM tenant_subscriptions s JOIN tenants t ON t.id=s.tenant_id WHERE t.is_demo=0`).first<SubscriptionTotals>(),
    DB.prepare(`SELECT s.id,s.tenant_id tenantId,t.name tenantName,t.slug,t.is_demo isDemo,p.name planName,p.plan_key planKey,
      CASE WHEN s.status='trial' AND s.trial_ends_at IS NOT NULL AND julianday(s.trial_ends_at)<=julianday('now') THEN 'expired' ELSE s.status END status,s.started_at startedAt,s.trial_ends_at trialEndsAt,s.renewal_at renewalAt,s.current_period_end periodEnd
      FROM tenant_subscriptions s JOIN tenants t ON t.id=s.tenant_id JOIN subscription_plans p ON p.id=s.plan_id
      ORDER BY CASE s.status WHEN 'past_due' THEN 0 WHEN 'trial' THEN 1 WHEN 'active' THEN 2 ELSE 3 END,s.created_at DESC LIMIT 100`).all<PlatformSubscriptionRow>(),
    DB.prepare(`SELECT r.id,r.tenant_id tenantId,t.name tenantName,t.slug,r.status,r.message,r.created_at createdAt,
      current.name currentPlanName,requested.name requestedPlanName,requested.price_paise requestedPricePaise,requested.currency
      FROM subscription_upgrade_requests r JOIN tenants t ON t.id=r.tenant_id
      LEFT JOIN subscription_plans current ON current.id=r.current_plan_id
      JOIN subscription_plans requested ON requested.id=r.requested_plan_id
      WHERE r.status='pending' ORDER BY r.created_at ASC LIMIT 100`).all<UpgradeRequestRow>(),
  ]);
  return { plans: plans.results, totals, subscriptions: subscriptions.results, requests: requests.results };
});

export const updatePlatformSubscriptionPlan = createServerFn({ method: "POST" })
  .validator(planSchema)
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, session } = await platformContext();
    if (data.confirmation !== "UPDATE PLAN") throw new Error("Type UPDATE PLAN to confirm this plan change.");
    const current = await DB.prepare("SELECT id,plan_key FROM subscription_plans WHERE id=?1 LIMIT 1").bind(data.id).first<{ id: string; plan_key: string }>();
    if (!current) throw new Error("Subscription plan not found.");
    if (current.plan_key === "legacy" && (data.isPublic || !data.isActive || data.pricePaise !== null || data.branchesLimit !== -1 || data.tablesLimit !== -1 || data.roomsLimit !== -1 || data.employeesLimit !== -1 || !data.analyticsEnabled || !data.loyaltyEnabled || !data.inventoryEnabled || !data.advancedReportsEnabled)) throw new Error("The grandfathered legacy plan must remain active, hidden, unpriced, unlimited and fully enabled.");
    const saved = await DB.batch([
      DB.prepare(`UPDATE subscription_plans SET name=?1,description=?2,price_paise=?3,currency=?4,billing_interval=?5,
        branches_limit=?6,tables_limit=?7,rooms_limit=?8,employees_limit=?9,analytics_enabled=?10,loyalty_enabled=?11,
        inventory_enabled=?12,advanced_reports_enabled=?13,is_public=?14,is_active=?15,sort_order=?16,updated_at=datetime('now')
        WHERE id=?17`).bind(data.name,data.description,data.pricePaise,data.currency,data.billingInterval,
        data.branchesLimit,data.tablesLimit,data.roomsLimit,data.employeesLimit,data.analyticsEnabled?1:0,data.loyaltyEnabled?1:0,
        data.inventoryEnabled?1:0,data.advancedReportsEnabled?1:0,data.isPublic?1:0,data.isActive?1:0,data.sortOrder,data.id),
      DB.prepare(`INSERT INTO audit_logs(id,tenant_id,actor_user_id,action,entity_type,entity_id,metadata_json)
        VALUES(?1,NULL,?2,'platform.subscription_plan.updated','subscription_plan',?3,?4)`)
        .bind(crypto.randomUUID(),session.userId,data.id,JSON.stringify({planKey:current.plan_key,pricePaise:data.pricePaise,reason:data.reason,limits:{branches:data.branchesLimit,tables:data.tablesLimit,rooms:data.roomsLimit,employees:data.employeesLimit}})),
    ]);
    if ((saved[0]?.meta?.changes ?? 0) !== 1) throw new Error("This plan could not be updated. Refresh and try again.");
    return { saved: true as const };
  });

export const reviewSubscriptionUpgrade = createServerFn({ method: "POST" })
  .validator(z.object({ requestId: z.string().uuid(), decision: z.enum(["approve","reject"]), confirmation: z.string().min(1).max(30), reason: z.string().trim().min(5).max(300), renewalAt: z.string().date().optional() }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, session } = await platformContext();
    const expected = data.decision === "approve" ? "APPROVE PLAN" : "REJECT PLAN";
    if (data.confirmation !== expected) throw new Error(`Type ${expected} to confirm this action.`);
    const request = await DB.prepare(`SELECT r.id,r.tenant_id tenantId,r.current_plan_id currentPlanId,r.requested_plan_id planId,r.status,p.name planName,p.is_active planActive,s.status currentStatus
      FROM subscription_upgrade_requests r JOIN subscription_plans p ON p.id=r.requested_plan_id
      JOIN tenant_subscriptions s ON s.tenant_id=r.tenant_id
      WHERE r.id=?1 AND r.status='pending' LIMIT 1`).bind(data.requestId)
      .first<{ id:string;tenantId:string;currentPlanId:string|null;planId:string;status:string;planName:string;planActive:number;currentStatus:string }>();
    if (!request) throw new Error("Pending upgrade request no longer exists. Refresh the page.");
    if (data.decision === "approve" && !request.planActive) throw new Error("The requested plan is now disabled. Reject this request or ask the owner to choose another plan.");
    const now = new Date().toISOString().slice(0,19).replace("T"," ");
    const renewalAt = data.renewalAt ? `${data.renewalAt} 23:59:59` : null;
    const nextStatus = data.decision === "approve" ? "active" : "rejected";
    const batch = [
      DB.prepare(`UPDATE subscription_upgrade_requests SET status=?1,reviewed_by_user_id=?2,reviewed_at=datetime('now'),review_note=?3,updated_at=datetime('now')
        WHERE id=?4 AND status='pending'`).bind(nextStatus,session.userId,data.reason,data.requestId),
    ];
    if (data.decision === "approve") {
      batch.push(DB.prepare(`UPDATE tenant_subscriptions SET plan_id=?1,status='active',started_at=?2,trial_ends_at=NULL,
        current_period_start=?2,current_period_end=?4,renewal_at=?4,cancel_at_period_end=0,provider=NULL,
        notes='Plan access approved manually by platform administration. No payment was collected by this application.',updated_at=datetime('now')
        WHERE tenant_id=?3 AND changes()=1`).bind(request.planId,now,request.tenantId,renewalAt));
      batch.push(DB.prepare(`INSERT INTO subscription_events(id,tenant_id,actor_user_id,event_type,from_plan_id,to_plan_id,from_status,to_status,metadata_json)
        SELECT ?1,?2,?3,'plan_manually_approved',?4,?5,?6,'active',?7 WHERE changes()=1`)
        .bind(crypto.randomUUID(),request.tenantId,session.userId,request.currentPlanId,request.planId,request.currentStatus,JSON.stringify({reason:data.reason,requestId:data.requestId,paymentCollected:false})));
    } else {
      batch.push(DB.prepare(`INSERT INTO subscription_events(id,tenant_id,actor_user_id,event_type,from_plan_id,to_plan_id,from_status,to_status,metadata_json)
        SELECT ?1,?2,?3,'upgrade_request_rejected',?4,?5,?6,?6,?7 WHERE changes()=1`)
        .bind(crypto.randomUUID(),request.tenantId,session.userId,request.currentPlanId,request.planId,request.currentStatus,JSON.stringify({reason:data.reason,requestId:data.requestId})));
    }
    batch.push(DB.prepare(`INSERT INTO audit_logs(id,tenant_id,actor_user_id,action,entity_type,entity_id,metadata_json)
      SELECT ?1,?2,?3,?4,'subscription_upgrade_request',?5,?6 WHERE changes()=1`)
      .bind(crypto.randomUUID(),request.tenantId,session.userId,`platform.subscription.${nextStatus}`,data.requestId,JSON.stringify({reason:data.reason,planName:request.planName,paymentCollected:false})));
    const result = await DB.batch(batch);
    if ((result[0]?.meta?.changes ?? 0) !== 1) throw new Error("This upgrade request was already reviewed. Refresh and try again.");
    if ((result[1]?.meta?.changes ?? 0) !== 1) throw new Error(data.decision === "approve" ? "Tenant subscription could not be updated." : "This request was already reviewed.");
    return { reviewed: true as const, status: nextStatus };
  });

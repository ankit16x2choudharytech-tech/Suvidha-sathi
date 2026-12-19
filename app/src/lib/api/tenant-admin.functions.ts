import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { bindings } from "../bindings.server";
import { assertSameOriginHeaders, getOwnerSession, requireTenantPermission, writeAuditLog } from "../auth.server";
import { requireSubscriptionFeature, requireSubscriptionQuota } from "../subscription.server";
import { generateQrToken, hashQrToken } from "../qr.server";
import { resendInvoiceEmailForOrder as resendInvoiceEmailBackend } from "../invoice-email.server";

const slugSchema = z.string().trim().min(2).max(48).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const timezoneSchema = z.string().trim().min(3).max(80);
const currencySchema = z.string().trim().regex(/^[A-Z]{3}$/);
const googleReviewUrlSchema=z.string().trim().max(500).refine(value=>value=== "" || /^https:\/\/.+/i.test(value), "Enter a valid HTTPS Google review URL.");

async function ownerContext() {
  const { DB } = bindings();
  if (!DB) throw new Error("Business administration is not configured.");
  const cookie = getRequestHeader("cookie");
  const request = new Request("https://tenant-admin.invalid/", { headers: cookie ? { cookie } : {} });
  const session = await getOwnerSession(request, DB);
  if (!session) throw new Error("Please sign in to continue.");
  const ownerMembership = await DB.prepare(
    `SELECT m.id FROM tenant_memberships m JOIN roles r ON r.id = m.role_id
      WHERE m.user_id = ?1 AND m.tenant_id = ?2 AND m.status = 'active' AND r.role_key = 'owner' LIMIT 1`,
  ).bind(session.userId, session.tenantId).first<{ id: string }>();
  if (!ownerMembership) throw new Error("Owner access is no longer active.");
  const tenant = await DB.prepare(
    "SELECT id, slug, name, kind, currency, status FROM tenants WHERE id = ?1 AND status = 'active' LIMIT 1",
  ).bind(session.tenantId).first<{ id: string; slug: string; name: string; kind: string; currency: string; status: string }>();
  if (!tenant) throw new Error("Business account is unavailable.");
  return { DB, session, tenant };
}

export const listTenantBranches = createServerFn({ method: "GET" })
  .handler(async () => {
    setResponseHeader("Cache-Control", "private, no-store, max-age=0");
    const { DB, session, tenant } = await ownerContext();
    const rows = await DB.prepare(
      `SELECT b.id, b.slug, b.name, b.phone, b.email, b.address, b.timezone, b.currency, b.active,
              b.created_at, b.updated_at,
              (SELECT COUNT(*) FROM service_points p WHERE p.tenant_id = b.tenant_id AND p.branch_id = b.id) AS service_point_count
         FROM branches b
        WHERE b.tenant_id = ?1
          AND EXISTS (
            SELECT 1 FROM tenant_memberships m
            JOIN roles r ON r.id = m.role_id
            JOIN role_permissions rp ON rp.role_id = r.id
            JOIN permissions p ON p.id = rp.permission_id
            WHERE m.tenant_id = b.tenant_id AND m.user_id = ?2 AND m.status = 'active'
              AND p.permission_key = 'branch.read'
              AND (r.tenant_id IS NULL OR r.tenant_id = m.tenant_id)
              AND (m.branch_id IS NULL OR m.branch_id = b.id)
          )
        ORDER BY b.active DESC, b.name COLLATE NOCASE`,
    ).bind(tenant.id, session.userId).all<{
      id: string; slug: string; name: string; phone: string | null; email: string | null;
      address: string; timezone: string; currency: string; active: number;
      created_at: string; updated_at: string; service_point_count: number;
    }>();
    return { tenant: { id: tenant.id, name: tenant.name, kind: tenant.kind, currency: tenant.currency }, branches: rows.results };
  });

export const getGoogleReviewSettings=createServerFn({method:"GET"}).handler(async()=>{
  setResponseHeader("Cache-Control","private, no-store, max-age=0");
  const {DB,tenant}=await ownerContext();
  const rows=await DB.prepare("SELECT id,name,google_review_url AS googleReviewUrl FROM branches WHERE tenant_id=?1 ORDER BY name").bind(tenant.id).all<{id:string;name:string;googleReviewUrl:string}>();
  return {branches:rows.results};
});

export const updateGoogleReviewSettings=createServerFn({method:"POST"}).validator(z.object({branchId:z.string().trim().min(1).max(100),googleReviewUrl:googleReviewUrlSchema})).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host"));
  const {DB,session,tenant}=await ownerContext();
  const updated=await DB.prepare("UPDATE branches SET google_review_url=?1,updated_at=datetime('now') WHERE id=?2 AND tenant_id=?3").bind(data.googleReviewUrl,data.branchId,tenant.id).run();
  if((updated.meta?.changes??0)!==1)throw new Error("Branch not found.");
  await writeAuditLog(DB,{tenantId:tenant.id,actorUserId:session.userId,action:"business.google_review_url_updated",entityType:"branches",entityId:data.branchId,metadata:{configured:Boolean(data.googleReviewUrl)}});
  return {saved:true};
});

export const resendInvoiceEmailForOwner=createServerFn({method:"POST"}).validator(z.object({orderId:z.string().uuid()})).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host"));
  const {DB,session,tenant}=await ownerContext();
  const order=await DB.prepare(`SELECT 1 FROM orders o JOIN service_points sp ON sp.id=o.service_point_id AND sp.tenant_id=o.tenant_id
    JOIN branches b ON b.id=sp.branch_id AND b.tenant_id=o.tenant_id
    WHERE o.id=?1 AND o.tenant_id=?2 LIMIT 1`).bind(data.orderId,tenant.id).first();
  if(!order)throw new Error("Order not found in this business.");
  const result=await resendInvoiceEmailBackend(DB,tenant.id,data.orderId);
  await writeAuditLog(DB,{tenantId:tenant.id,actorUserId:session.userId,action:"invoice.email_resend",entityType:"order",entityId:data.orderId,metadata:{sent:result.sent}});
  return result;
});

export const createTenantBranch = createServerFn({ method: "POST" })
  .validator(z.object({
    slug: slugSchema,
    name: z.string().trim().min(2).max(100),
    phone: z.string().trim().max(24).optional().default(""),
    email: z.string().trim().email().max(254).optional().or(z.literal("")),
    address: z.string().trim().max(500).optional().default(""),
    timezone: timezoneSchema.default("Asia/Kolkata"),
    currency: currencySchema.optional(),
  }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, session, tenant } = await ownerContext();
    await requireTenantPermission(DB, session, tenant.id, "branch.manage");
    await requireSubscriptionQuota(DB, tenant.id, "branches_limit");
    const id = crypto.randomUUID();
    await DB.prepare(
      `INSERT INTO branches (id, tenant_id, slug, name, phone, email, address, timezone, currency)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
    ).bind(id, tenant.id, data.slug, data.name, data.phone || null, data.email || null, data.address, data.timezone, data.currency ?? tenant.currency).run();
    await writeAuditLog(DB, {
      tenantId: tenant.id, actorUserId: session.userId, action: "branch.created", entityType: "branch", entityId: id,
      metadata: { slug: data.slug, name: data.name },
    });
    return { id, slug: data.slug, name: data.name };
  });

export const updateTenantBranch = createServerFn({ method: "POST" })
  .validator(z.object({
    branchId: z.string().trim().min(1).max(100),
    name: z.string().trim().min(2).max(100).optional(),
    phone: z.string().trim().max(24).nullable().optional(),
    email: z.string().trim().email().max(254).nullable().optional(),
    address: z.string().trim().max(500).optional(),
    timezone: timezoneSchema.optional(),
    currency: currencySchema.optional(),
    active: z.boolean().optional(),
  }).refine((data) => Object.keys(data).some((key) => key !== "branchId"), "Provide at least one field to update."))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, session, tenant } = await ownerContext();
    const branch = await DB.prepare("SELECT id FROM branches WHERE id = ?1 AND tenant_id = ?2 LIMIT 1")
      .bind(data.branchId, tenant.id).first<{ id: string }>();
    if (!branch) throw new Error("Branch not found.");
    await requireTenantPermission(DB, session, tenant.id, "branch.manage", branch.id);
    if (data.active === false) {
      const activePoints = await DB.prepare(
        "SELECT COUNT(*) AS count FROM service_points WHERE tenant_id = ?1 AND branch_id = ?2 AND active = 1",
      ).bind(tenant.id, branch.id).first<{ count: number }>();
      if ((activePoints?.count ?? 0) > 0) throw new Error("Move or deactivate this branch's active tables and rooms before deactivating the branch.");
    }
    const fields = ["name", "phone", "email", "address", "timezone", "currency", "active"] as const;
    const updates = fields.filter((field) => data[field] !== undefined);
    const assignments = updates.map((field, index) => `${field} = ?${index + 1}`);
    const values = updates.map((field) => field === "active" ? (data.active ? 1 : 0) : data[field]);
    assignments.push("updated_at = datetime('now')");
    await DB.prepare(`UPDATE branches SET ${assignments.join(", ")} WHERE id = ?${values.length + 1} AND tenant_id = ?${values.length + 2}`)
      .bind(...values, branch.id, tenant.id).run();
    await writeAuditLog(DB, {
      tenantId: tenant.id, branchId: branch.id, actorUserId: session.userId,
      action: data.active === false ? "branch.deactivated" : data.active === true ? "branch.activated" : "branch.updated",
      entityType: "branch", entityId: branch.id, metadata: Object.fromEntries(updates.map((field) => [field, data[field] ?? null])),
    });
    return { id: branch.id, updated: updates };
  });

export const assignServicePointBranch = createServerFn({ method: "POST" })
  .validator(z.object({ servicePointId: z.string().min(1).max(100), branchId: z.string().uuid() }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, session, tenant } = await ownerContext();
    const point = await DB.prepare("SELECT id, branch_id FROM service_points WHERE id = ?1 AND tenant_id = ?2 LIMIT 1")
      .bind(data.servicePointId, tenant.id).first<{ id: string; branch_id: string | null }>();
    if (!point) throw new Error("Table or room not found.");
    const target = await DB.prepare("SELECT id FROM branches WHERE id = ?1 AND tenant_id = ?2 AND active = 1 LIMIT 1")
      .bind(data.branchId, tenant.id).first<{ id: string }>();
    if (!target) throw new Error("The selected branch is not active.");
    await requireTenantPermission(DB, session, tenant.id, "branch.manage", point.branch_id ?? undefined);
    await requireTenantPermission(DB, session, tenant.id, "branch.manage", target.id);
    await DB.prepare("UPDATE service_points SET branch_id = ?1 WHERE id = ?2 AND tenant_id = ?3")
      .bind(target.id, point.id, tenant.id).run();
    await writeAuditLog(DB, {
      tenantId: tenant.id, branchId: target.id, actorUserId: session.userId,
      action: "service_point.branch_assigned", entityType: "service_point", entityId: point.id,
      metadata: { previousBranchId: point.branch_id, newBranchId: target.id },
    });
    return { servicePointId: point.id, branchId: target.id };
  });

export const getOwnerOperationsOverview = createServerFn({ method: "POST" })
  .handler(async () => {
    setResponseHeader("Cache-Control", "private, no-store, max-age=0");
    const { DB, tenant } = await ownerContext();
    const [branchRows, orderRows, requestRows, staffRows, kitchenStaffRows] = await Promise.all([
      DB.prepare(
        `SELECT b.id, b.name, b.active, b.currency,
                (SELECT COUNT(*) FROM service_points sp WHERE sp.tenant_id = b.tenant_id AND sp.branch_id = b.id AND sp.active = 1) AS activePoints,
                (SELECT COUNT(*) FROM tenant_memberships m JOIN users u ON u.id = m.user_id AND u.status = 'active' LEFT JOIN staff_profiles sf ON sf.membership_id = m.id AND sf.tenant_id = m.tenant_id WHERE m.tenant_id = b.tenant_id AND m.branch_id = b.id AND m.status = 'active' AND COALESCE(sf.employment_status, 'active') = 'active') AS activeStaff,
                (SELECT COUNT(*) FROM orders o JOIN service_points sp ON sp.id = o.service_point_id AND sp.tenant_id = o.tenant_id
                  WHERE o.tenant_id = b.tenant_id AND sp.branch_id = b.id AND o.status IN ('received','preparing','ready')) AS activeOrders,
                (SELECT COUNT(*) FROM orders o JOIN service_points sp ON sp.id = o.service_point_id AND sp.tenant_id = o.tenant_id
                  WHERE o.tenant_id = b.tenant_id AND sp.branch_id = b.id AND date(o.created_at) = date('now')) AS ordersToday,
                (SELECT COUNT(*) FROM service_requests sr JOIN service_points sp ON sp.id = sr.service_point_id AND sp.tenant_id = sr.tenant_id
                  WHERE sr.tenant_id = b.tenant_id AND sp.branch_id = b.id AND sr.status IN ('open','in_progress')) AS pendingRequests
           FROM branches b WHERE b.tenant_id = ?1 ORDER BY b.active DESC, b.name COLLATE NOCASE`,
      ).bind(tenant.id).all<{
        id: string; name: string; active: number; currency: string; activePoints: number; activeStaff: number;
        activeOrders: number; ordersToday: number; pendingRequests: number;
      }>(),
      DB.prepare(
        `SELECT o.id, o.order_number AS orderNumber, o.status, o.total_paise AS totalPaise,
                o.payment_status AS paymentStatus, o.created_at AS createdAt,
                o.invoice_number AS invoiceNumber,
                (SELECT status FROM invoice_email_deliveries d WHERE d.tenant_id=o.tenant_id AND d.order_id=o.id LIMIT 1) AS invoiceEmailStatus,
                (SELECT sent_at FROM invoice_email_deliveries d WHERE d.tenant_id=o.tenant_id AND d.order_id=o.id LIMIT 1) AS invoiceEmailSentAt,
                o.assigned_to_membership_id AS assignedToMembershipId, assigned_user.full_name AS assignedToName,
                sp.label AS servicePoint, sp.point_type AS pointType, b.id AS branchId, b.name AS branchName, b.currency AS currency,
                (SELECT json_group_array(json_object('name', oi.item_name, 'quantity', oi.quantity))
                   FROM order_items oi WHERE oi.order_id = o.id AND oi.tenant_id = o.tenant_id) AS itemsJson
           FROM orders o JOIN service_points sp ON sp.id = o.service_point_id AND sp.tenant_id = o.tenant_id
           LEFT JOIN tenant_memberships assigned_membership ON assigned_membership.id = o.assigned_to_membership_id AND assigned_membership.tenant_id = o.tenant_id
           LEFT JOIN users assigned_user ON assigned_user.id = assigned_membership.user_id
           JOIN branches b ON b.id = sp.branch_id AND b.tenant_id = sp.tenant_id
          WHERE o.tenant_id = ?1 AND b.active = 1 AND o.status IN ('received','preparing','ready')
          ORDER BY CASE o.status WHEN 'received' THEN 0 WHEN 'preparing' THEN 1 ELSE 2 END, o.created_at ASC LIMIT 30`,
      ).bind(tenant.id).all<{
        id: string; orderNumber: number; status: string; totalPaise: number; paymentStatus: string; createdAt: string; invoiceNumber: string | null; invoiceEmailStatus: string | null; invoiceEmailSentAt: string | null;
        assignedToMembershipId: string | null; assignedToName: string | null; servicePoint: string; pointType: string; branchId: string; branchName: string; currency: string; itemsJson: string;
      }>(),
      DB.prepare(
        `SELECT sr.id, sr.request_type AS requestType, sr.note, sr.status, sr.created_at AS createdAt,
                sr.assigned_to_membership_id AS assignedToMembershipId, sp.label AS servicePoint, sp.point_type AS pointType,
                b.id AS branchId, b.name AS branchName, u.full_name AS assignedToName
           FROM service_requests sr JOIN service_points sp ON sp.id = sr.service_point_id AND sp.tenant_id = sr.tenant_id
           JOIN branches b ON b.id = sp.branch_id AND b.tenant_id = sp.tenant_id
           LEFT JOIN tenant_memberships m ON m.id = sr.assigned_to_membership_id AND m.tenant_id = sr.tenant_id
           LEFT JOIN users u ON u.id = m.user_id
          WHERE sr.tenant_id = ?1 AND b.active = 1 AND sr.status IN ('open','in_progress')
          ORDER BY CASE sr.status WHEN 'open' THEN 0 ELSE 1 END, sr.created_at ASC LIMIT 30`,
      ).bind(tenant.id).all<{
        id: string; requestType: string; note: string; status: string; createdAt: string;
        assignedToMembershipId: string | null; servicePoint: string; pointType: string;
        branchId: string; branchName: string; assignedToName: string | null;
      }>(),
      DB.prepare(
        `SELECT m.id AS membershipId, m.branch_id AS branchId, b.name AS branchName,
                u.full_name AS fullName, u.email, r.name AS roleName
           FROM tenant_memberships m JOIN users u ON u.id = m.user_id AND u.status = 'active'
           LEFT JOIN staff_profiles sf ON sf.membership_id = m.id AND sf.tenant_id = m.tenant_id
           JOIN roles r ON r.id = m.role_id
           JOIN branches b ON b.id = m.branch_id AND b.tenant_id = m.tenant_id AND b.active = 1
           JOIN role_permissions rp ON rp.role_id = r.id JOIN permissions p ON p.id = rp.permission_id AND p.permission_key = 'service.manage'
          WHERE m.tenant_id = ?1 AND m.status = 'active' AND m.branch_id IS NOT NULL AND COALESCE(sf.employment_status, 'active') = 'active'
          ORDER BY b.name, u.full_name`,
      ).bind(tenant.id).all<{
        membershipId: string; branchId: string; branchName: string; fullName: string; email: string; roleName: string;
      }>(),
      DB.prepare(
        `SELECT m.id AS membershipId, m.branch_id AS branchId, b.name AS branchName,
                u.full_name AS fullName, r.name AS roleName
           FROM tenant_memberships m JOIN users u ON u.id = m.user_id AND u.status = 'active'
           JOIN staff_profiles sf ON sf.membership_id = m.id AND sf.tenant_id = m.tenant_id AND sf.employment_status = 'active'
           JOIN roles r ON r.id = m.role_id AND r.role_key = 'kitchen'
           JOIN branches b ON b.id = m.branch_id AND b.tenant_id = m.tenant_id AND b.active = 1
          WHERE m.tenant_id = ?1 AND m.status = 'active' AND m.branch_id IS NOT NULL
          ORDER BY b.name, u.full_name`,
      ).bind(tenant.id).all<{
        membershipId: string; branchId: string; branchName: string; fullName: string; roleName: string;
      }>(),
    ]);
    const branches = branchRows.results;
    const totals = branches.reduce((sum, branch) => ({
      activeBranches: sum.activeBranches + (branch.active ? 1 : 0),
      activePoints: sum.activePoints + (branch.active ? branch.activePoints : 0),
      activeStaff: sum.activeStaff + (branch.active ? branch.activeStaff : 0),
      activeOrders: sum.activeOrders + (branch.active ? branch.activeOrders : 0),
      ordersToday: sum.ordersToday + (branch.active ? branch.ordersToday : 0),
      pendingRequests: sum.pendingRequests + (branch.active ? branch.pendingRequests : 0),
    }), { activeBranches: 0, activePoints: 0, activeStaff: 0, activeOrders: 0, ordersToday: 0, pendingRequests: 0 });
    return {
      business: { name: tenant.name, currency: tenant.currency }, totals, branches,
      orders: orderRows.results.map((order) => ({ ...order, items: JSON.parse(order.itemsJson) as Array<{ name: string; quantity: number }> })),
      requests: requestRows.results,
      assignableStaff: staffRows.results,
      assignableKitchenStaff: kitchenStaffRows.results,
    };
  });

export const assignOwnerServiceRequest = createServerFn({ method: "POST" })
  .validator(z.object({ requestId: z.string().uuid(), membershipId: z.string().uuid() }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, session, tenant } = await ownerContext();
    const request = await DB.prepare(
      `SELECT sr.id, sr.status, sp.branch_id AS branchId
         FROM service_requests sr JOIN service_points sp ON sp.id = sr.service_point_id AND sp.tenant_id = sr.tenant_id
         JOIN branches b ON b.id = sp.branch_id AND b.tenant_id = sp.tenant_id
        WHERE sr.id = ?1 AND sr.tenant_id = ?2 AND sr.status IN ('open','in_progress') AND b.active = 1 LIMIT 1`,
    ).bind(data.requestId, tenant.id).first<{ id: string; status: string; branchId: string }>();
    if (!request) throw new Error("This guest request is no longer active.");
    const assignee = await DB.prepare(
      `SELECT m.id, u.full_name AS fullName FROM tenant_memberships m
         JOIN users u ON u.id = m.user_id AND u.status = 'active'
         LEFT JOIN staff_profiles sf ON sf.membership_id = m.id AND sf.tenant_id = m.tenant_id
         JOIN roles r ON r.id = m.role_id
         JOIN role_permissions rp ON rp.role_id = r.id
         JOIN permissions p ON p.id = rp.permission_id AND p.permission_key = 'service.manage'
        WHERE m.id = ?1 AND m.tenant_id = ?2 AND m.branch_id = ?3 AND m.status = 'active' AND COALESCE(sf.employment_status, 'active') = 'active' LIMIT 1`,
    ).bind(data.membershipId, tenant.id, request.branchId).first<{ id: string; fullName: string }>();
    if (!assignee) throw new Error("Choose an active service team member from the same branch.");
    const result = await DB.prepare(
      `UPDATE service_requests SET assigned_to_membership_id = ?1, status = 'in_progress', updated_at = datetime('now')
        WHERE id = ?2 AND tenant_id = ?3 AND status IN ('open','in_progress')
          AND EXISTS (SELECT 1 FROM service_points sp WHERE sp.id = service_requests.service_point_id AND sp.tenant_id = service_requests.tenant_id AND sp.branch_id = ?4)`,
    ).bind(assignee.id, request.id, tenant.id, request.branchId).run();
    if ((result.meta?.changes ?? 0) !== 1) throw new Error("The guest request changed. Refresh and try again.");
    await writeAuditLog(DB, {
      tenantId: tenant.id, branchId: request.branchId, actorUserId: session.userId,
      action: "service_request.assigned_by_owner", entityType: "service_request", entityId: request.id,
      metadata: { assignedToMembershipId: assignee.id },
    });
    return { requestId: request.id, assignedTo: assignee.fullName };
  });


export const assignOwnerKitchenOrder = createServerFn({ method: "POST" })
  .validator(z.object({ orderId: z.string().uuid(), membershipId: z.string().uuid() }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, session, tenant } = await ownerContext();
    const order = await DB.prepare(
      `SELECT o.id, o.status, sp.branch_id AS branchId
         FROM orders o JOIN service_points sp ON sp.id = o.service_point_id AND sp.tenant_id = o.tenant_id
         JOIN branches b ON b.id = sp.branch_id AND b.tenant_id = sp.tenant_id
        WHERE o.id = ?1 AND o.tenant_id = ?2 AND o.status IN ('received','preparing') AND b.active = 1 LIMIT 1`,
    ).bind(data.orderId, tenant.id).first<{ id: string; status: string; branchId: string }>();
    if (!order) throw new Error("Only active received or preparing orders can be assigned.");
    const assignee = await DB.prepare(
      `SELECT m.id, u.full_name AS fullName FROM tenant_memberships m
         JOIN users u ON u.id = m.user_id AND u.status = 'active'
         JOIN staff_profiles sf ON sf.membership_id = m.id AND sf.tenant_id = m.tenant_id AND sf.employment_status = 'active'
         JOIN roles r ON r.id = m.role_id AND r.role_key = 'kitchen'
        WHERE m.id = ?1 AND m.tenant_id = ?2 AND m.branch_id = ?3 AND m.status = 'active' LIMIT 1`,
    ).bind(data.membershipId, tenant.id, order.branchId).first<{ id: string; fullName: string }>();
    if (!assignee) throw new Error("Choose an active kitchen team member from the same branch.");
    const result = await DB.prepare(
      `UPDATE orders SET assigned_to_membership_id = ?1
        WHERE id = ?2 AND tenant_id = ?3 AND status IN ('received','preparing')
          AND EXISTS (SELECT 1 FROM service_points sp WHERE sp.id = orders.service_point_id AND sp.tenant_id = orders.tenant_id AND sp.branch_id = ?4)`,
    ).bind(assignee.id, order.id, tenant.id, order.branchId).run();
    if ((result.meta?.changes ?? 0) !== 1) throw new Error("The order changed. Refresh and try again.");
    await writeAuditLog(DB, {
      tenantId: tenant.id, branchId: order.branchId, actorUserId: session.userId,
      action: "order.kitchen_assigned", entityType: "order", entityId: order.id,
      metadata: { assignedToMembershipId: assignee.id },
    });
    return { orderId: order.id, assignedTo: assignee.fullName };
  });

export const getOwnerPosReport = createServerFn({ method: "GET" }).handler(async () => {
  setResponseHeader("Cache-Control", "private, no-store, max-age=0");
  const { DB, tenant } = await ownerContext();
  const rows = await DB.prepare(
    `WITH payment_ledger AS (
       SELECT tenant_id,order_id,transaction_type,amount_paise FROM payment_transactions
       UNION ALL SELECT tenant_id,order_id,transaction_type,amount_paise FROM manual_payment_transactions
     ), order_finance AS (
       SELECT o.id, o.tenant_id, o.payment_method, o.payment_status, o.total_paise,
              o.discount_paise, b.id AS branch_id, b.name AS branch_name, b.currency,
              MAX(0,COALESCE((SELECT SUM(CASE WHEN p.transaction_type='payment' THEN p.amount_paise ELSE -p.amount_paise END)
                               FROM payment_ledger p WHERE p.tenant_id=o.tenant_id AND p.order_id=o.id),0)) AS cash_collected,
              CASE WHEN o.payment_method='pay_at_counter' THEN
                MAX(0,COALESCE((SELECT SUM(CASE WHEN p.transaction_type='payment' THEN p.amount_paise ELSE -p.amount_paise END)
                                 FROM payment_ledger p WHERE p.tenant_id=o.tenant_id AND p.order_id=o.id),0))
                   WHEN o.payment_status='paid' THEN MAX(0,o.total_paise-o.discount_paise)
                   ELSE 0 END AS collected_paise
         FROM orders o JOIN service_points sp ON sp.id = o.service_point_id AND sp.tenant_id = o.tenant_id
         JOIN branches b ON b.id = sp.branch_id AND b.tenant_id = o.tenant_id
        WHERE o.tenant_id = ?1 AND b.active = 1 AND o.status != 'cancelled'
          AND o.created_at >= datetime('now', '-30 days')
     )
     SELECT branch_id AS branchId, branch_name AS branchName, currency, payment_method AS paymentMethod,
            COUNT(*) AS orderCount, SUM(total_paise) AS grossPaise, SUM(discount_paise) AS discountPaise,
            SUM(MAX(0, total_paise - discount_paise)) AS netPaise,
            SUM(MIN(MAX(0, total_paise - discount_paise), collected_paise)) AS collectedPaise,
            SUM(MAX(0, total_paise - discount_paise - collected_paise)) AS outstandingPaise,
            SUM(CASE WHEN payment_status = 'paid' THEN 1 ELSE 0 END) AS paidOrderCount
       FROM order_finance GROUP BY branch_id, branch_name, currency, payment_method
      ORDER BY branch_name, payment_method`,
  ).bind(tenant.id).all<{
    branchId: string; branchName: string; currency: string; paymentMethod: string; orderCount: number;
    grossPaise: number; discountPaise: number; netPaise: number; collectedPaise: number;
    outstandingPaise: number; paidOrderCount: number;
  }>();
  return { periodDays: 30, rows: rows.results };
});

const ownerAnalyticsSchema = z.object({ periodDays: z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(365)]) });

export const getOwnerAnalytics = createServerFn({ method: "GET" })
  .validator(ownerAnalyticsSchema)
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store, max-age=0");
    const { DB, tenant } = await ownerContext();
    await requireSubscriptionFeature(DB, tenant.id, "analytics_enabled");
    if (data.periodDays === 365) await requireSubscriptionFeature(DB, tenant.id, "advanced_reports_enabled");
    const since = `-${data.periodDays} days`;
    const [branches, daily, weekly, monthly, popularItems, slowItems, peakHours, serviceResponse, hotelMetrics, inventoryConsumption, customerFeedback, preparationTimes, staffPerformance] = await Promise.all([
      DB.prepare(`SELECT b.id branchId,b.name branchName,b.currency,COUNT(o.id) orderCount,
          COALESCE(SUM(o.total_paise),0) grossPaise,COALESCE(SUM(o.discount_paise),0) discountPaise,
          COALESCE(SUM(MAX(0,o.total_paise-o.discount_paise)),0) netPaise,
          COALESCE(ROUND(AVG(MAX(0,o.total_paise-o.discount_paise))),0) averageOrderValuePaise
        FROM branches b LEFT JOIN service_points sp ON sp.branch_id=b.id AND sp.tenant_id=b.tenant_id
        LEFT JOIN orders o ON o.service_point_id=sp.id AND o.tenant_id=b.tenant_id AND o.status<>'cancelled'
          AND o.created_at>=datetime('now',?1)
        WHERE b.tenant_id=?2 GROUP BY b.id,b.name,b.currency ORDER BY netPaise DESC,b.name`).bind(since,tenant.id).all<{
          branchId:string;branchName:string;currency:string;orderCount:number;grossPaise:number;discountPaise:number;netPaise:number;averageOrderValuePaise:number;
        }>(),
      DB.prepare(`SELECT date(o.created_at) period,b.currency,COUNT(*) orderCount,SUM(MAX(0,o.total_paise-o.discount_paise)) revenuePaise
        FROM orders o JOIN service_points sp ON sp.id=o.service_point_id AND sp.tenant_id=o.tenant_id
        JOIN branches b ON b.id=sp.branch_id AND b.tenant_id=o.tenant_id
        WHERE o.tenant_id=?1 AND o.status<>'cancelled' AND o.created_at>=datetime('now',?2)
        GROUP BY date(o.created_at),b.currency ORDER BY period`).bind(tenant.id,since).all<{period:string;currency:string;orderCount:number;revenuePaise:number}>(),
      DB.prepare(`SELECT strftime('%Y-W%W',o.created_at) period,b.currency,COUNT(*) orderCount,
          SUM(MAX(0,o.total_paise-o.discount_paise)) revenuePaise
        FROM orders o JOIN service_points sp ON sp.id=o.service_point_id AND sp.tenant_id=o.tenant_id
        JOIN branches b ON b.id=sp.branch_id AND b.tenant_id=o.tenant_id
        WHERE o.tenant_id=?1 AND o.status<>'cancelled' AND o.created_at>=datetime('now',?2)
        GROUP BY strftime('%Y-W%W',o.created_at),b.currency ORDER BY period`).bind(tenant.id,since).all<{period:string;currency:string;orderCount:number;revenuePaise:number}>(),
      DB.prepare(`SELECT strftime('%Y-%m',o.created_at) period,b.currency,COUNT(*) orderCount,
          SUM(MAX(0,o.total_paise-o.discount_paise)) revenuePaise
        FROM orders o JOIN service_points sp ON sp.id=o.service_point_id AND sp.tenant_id=o.tenant_id
        JOIN branches b ON b.id=sp.branch_id AND b.tenant_id=o.tenant_id
        WHERE o.tenant_id=?1 AND o.status<>'cancelled' AND o.created_at>=datetime('now',?2)
        GROUP BY strftime('%Y-%m',o.created_at),b.currency ORDER BY period`).bind(tenant.id,since).all<{period:string;currency:string;orderCount:number;revenuePaise:number}>(),
      DB.prepare(`SELECT oi.item_name itemName,b.currency,SUM(oi.quantity) quantity,
          SUM(oi.quantity*oi.unit_price_paise) grossPaise,COUNT(DISTINCT o.id) orderCount
        FROM order_items oi JOIN orders o ON o.id=oi.order_id AND o.tenant_id=oi.tenant_id
        JOIN service_points sp ON sp.id=o.service_point_id AND sp.tenant_id=o.tenant_id
        JOIN branches b ON b.id=sp.branch_id AND b.tenant_id=o.tenant_id
        WHERE oi.tenant_id=?1 AND o.status<>'cancelled' AND o.created_at>=datetime('now',?2)
        GROUP BY oi.item_name,b.currency ORDER BY quantity DESC,grossPaise DESC LIMIT 10`).bind(tenant.id,since).all<{
          itemName:string;currency:string;quantity:number;grossPaise:number;orderCount:number;
        }>(),
      DB.prepare(`SELECT mi.id itemId,mi.name itemName,COALESCE(SUM(CASE WHEN o.id IS NOT NULL THEN oi.quantity ELSE 0 END),0) quantity,
          COUNT(DISTINCT o.id) orderCount
        FROM menu_items mi LEFT JOIN order_items oi ON oi.menu_item_id=mi.id AND oi.tenant_id=mi.tenant_id
        LEFT JOIN orders o ON o.id=oi.order_id AND o.tenant_id=oi.tenant_id AND o.status<>'cancelled'
          AND o.created_at>=datetime('now',?2)
        WHERE mi.tenant_id=?1 AND mi.active=1 GROUP BY mi.id,mi.name
        ORDER BY quantity ASC,mi.name LIMIT 10`).bind(tenant.id,since).all<{itemId:string;itemName:string;quantity:number;orderCount:number}>(),
      DB.prepare(`SELECT CAST(strftime('%H',o.created_at) AS INTEGER) hour,COUNT(*) orderCount
        FROM orders o WHERE o.tenant_id=?1 AND o.status<>'cancelled' AND o.created_at>=datetime('now',?2)
        GROUP BY strftime('%H',o.created_at) ORDER BY orderCount DESC,hour`).bind(tenant.id,since).all<{hour:number;orderCount:number}>(),
      DB.prepare(`SELECT department,COUNT(*) taskCount,ROUND(AVG((julianday(acknowledged_at)-julianday(created_at))*1440),1) averageResponseMinutes
        FROM department_tasks WHERE tenant_id=?1 AND acknowledged_at IS NOT NULL AND status<>'cancelled'
          AND created_at>=datetime('now',?2) GROUP BY department ORDER BY department`).bind(tenant.id,since).all<{
            department:string;taskCount:number;averageResponseMinutes:number|null;
          }>(),
      DB.prepare(`SELECT b.id branchId,b.name branchName,COUNT(DISTINCT r.id) activeRooms,
          COUNT(DISTINCT CASE WHEN s.status='checked_in' THEN r.id END) occupiedRooms,
          COUNT(DISTINCT CASE WHEN s.status='checked_in' THEN s.id END) activeStays,
          COUNT(DISTINCT CASE WHEN s.check_in_at>=datetime('now',?2) THEN s.id END) checkIns,
          COUNT(DISTINCT CASE WHEN s.checked_out_at>=datetime('now',?2) THEN s.id END) checkOuts,
          (SELECT COUNT(*) FROM hotel_reservations hr WHERE hr.tenant_id=b.tenant_id AND hr.branch_id=b.id
            AND hr.created_at>=datetime('now',?2) AND hr.status<>'cancelled') reservationCount,
          (SELECT COUNT(*) FROM department_tasks dt WHERE dt.tenant_id=b.tenant_id AND dt.branch_id=b.id
            AND dt.department='maintenance' AND dt.created_at>=datetime('now',?2) AND dt.status<>'cancelled') maintenanceRequests,
          (SELECT ROUND(AVG((julianday(dt.completed_at)-julianday(dt.started_at))*1440),1) FROM department_tasks dt
            WHERE dt.tenant_id=b.tenant_id AND dt.branch_id=b.id AND dt.department='housekeeping'
            AND dt.started_at IS NOT NULL AND dt.completed_at IS NOT NULL AND dt.completed_at>=datetime('now',?2)) housekeepingTurnaroundMinutes,
          (SELECT COALESCE(SUM(MAX(0,o.total_paise-o.discount_paise)),0) FROM orders o
            JOIN service_points sp ON sp.id=o.service_point_id AND sp.tenant_id=o.tenant_id AND sp.point_type='room'
            WHERE o.tenant_id=b.tenant_id AND sp.branch_id=b.id AND o.status<>'cancelled'
              AND o.created_at>=datetime('now',?2)) roomServiceRevenuePaise,b.currency
        FROM branches b LEFT JOIN hotel_rooms r ON r.tenant_id=b.tenant_id AND r.branch_id=b.id AND r.active=1
        LEFT JOIN guest_stays s ON s.tenant_id=r.tenant_id AND s.branch_id=r.branch_id AND s.room_id=r.id
          AND (s.status='checked_in' OR s.check_in_at>=datetime('now',?2) OR s.checked_out_at>=datetime('now',?2))
        WHERE b.tenant_id=?1 GROUP BY b.id,b.name,b.currency ORDER BY b.name`).bind(tenant.id,since).all<{
          branchId:string;branchName:string;activeRooms:number;occupiedRooms:number;activeStays:number;checkIns:number;checkOuts:number;
          reservationCount:number;maintenanceRequests:number;housekeepingTurnaroundMinutes:number|null;roomServiceRevenuePaise:number;currency:string;
        }>(),
      DB.prepare(`SELECT i.id ingredientId,i.name ingredientName,u.code unitCode,b.id branchId,b.name branchName,
          SUM(CASE WHEN m.movement_type='consumption' THEN -m.quantity_delta_micros ELSE 0 END) consumedMicros,
          SUM(CASE WHEN m.movement_type='wastage' THEN ABS(m.quantity_delta_micros) ELSE 0 END) wastedMicros,
          COUNT(CASE WHEN m.movement_type='consumption' THEN 1 END) consumptionEntries
        FROM inventory_stock_movements m JOIN inventory_ingredients i ON i.id=m.ingredient_id AND i.tenant_id=m.tenant_id
        JOIN inventory_units u ON u.id=i.base_unit_id JOIN branches b ON b.id=m.branch_id AND b.tenant_id=m.tenant_id
        WHERE m.tenant_id=?1 AND m.created_at>=datetime('now',?2) AND m.movement_type IN ('consumption','wastage')
        GROUP BY i.id,i.name,u.code,b.id,b.name ORDER BY consumedMicros DESC,wastedMicros DESC LIMIT 30`).bind(tenant.id,since).all<{
          ingredientId:string;ingredientName:string;unitCode:string;branchId:string;branchName:string;consumedMicros:number;wastedMicros:number;consumptionEntries:number;
        }>(),
      DB.prepare(`SELECT b.id branchId,b.name branchName,c.category,COUNT(*) complaintCount,
          SUM(CASE WHEN c.status IN ('resolved','closed') THEN 1 ELSE 0 END) resolvedCount,
          ROUND(AVG(CASE WHEN c.resolved_at IS NOT NULL THEN (julianday(c.resolved_at)-julianday(c.created_at))*1440 END),1) averageResolutionMinutes
        FROM customer_complaints c JOIN branches b ON b.id=c.branch_id AND b.tenant_id=c.tenant_id
        WHERE c.tenant_id=?1 AND c.created_at>=datetime('now',?2)
        GROUP BY b.id,b.name,c.category ORDER BY complaintCount DESC,c.category`).bind(tenant.id,since).all<{
          branchId:string;branchName:string;category:string;complaintCount:number;resolvedCount:number;averageResolutionMinutes:number|null;
        }>(),
      DB.prepare(`SELECT e.to_status toStatus,COUNT(*) transitionCount,
          COUNT(DISTINCT e.order_id) orderCount,
          ROUND(AVG((julianday(ready.created_at)-julianday(e.created_at))*1440),1) averagePreparationMinutes
        FROM order_status_events e JOIN orders o ON o.id=e.order_id AND o.tenant_id=e.tenant_id
        LEFT JOIN order_status_events ready ON ready.tenant_id=e.tenant_id AND ready.order_id=e.order_id AND ready.to_status='ready'
          AND ready.created_at>e.created_at
        WHERE e.tenant_id=?1 AND e.to_status='preparing' AND e.created_at>=datetime('now',?2)
          AND o.status<>'cancelled' GROUP BY e.to_status`).bind(tenant.id,since).all<{
            toStatus:string;transitionCount:number;orderCount:number;averagePreparationMinutes:number|null;
          }>(),
      DB.prepare(`SELECT t.department,m.id membershipId,u.full_name staffName,COUNT(*) assignedTasks,
          SUM(CASE WHEN t.status='completed' THEN 1 ELSE 0 END) completedTasks,
          ROUND(AVG(CASE WHEN t.completed_at IS NOT NULL AND t.started_at IS NOT NULL
            THEN (julianday(t.completed_at)-julianday(t.started_at))*1440 END),1) averageCompletionMinutes
        FROM department_tasks t JOIN tenant_memberships m ON m.id=t.assigned_to_membership_id AND m.tenant_id=t.tenant_id
        JOIN users u ON u.id=m.user_id WHERE t.tenant_id=?1 AND t.created_at>=datetime('now',?2)
          AND t.status<>'cancelled' GROUP BY t.department,m.id,u.full_name ORDER BY completedTasks DESC,assignedTasks DESC LIMIT 30`).bind(tenant.id,since).all<{
            department:string;membershipId:string;staffName:string;assignedTasks:number;completedTasks:number;averageCompletionMinutes:number|null;
          }>(),
    ]);
    return {
      periodDays:data.periodDays,
      branches:branches.results,
      daily:daily.results,
      weekly:weekly.results,
      monthly:monthly.results,
      popularItems:popularItems.results,
      slowItems:slowItems.results,
      peakHours:peakHours.results,
      serviceResponse:serviceResponse.results,
      hotel:hotelMetrics.results,
      inventoryConsumption:inventoryConsumption.results,
      customerFeedback:customerFeedback.results,
      preparationTimes:preparationTimes.results,
      staffPerformance:staffPerformance.results,
      notes:{timezone:"UTC",revenue:"Billed order total after discounts; excludes cancelled orders. Branch currencies are never combined.",slowItems:"Active menu items with the lowest recorded quantities in the selected period.",serviceResponse:"Measured from department-task creation to first acknowledgement; only tasks with an acknowledgement are included.",preparationTimes:"Preparing-to-ready durations begin only after lifecycle analytics is deployed; historical durations are unavailable.",hotelOccupancy:"Current active-room occupancy snapshot; not a historical daily occupancy series.",customerFeedback:"Complaint records and resolution metrics; no star rating or NPS is inferred.",staffPerformance:"Assigned department-task completion counts and measured durations only."},
    };
  });


export const listTenantQrCodes = createServerFn({method:"GET"}).handler(async()=>{
  setResponseHeader("Cache-Control","private, no-store, max-age=0");
  const {DB,tenant}=await ownerContext();
  const [rows,branches]=await Promise.all([DB.prepare(`SELECT p.id,p.code,p.label,p.point_type AS pointType,p.active,p.qr_token_hash AS tokenHash,
      p.qr_expires_at AS expiresAt,p.qr_activated_at AS activatedAt,p.qr_revoked_at AS revokedAt,
      b.id AS branchId,b.name AS branchName,b.active AS branchActive,r.room_number AS roomNumber,r.active AS roomActive
    FROM service_points p JOIN branches b ON b.id=p.branch_id AND b.tenant_id=p.tenant_id
    LEFT JOIN hotel_rooms r ON r.service_point_id=p.id AND r.tenant_id=p.tenant_id AND r.branch_id=p.branch_id
    WHERE p.tenant_id=?1 ORDER BY b.name,p.point_type,p.code`).bind(tenant.id).all<{
      id:string;code:string;label:string;pointType:"table"|"room";active:number;tokenHash:string|null;expiresAt:string|null;activatedAt:string|null;revokedAt:string|null;branchId:string;branchName:string;branchActive:number;roomNumber:string|null;roomActive:number|null;
    }>(),DB.prepare("SELECT id,name FROM branches WHERE tenant_id=?1 AND active=1 ORDER BY name").bind(tenant.id).all<{id:string;name:string}>()]);
  return {tenant:{slug:tenant.slug,name:tenant.name,kind:tenant.kind},branches:branches.results,points:rows.results.map(({tokenHash,...row})=>({...row,qrStatus:!row.active||!row.branchActive||(row.pointType==="room"&&row.roomActive!==1)?"inactive":row.revokedAt?"revoked":!tokenHash||!row.activatedAt?"not_issued":row.expiresAt&&Date.parse(`${row.expiresAt.replace(" ","T")}Z`)<=Date.now()?"expired":"active"}))};
});

export const createTenantQrLocation=createServerFn({method:"POST"}).validator(z.object({branchId:z.string().trim().min(1).max(100),pointType:z.enum(["table","room"]),code:z.string().trim().min(1).max(24).regex(/^[A-Za-z0-9][A-Za-z0-9-]*$/),label:z.string().trim().min(2).max(80),roomNumber:z.string().trim().min(1).max(30).optional(),roomType:z.string().trim().min(2).max(60).optional()})).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host"));
  const {DB,session,tenant}=await ownerContext();
  if(data.pointType==="table"&&!['restaurant','both'].includes(tenant.kind))throw new Error("Table QR locations can only be added to restaurant businesses.");
  if(data.pointType==="room"&&!['hotel','both'].includes(tenant.kind))throw new Error("Room QR locations can only be added to hotel businesses.");
  const branch=await DB.prepare("SELECT id FROM branches WHERE id=?1 AND tenant_id=?2 AND active=1").bind(data.branchId,tenant.id).first<{id:string}>();
  if(!branch)throw new Error("Choose an active branch belonging to this business.");
  await requireSubscriptionQuota(DB,tenant.id,data.pointType==="table"?"tables_limit":"rooms_limit");
  const id=crypto.randomUUID();
  const statements=[DB.prepare("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type) VALUES(?1,?2,?3,?4,?5,?6)").bind(id,tenant.id,branch.id,data.code.toUpperCase(),data.label,data.pointType)];
  if(data.pointType==="room")statements.push(DB.prepare("INSERT INTO hotel_rooms(id,tenant_id,branch_id,service_point_id,room_number,room_type) VALUES(?1,?2,?3,?4,?5,?6)").bind(crypto.randomUUID(),tenant.id,branch.id,id,data.roomNumber??data.code.toUpperCase(),data.roomType??"Standard"));
  statements.push(DB.prepare(`INSERT INTO audit_logs(id,tenant_id,branch_id,actor_user_id,action,entity_type,entity_id,metadata_json)
    VALUES(?1,?2,?3,?4,'qr.location_created','service_point',?5,?6)`).bind(crypto.randomUUID(),tenant.id,branch.id,session.userId,id,JSON.stringify({pointType:data.pointType,code:data.code.toUpperCase(),label:data.label})));
  await DB.batch(statements);
  return {id,created:true};
});

const qrActionSchema=z.object({servicePointId:z.string().trim().min(1).max(100),confirmation:z.string().trim().max(40),reason:z.string().trim().min(5).max(300),expiresInDays:z.number().int().min(1).max(365).nullable().optional()});
export const issueTenantQrCode=createServerFn({method:"POST"}).validator(qrActionSchema).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host"));
  const {DB,session,tenant}=await ownerContext();
  if(data.confirmation!=="GENERATE QR")throw new Error("Type GENERATE QR to issue a new QR code.");
  const point=await DB.prepare(`SELECT p.id,p.code,p.point_type,p.branch_id,b.name branch_name,r.id room_id
    FROM service_points p JOIN branches b ON b.id=p.branch_id AND b.tenant_id=p.tenant_id AND b.active=1
    LEFT JOIN hotel_rooms r ON r.service_point_id=p.id AND r.tenant_id=p.tenant_id AND r.branch_id=p.branch_id AND r.active=1
    WHERE p.id=?1 AND p.tenant_id=?2 AND p.active=1 LIMIT 1`).bind(data.servicePointId,tenant.id).first<{id:string;code:string;point_type:string;branch_id:string;branch_name:string;room_id:string|null}>();
  if(!point)throw new Error("This table or room is inactive or its branch is unavailable.");
  if(point.point_type==="room"&&!point.room_id)throw new Error("Link this room QR to an active hotel room before issuing it.");
  const token=generateQrToken(),tokenHash=await hashQrToken(token);
  const auditId=crypto.randomUUID();
  const results=await DB.batch([
    DB.prepare(`UPDATE service_points SET qr_token_hash=?1,qr_expires_at=CASE WHEN ?2 IS NULL THEN NULL ELSE datetime('now','+'||?2||' days') END,
      qr_activated_at=datetime('now'),qr_revoked_at=NULL,qr_rotated_at=datetime('now')
      WHERE id=?3 AND tenant_id=?4 AND active=1 AND EXISTS(SELECT 1 FROM branches b WHERE b.id=service_points.branch_id AND b.tenant_id=service_points.tenant_id AND b.active=1)
        AND EXISTS(SELECT 1 FROM tenants t WHERE t.id=service_points.tenant_id AND ((service_points.point_type='table' AND t.kind IN ('restaurant','both')) OR (service_points.point_type='room' AND t.kind IN ('hotel','both'))))
        AND (point_type='table' OR EXISTS(SELECT 1 FROM hotel_rooms r WHERE r.service_point_id=service_points.id AND r.tenant_id=service_points.tenant_id AND r.branch_id=service_points.branch_id AND r.active=1))`).bind(tokenHash,data.expiresInDays??null,point.id,tenant.id),
    DB.prepare(`INSERT INTO audit_logs(id,tenant_id,branch_id,actor_user_id,action,entity_type,entity_id,metadata_json)
      SELECT ?1,?2,?3,?4,'qr.issued_or_regenerated','service_point',?5,?6 WHERE changes()=1`)
      .bind(auditId,tenant.id,point.branch_id,session.userId,point.id,JSON.stringify({pointType:point.point_type,pointCode:point.code,expiresInDays:data.expiresInDays??null,reason:data.reason,previousTokenRevoked:true})),
  ]);
  if((results[0]?.meta?.changes??0)!==1||(results[1]?.meta?.changes??0)!==1)throw new Error("QR could not be issued and audited. Refresh and try again.");
  return {token,expiresInDays:data.expiresInDays??null,point:{label:point.code,pointType:point.point_type,branchName:point.branch_name}};
});

export const deactivateTenantQrCode=createServerFn({method:"POST"}).validator(z.object({servicePointId:z.string().trim().min(1).max(100),confirmation:z.string().trim().max(40),reason:z.string().trim().min(5).max(300)})).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host"));
  const {DB,session,tenant}=await ownerContext();
  if(data.confirmation!=="DEACTIVATE QR")throw new Error("Type DEACTIVATE QR to revoke this QR code.");
  const point=await DB.prepare("SELECT id,branch_id,point_type,code FROM service_points WHERE id=?1 AND tenant_id=?2 LIMIT 1").bind(data.servicePointId,tenant.id).first<{id:string;branch_id:string;point_type:string;code:string}>();
  if(!point)throw new Error("Table or room not found.");
  const results=await DB.batch([
    DB.prepare("UPDATE service_points SET qr_token_hash=NULL,qr_revoked_at=datetime('now'),qr_expires_at=NULL WHERE id=?1 AND tenant_id=?2 AND qr_token_hash IS NOT NULL").bind(point.id,tenant.id),
    DB.prepare(`INSERT INTO audit_logs(id,tenant_id,branch_id,actor_user_id,action,entity_type,entity_id,metadata_json)
      SELECT ?1,?2,?3,?4,'qr.deactivated','service_point',?5,?6 WHERE changes()=1`)
      .bind(crypto.randomUUID(),tenant.id,point.branch_id,session.userId,point.id,JSON.stringify({pointType:point.point_type,pointCode:point.code,reason:data.reason})),
  ]);
  if((results[0]?.meta?.changes??0)!==1||(results[1]?.meta?.changes??0)!==1)throw new Error("This QR was already revoked or could not be audited.");
  return {deactivated:true};
});

import type { D1Database } from "@cloudflare/workers-types";
import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { bindings } from "../bindings.server";
import { assertSameOriginHeaders, getStaffSession, requireStaffPermission, writeAuditLog } from "../auth.server";
import { buildOrderInventoryConsumption } from "../inventory-consumption.server";
import { notifyTenantSafely } from "../notifications.server";

async function operationsContext(permission?: "orders.read" | "service.read" | "orders.manage" | "service.manage") {
  const { DB } = bindings();
  if (!DB) throw new Error("Operations are not configured yet.");
  const cookie = getRequestHeader("cookie");
  const session = await getStaffSession(new Request("https://operations.invalid/", { headers: cookie ? { cookie } : {} }), DB);
  if (!session) throw new Error("Your staff session has expired. Sign in again.");
  if (permission) await requireStaffPermission(DB, session, permission);
  if (!session.branchId) throw new Error("Operational access requires an assigned branch.");
  return { DB, session };
}

export const getOperationsBoard = createServerFn({ method: "GET" })
  .handler(async () => {
    setResponseHeader("Cache-Control", "private, no-store, max-age=0");
    const { DB, session } = await operationsContext();
    const [canReadOrders, canReadService] = await Promise.all([
      hasPermission(DB, session.membershipId, "orders.read"),
      hasPermission(DB, session.membershipId, "service.read"),
    ]);
    if (!canReadOrders && !canReadService) throw new Error("You do not have access to operational queues.");
    if(canReadOrders){const delayed=await DB.prepare(`SELECT o.id,o.order_number AS orderNumber,sp.label FROM orders o JOIN service_points sp ON sp.id=o.service_point_id AND sp.tenant_id=o.tenant_id WHERE o.tenant_id=?1 AND sp.branch_id=?2 AND o.status IN ('received','preparing') AND o.created_at<=datetime('now','-30 minutes') ORDER BY o.created_at LIMIT 20`).bind(session.tenantId,session.branchId).all<{id:string;orderNumber:number;label:string}>();await Promise.all(delayed.results.map(order=>notifyTenantSafely(DB,{tenantId:session.tenantId,branchId:session.branchId!,eventKey:`order:delay:${order.id}`,eventType:"order_delay",title:`Order #${order.orderNumber} is delayed`,body:`${order.label}: this order has been active for more than 30 minutes.`,href:"/staff/operations",roleKeys:["owner","branch_manager","restaurant_manager","hotel_manager","kitchen"]})));}
    const [orders, requests] = await Promise.all([
      canReadOrders ? DB.prepare(
        `SELECT o.id, o.order_number AS orderNumber, o.status, o.notes, o.total_paise AS totalPaise,
                o.payment_status AS paymentStatus, o.created_at AS createdAt,
                o.assigned_to_membership_id AS assignedToMembershipId, assigned_user.full_name AS assignedToName,
                sp.label AS servicePoint, sp.point_type AS pointType,
                (SELECT json_group_array(json_object('name', oi.item_name, 'quantity', oi.quantity))
                   FROM order_items oi WHERE oi.order_id = o.id AND oi.tenant_id = o.tenant_id) AS itemsJson
           FROM orders o JOIN service_points sp ON sp.id = o.service_point_id AND sp.tenant_id = o.tenant_id
           LEFT JOIN tenant_memberships assigned_membership ON assigned_membership.id = o.assigned_to_membership_id AND assigned_membership.tenant_id = o.tenant_id
           LEFT JOIN users assigned_user ON assigned_user.id = assigned_membership.user_id
          WHERE o.tenant_id = ?1 AND sp.branch_id = ?2 AND o.status IN ('received','preparing','ready')
            AND (?4 = 0 OR o.assigned_to_membership_id IS NULL OR o.assigned_to_membership_id = ?3)
          ORDER BY CASE o.status WHEN 'received' THEN 0 WHEN 'preparing' THEN 1 ELSE 2 END, o.created_at ASC LIMIT 100`,
      ).bind(session.tenantId, session.branchId, session.membershipId, session.roleKey === "kitchen" ? 1 : 0).all<{
        id: string; orderNumber: number; status: string; notes: string; totalPaise: number;
        paymentStatus: string; createdAt: string; assignedToMembershipId: string | null; assignedToName: string | null; servicePoint: string; pointType: string; itemsJson: string;
      }>() : Promise.resolve({ results: [] as Array<{
        id: string; orderNumber: number; status: string; notes: string; totalPaise: number;
        paymentStatus: string; createdAt: string; assignedToMembershipId: string | null; assignedToName: string | null; servicePoint: string; pointType: string; itemsJson: string;
      }> }),
      canReadService ? DB.prepare(
        `SELECT sr.id, sr.request_type AS requestType, sr.note, sr.status, sr.created_at AS createdAt,
                sr.assigned_to_membership_id AS assignedToMembershipId, sp.label AS servicePoint, sp.point_type AS pointType,
                u.full_name AS assignedToName
           FROM service_requests sr JOIN service_points sp ON sp.id = sr.service_point_id AND sp.tenant_id = sr.tenant_id
           LEFT JOIN tenant_memberships m ON m.id = sr.assigned_to_membership_id AND m.tenant_id = sr.tenant_id
           LEFT JOIN users u ON u.id = m.user_id
          WHERE sr.tenant_id = ?1 AND sp.branch_id = ?2 AND sr.status IN ('open','in_progress')
          ORDER BY CASE sr.status WHEN 'open' THEN 0 ELSE 1 END, sr.created_at ASC LIMIT 100`,
      ).bind(session.tenantId, session.branchId).all<{
        id: string; requestType: string; note: string; status: string; createdAt: string;
        assignedToMembershipId: string | null; servicePoint: string; pointType: string; assignedToName: string | null;
      }>() : Promise.resolve({ results: [] as Array<{
        id: string; requestType: string; note: string; status: string; createdAt: string;
        assignedToMembershipId: string | null; servicePoint: string; pointType: string; assignedToName: string | null;
      }> }),
    ]);
    const [canManageOrders, canServeOrders, canManageService] = await Promise.all([
      hasPermission(DB, session.membershipId, "orders.manage"),
      hasPermission(DB, session.membershipId, "orders.serve"),
      hasPermission(DB, session.membershipId, "service.manage"),
    ]);
    return {
      orders: orders.results.map((order) => ({ ...order, items: JSON.parse(order.itemsJson) as Array<{ name: string; quantity: number }> })),
      requests: requests.results,
      canReadOrders,
      canReadService,
      canManageOrders,
      canServeOrders,
      canManageService,
      staffName: session.fullName,
    };
  });

async function hasPermission(db: D1Database, membershipId: string, key: string) {
  const row = await db.prepare(
    `SELECT 1 AS ok FROM tenant_memberships m JOIN role_permissions rp ON rp.role_id = m.role_id
     JOIN permissions p ON p.id = rp.permission_id WHERE m.id = ?1 AND p.permission_key = ?2 AND m.status = 'active' LIMIT 1`,
  ).bind(membershipId, key).first<{ ok: number }>();
  return Boolean(row);
}

export const advanceKitchenOrder = createServerFn({ method: "POST" })
  .validator(z.object({ orderId: z.string().uuid(), nextStatus: z.enum(["preparing", "ready", "served"]) }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, session } = await operationsContext(data.nextStatus === "served" ? undefined : "orders.manage");
    if (data.nextStatus === "served") await requireStaffPermission(DB, session, "orders.serve");
    const transitions: Record<string, string> = { preparing: "received", ready: "preparing", served: "ready" };
    const previous = transitions[data.nextStatus];
    const inventoryStatements = data.nextStatus === "ready" || data.nextStatus === "served" ? await buildOrderInventoryConsumption(DB, {
      tenantId: session.tenantId, branchId: session.branchId!, orderId: data.orderId, targetStatus: data.nextStatus === "ready" ? "ready" : "served",
    }) : [];
    const results = await DB.batch([
      DB.prepare(
        `UPDATE orders SET status = ?1 WHERE id = ?2 AND tenant_id = ?3 AND status = ?4
         AND EXISTS (SELECT 1 FROM service_points sp WHERE sp.id = orders.service_point_id AND sp.tenant_id = orders.tenant_id AND sp.branch_id = ?5)
         AND (?7 = 0 OR assigned_to_membership_id IS NULL OR assigned_to_membership_id = ?6)`,
      ).bind(data.nextStatus, data.orderId, session.tenantId, previous, session.branchId, session.membershipId, session.roleKey === "kitchen" ? 1 : 0),
      DB.prepare(`INSERT INTO order_status_events(id,tenant_id,order_id,from_status,to_status,created_at)
        SELECT ?1,tenant_id,id,?2,?3,datetime('now') FROM orders o
        WHERE o.id=?4 AND o.tenant_id=?5 AND o.status=?3
          AND NOT EXISTS(SELECT 1 FROM order_status_events e WHERE e.tenant_id=o.tenant_id AND e.order_id=o.id AND e.to_status=?3)`)
        .bind(crypto.randomUUID(), previous, data.nextStatus, data.orderId, session.tenantId),
      ...inventoryStatements,
    ]);
    if ((results[0].meta?.changes ?? 0) !== 1) throw new Error("Order status changed or this order is outside your branch. Refresh the board.");
    await writeAuditLog(DB, { tenantId: session.tenantId, branchId: session.branchId, actorUserId: session.userId, action: `order.${data.nextStatus}`, entityType: "order", entityId: data.orderId });
    if(data.nextStatus==="ready"){const order=await DB.prepare("SELECT o.order_number AS orderNumber,sp.label FROM orders o JOIN service_points sp ON sp.id=o.service_point_id AND sp.tenant_id=o.tenant_id WHERE o.id=?1 AND o.tenant_id=?2 AND sp.branch_id=?3").bind(data.orderId,session.tenantId,session.branchId).first<{orderNumber:number;label:string}>();if(order)await notifyTenantSafely(DB,{tenantId:session.tenantId,branchId:session.branchId!,eventKey:`order:ready:${data.orderId}`,eventType:"order_ready",title:`Order #${order.orderNumber} is ready`,body:`${order.label}: the kitchen has marked this order ready to serve.`,href:"/staff/operations",roleKeys:["owner","branch_manager","restaurant_manager","hotel_manager","waiter","cashier"]});}
    return { updated: true, status: data.nextStatus };
  });

export const updateWaiterRequest = createServerFn({ method: "POST" })
  .validator(z.object({ requestId: z.string().uuid(), status: z.enum(["in_progress", "completed"]) }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, session } = await operationsContext("service.manage");
    const result = await DB.prepare(
      `UPDATE service_requests SET status = ?1, assigned_to_membership_id = COALESCE(assigned_to_membership_id, ?2), updated_at = datetime('now')
        WHERE id = ?3 AND tenant_id = ?4 AND status = ?5
          AND EXISTS (SELECT 1 FROM service_points sp WHERE sp.id = service_requests.service_point_id AND sp.tenant_id = service_requests.tenant_id AND sp.branch_id = ?6)
          AND (assigned_to_membership_id IS NULL OR assigned_to_membership_id = ?2 OR ?7 = 1)`,
    ).bind(data.status, session.membershipId, data.requestId, session.tenantId, data.status === "in_progress" ? "open" : "in_progress", session.branchId, ["branch_manager", "restaurant_manager", "hotel_manager"].includes(session.roleKey) ? 1 : 0).run();
    if ((result.meta?.changes ?? 0) !== 1) throw new Error("This request is already handled, assigned to another staff member, or outside your branch.");
    await writeAuditLog(DB, { tenantId: session.tenantId, branchId: session.branchId, actorUserId: session.userId, action: `service_request.${data.status}`, entityType: "service_request", entityId: data.requestId });
    return { updated: true, status: data.status };
  });

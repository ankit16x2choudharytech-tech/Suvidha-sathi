import type { D1Database } from "@cloudflare/workers-types";
import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { bindings } from "../bindings.server";
import { notifyTenantSafely } from "../notifications.server";
import { assertSameOriginHeaders, getStaffSession, requireStaffPermission, writeAuditLog } from "../auth.server";
import { resendInvoiceEmailForOrder } from "../invoice-email.server";

async function posContext(permission: string) {
  const { DB } = bindings();
  if (!DB) throw new Error("POS is not configured yet.");
  const cookie = getRequestHeader("cookie");
  const session = await getStaffSession(new Request("https://pos.invalid/", { headers: cookie ? { cookie } : {} }), DB);
  if (!session) throw new Error("Your staff session has expired. Sign in again.");
  if (!session.branchId) throw new Error("POS access requires an assigned branch.");
  await requireStaffPermission(DB, session, permission);
  return { DB, session };
}

export const getPosWorkspace = createServerFn({ method: "GET" }).handler(async () => {
  setResponseHeader("Cache-Control", "private, no-store, max-age=0");
  const { DB, session } = await posContext("payments.read");
  const [branch, shift, shiftHistory, orders, history, discountRequests, reconciliation, outstanding] = await Promise.all([
    DB.prepare("SELECT b.id, b.name, b.currency, t.name AS businessName FROM branches b JOIN tenants t ON t.id = b.tenant_id WHERE b.id = ?1 AND b.tenant_id = ?2 AND b.active = 1 LIMIT 1")
      .bind(session.branchId, session.tenantId).first<{ id: string; name: string; currency: string; businessName: string }>(),
    DB.prepare("SELECT id, opening_float_paise AS openingFloatPaise, opened_at AS openedAt FROM cashier_shifts WHERE tenant_id = ?1 AND branch_id = ?2 AND membership_id = ?3 AND status = 'open' LIMIT 1")
      .bind(session.tenantId, session.branchId, session.membershipId).first<{ id: string; openingFloatPaise: number; openedAt: string }>(),
    DB.prepare(
      `SELECT id, status, opening_float_paise AS openingFloatPaise, closing_cash_paise AS closingCashPaise,
              expected_cash_paise AS expectedCashPaise, variance_paise AS variancePaise,
              opened_at AS openedAt, closed_at AS closedAt
         FROM cashier_shifts WHERE tenant_id = ?1 AND branch_id = ?2 AND membership_id = ?3
        ORDER BY opened_at DESC LIMIT 10`,
    ).bind(session.tenantId, session.branchId, session.membershipId).all<{
      id: string; status: string; openingFloatPaise: number; closingCashPaise: number | null;
      expectedCashPaise: number | null; variancePaise: number | null; openedAt: string; closedAt: string | null;
    }>(),
    DB.prepare(
      `SELECT o.id, o.order_number AS orderNumber, o.status, o.payment_method AS paymentMethod,
              o.payment_status AS paymentStatus, o.total_paise AS totalPaise, o.subtotal_paise AS subtotalPaise, o.charges_paise AS chargesPaise, o.taxable_paise AS taxablePaise, o.tax_paise AS taxPaise, o.invoice_number AS invoiceNumber, o.billing_snapshot_json AS billingSnapshotJson, o.discount_paise AS discountPaise,
              o.discount_reason AS discountReason, o.notes, o.created_at AS createdAt,
              (SELECT status FROM invoice_email_deliveries d WHERE d.tenant_id=o.tenant_id AND d.order_id=o.id LIMIT 1) AS invoiceEmailStatus,
              (SELECT sent_at FROM invoice_email_deliveries d WHERE d.tenant_id=o.tenant_id AND d.order_id=o.id LIMIT 1) AS invoiceEmailSentAt,
              (SELECT failure_code FROM invoice_email_deliveries d WHERE d.tenant_id=o.tenant_id AND d.order_id=o.id LIMIT 1) AS invoiceEmailFailureCode,
              EXISTS (SELECT 1 FROM discount_requests dr WHERE dr.tenant_id = o.tenant_id AND dr.order_id = o.id AND dr.status = 'pending') AS hasPendingDiscount,
              sp.label AS servicePoint, sp.point_type AS pointType,
              CASE WHEN EXISTS (SELECT 1 FROM payment_transactions p WHERE p.tenant_id=o.tenant_id AND p.order_id=o.id)
                         OR EXISTS (SELECT 1 FROM manual_payment_transactions p WHERE p.tenant_id=o.tenant_id AND p.order_id=o.id)
                THEN (SELECT SUM(CASE WHEN p.transaction_type='payment' THEN p.amount_paise ELSE -p.amount_paise END)
                        FROM (SELECT tenant_id,order_id,transaction_type,amount_paise FROM payment_transactions
                              UNION ALL SELECT tenant_id,order_id,transaction_type,amount_paise FROM manual_payment_transactions) p
                       WHERE p.tenant_id=o.tenant_id AND p.order_id=o.id)
                WHEN o.payment_status='paid' THEN o.total_paise-o.discount_paise ELSE 0 END AS paidPaise,
              (SELECT json_group_array(json_object('name', oi.item_name, 'quantity', oi.quantity, 'unitPricePaise', oi.unit_price_paise))
                FROM order_items oi WHERE oi.order_id = o.id AND oi.tenant_id = o.tenant_id) AS itemsJson
         FROM orders o JOIN service_points sp ON sp.id = o.service_point_id AND sp.tenant_id = o.tenant_id
        WHERE o.tenant_id = ?1 AND sp.branch_id = ?2 AND sp.active = 1 AND o.status != 'cancelled'
        ORDER BY CASE WHEN o.payment_status = 'pending' THEN 0 ELSE 1 END, o.created_at DESC LIMIT 80`,
    ).bind(session.tenantId, session.branchId).all<{
      id: string; orderNumber: number; status: string; paymentMethod: string; paymentStatus: string; totalPaise: number; subtotalPaise: number; chargesPaise:number; taxablePaise: number; taxPaise: number; invoiceNumber: string | null; billingSnapshotJson: string;
      discountPaise: number; discountReason: string; notes: string; createdAt: string; invoiceEmailStatus: string | null; invoiceEmailSentAt: string | null; invoiceEmailFailureCode: string | null; hasPendingDiscount: number; servicePoint: string; pointType: string;
      paidPaise: number; itemsJson: string;
    }>(),
    DB.prepare(
      `SELECT p.id,p.order_id AS orderId,o.order_number AS orderNumber,p.transaction_type AS transactionType,
              p.payment_method AS paymentMethod,p.amount_paise AS amountPaise,p.reference,p.note,p.gateway_verified AS gatewayVerified,
              p.created_at AS createdAt,COALESCE(u.full_name,'Razorpay webhook') AS recordedBy,p.related_payment_id AS relatedPaymentId,
              CASE WHEN p.transaction_type='payment' AND p.gateway_verified=0 AND p.payment_method<>'online' THEN p.amount_paise-COALESCE((
                SELECT SUM(ref.amount_paise) FROM (
                  SELECT tenant_id,related_payment_id,transaction_type,amount_paise FROM payment_transactions
                  UNION ALL SELECT tenant_id,related_payment_id,transaction_type,amount_paise FROM manual_payment_transactions
                ) ref WHERE ref.related_payment_id=p.id AND ref.transaction_type='refund' AND ref.tenant_id=p.tenant_id),0) ELSE 0 END AS refundablePaise
         FROM (
           SELECT id,tenant_id,branch_id,order_id,recorded_by_membership_id,transaction_type,payment_method,amount_paise,related_payment_id,idempotency_key,reference,note,0 AS gateway_verified,created_at FROM payment_transactions
           UNION ALL
           SELECT id,tenant_id,branch_id,order_id,recorded_by_membership_id,transaction_type,payment_method,amount_paise,related_payment_id,idempotency_key,reference,note,gateway_verified,created_at FROM manual_payment_transactions
         ) p JOIN orders o ON o.id=p.order_id AND o.tenant_id=p.tenant_id
         LEFT JOIN tenant_memberships m ON m.id=p.recorded_by_membership_id AND m.tenant_id=p.tenant_id
         LEFT JOIN users u ON u.id=m.user_id
        WHERE p.tenant_id=?1 AND p.branch_id=?2 ORDER BY p.created_at DESC LIMIT 40`,
    ).bind(session.tenantId, session.branchId).all<{
      id: string; orderId: string; orderNumber: number; transactionType: string; paymentMethod: string;
      amountPaise: number; reference: string; note: string; createdAt: string; recordedBy: string; relatedPaymentId: string | null; refundablePaise: number; gatewayVerified: number;
    }>(),
    DB.prepare(
      `SELECT d.id, d.order_id AS orderId, o.order_number AS orderNumber, d.amount_paise AS amountPaise,
              d.reason, d.status, d.decision_note AS decisionNote, d.created_at AS createdAt,
              requester.full_name AS requestedBy
         FROM discount_requests d JOIN orders o ON o.id = d.order_id AND o.tenant_id = d.tenant_id
         JOIN tenant_memberships rm ON rm.id = d.requested_by_membership_id AND rm.tenant_id = d.tenant_id
         JOIN users requester ON requester.id = rm.user_id
        WHERE d.tenant_id = ?1 AND d.branch_id = ?2 AND d.status = 'pending'
        ORDER BY d.created_at ASC LIMIT 50`,
    ).bind(session.tenantId, session.branchId).all<{
      id: string; orderId: string; orderNumber: number; amountPaise: number; reason: string; status: string;
      decisionNote: string; createdAt: string; requestedBy: string;
    }>(),
    DB.prepare(`SELECT p.payment_method AS paymentMethod,
        SUM(CASE WHEN p.transaction_type='payment' THEN p.amount_paise ELSE 0 END) AS collectedPaise,
        SUM(CASE WHEN p.transaction_type='refund' THEN p.amount_paise ELSE 0 END) AS refundedPaise,
        SUM(CASE WHEN p.transaction_type='payment' THEN p.amount_paise ELSE -p.amount_paise END) AS netPaise,
        SUM(CASE WHEN p.gateway_verified=1 AND p.transaction_type='payment' THEN p.amount_paise ELSE 0 END) AS gatewayVerifiedPaise,
        COUNT(*) AS transactionCount
      FROM (SELECT tenant_id,branch_id,payment_method,transaction_type,amount_paise,0 AS gateway_verified,created_at FROM payment_transactions
            UNION ALL SELECT tenant_id,branch_id,payment_method,transaction_type,amount_paise,gateway_verified,created_at FROM manual_payment_transactions) p
      WHERE p.tenant_id=?1 AND p.branch_id=?2 AND p.created_at>=datetime('now','-30 days')
      GROUP BY p.payment_method ORDER BY p.payment_method`).bind(session.tenantId, session.branchId).all<{
        paymentMethod: string; collectedPaise: number; refundedPaise: number; netPaise: number; gatewayVerifiedPaise: number; transactionCount: number;
      }>(),
    DB.prepare(`SELECT COUNT(*) AS unpaidOrders,COALESCE(SUM(MAX(0,o.total_paise-o.discount_paise-COALESCE((SELECT SUM(CASE WHEN p.transaction_type='payment' THEN p.amount_paise ELSE -p.amount_paise END) FROM (SELECT tenant_id,order_id,transaction_type,amount_paise FROM payment_transactions UNION ALL SELECT tenant_id,order_id,transaction_type,amount_paise FROM manual_payment_transactions) p WHERE p.tenant_id=o.tenant_id AND p.order_id=o.id),0))),0) AS outstandingPaise
      FROM orders o JOIN service_points sp ON sp.id=o.service_point_id AND sp.tenant_id=o.tenant_id
      WHERE o.tenant_id=?1 AND sp.branch_id=?2 AND sp.active=1 AND o.status<>'cancelled' AND o.payment_status<>'paid'`).bind(session.tenantId, session.branchId).first<{ unpaidOrders: number; outstandingPaise: number }>(),
  ]);
  if (!branch) throw new Error("Your assigned branch is inactive or unavailable.");
  return {
    branch, shift, shiftHistory: shiftHistory.results,
    canManage: await hasPermission(DB, session.membershipId, "payments.manage"),
    canRequestDiscount: await hasPermission(DB, session.membershipId, "discount.request"),
    canApproveDiscount: await hasPermission(DB, session.membershipId, "discount.approve"),
    discountRequests: discountRequests.results,
    reconciliation: reconciliation.results,
    outstanding: outstanding ?? { unpaidOrders: 0, outstandingPaise: 0 },
    orders: orders.results.map((order) => ({
      ...order, items: JSON.parse(order.itemsJson) as Array<{ name: string; quantity: number; unitPricePaise: number }>,
      duePaise: Math.max(0, order.totalPaise - order.discountPaise - order.paidPaise),
    })),
    history: history.results,
  };
});

export const openCashierShift = createServerFn({ method: "POST" })
  .validator(z.object({ openingFloatPaise: z.number().int().min(0).max(100_000_000) }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, session } = await posContext("payments.manage");
    const id = crypto.randomUUID();
    await DB.prepare(
      `INSERT INTO cashier_shifts (id, tenant_id, branch_id, membership_id, opening_float_paise)
       SELECT ?1, ?2, ?3, ?4, ?5 WHERE EXISTS (
         SELECT 1 FROM branches b WHERE b.id = ?3 AND b.tenant_id = ?2 AND b.active = 1
       )`,
    ).bind(id, session.tenantId, session.branchId, session.membershipId, data.openingFloatPaise).run();
    const shift = await DB.prepare("SELECT id FROM cashier_shifts WHERE id = ?1 AND status = 'open'").bind(id).first<{ id: string }>();
    if (!shift) throw new Error("An open shift already exists or the branch is unavailable.");
    await writeAuditLog(DB, { tenantId: session.tenantId, branchId: session.branchId, actorUserId: session.userId, action: "pos.shift_opened", entityType: "cashier_shift", entityId: id, metadata: { openingFloatPaise: data.openingFloatPaise } });
    return { shiftId: id };
  });

export const resendInvoiceEmail = createServerFn({method:"POST"}).validator(z.object({orderId:z.string().uuid()})).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host"));
  const {DB,session}=await posContext("payments.manage");
  const branchOrder=await DB.prepare(`SELECT 1 FROM orders o JOIN service_points sp ON sp.id=o.service_point_id AND sp.tenant_id=o.tenant_id
    WHERE o.id=?1 AND o.tenant_id=?2 AND sp.branch_id=?3 LIMIT 1`)
    .bind(data.orderId,session.tenantId,session.branchId).first();
  if(!branchOrder)throw new Error("Order not found in your branch.");
  const result=await resendInvoiceEmailForOrder(DB,session.tenantId,data.orderId);
  await writeAuditLog(DB,{tenantId:session.tenantId,branchId:session.branchId,actorUserId:session.userId,action:"invoice.email_resend",entityType:"order",entityId:data.orderId,metadata:{sent:result.sent}});
  return result;
});

export const closeCashierShift = createServerFn({ method: "POST" })
  .validator(z.object({ closingCashPaise: z.number().int().min(0).max(100_000_000) }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, session } = await posContext("payments.manage");
    const shift = await DB.prepare("SELECT id, opening_float_paise AS openingFloatPaise FROM cashier_shifts WHERE tenant_id = ?1 AND branch_id = ?2 AND membership_id = ?3 AND status = 'open' LIMIT 1")
      .bind(session.tenantId, session.branchId, session.membershipId).first<{ id: string; openingFloatPaise: number }>();
    if (!shift) throw new Error("No open cashier shift was found.");
    const totals = await DB.prepare(
      `SELECT COALESCE(SUM(CASE WHEN transaction_type = 'payment' THEN amount_paise ELSE -amount_paise END), 0) AS netCashPaise
         FROM payment_transactions WHERE tenant_id = ?1 AND shift_id = ?2 AND payment_method = 'cash'`,
    ).bind(session.tenantId, shift.id).first<{ netCashPaise: number }>();
    const expected = shift.openingFloatPaise + (totals?.netCashPaise ?? 0);
    const variance = data.closingCashPaise - expected;
    const result = await DB.prepare(
      `UPDATE cashier_shifts SET closing_cash_paise = ?1, expected_cash_paise = ?2, variance_paise = ?3,
              status = 'closed', closed_at = datetime('now')
        WHERE id = ?4 AND tenant_id = ?5 AND membership_id = ?6 AND status = 'open'`,
    ).bind(data.closingCashPaise, expected, variance, shift.id, session.tenantId, session.membershipId).run();
    if ((result.meta?.changes ?? 0) !== 1) throw new Error("Shift changed. Refresh and try again.");
    await writeAuditLog(DB, { tenantId: session.tenantId, branchId: session.branchId, actorUserId: session.userId, action: "pos.shift_closed", entityType: "cashier_shift", entityId: shift.id, metadata: { expectedCashPaise: expected, closingCashPaise: data.closingCashPaise, variancePaise: variance } });
    return { expectedCashPaise: expected, variancePaise: variance };
  });

export const recordCashPayment = createServerFn({ method: "POST" })
  .validator(z.object({ orderId: z.string().uuid(), amountPaise: z.number().int().positive().max(100_000_000), idempotencyKey: z.string().uuid(), reference: z.string().trim().max(100).optional().default(""), paymentMethod: z.enum(["cash", "upi", "card", "bank_transfer", "other"]).optional().default("cash") }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, session } = await posContext("payments.manage");
    const existing = await DB.prepare("SELECT id,order_id AS orderId,branch_id AS branchId,amount_paise AS amountPaise,payment_method AS paymentMethod,reference FROM payment_transactions WHERE tenant_id=?1 AND idempotency_key=?2 UNION ALL SELECT id,order_id AS orderId,branch_id AS branchId,amount_paise AS amountPaise,payment_method AS paymentMethod,reference FROM manual_payment_transactions WHERE tenant_id=?1 AND idempotency_key=?2 LIMIT 1")
      .bind(session.tenantId, data.idempotencyKey)
      .first<{ id: string; orderId: string; branchId: string; amountPaise: number; paymentMethod: string; reference: string }>();
    if (existing) {
      if (existing.orderId !== data.orderId || existing.branchId !== session.branchId ||
          existing.amountPaise !== data.amountPaise || existing.paymentMethod !== data.paymentMethod ||
          existing.reference !== data.reference) {
        throw new Error("This payment retry key was already used for a different tender. Refresh the POS and review the ledger.");
      }
      await DB.prepare("UPDATE orders SET payment_method='pay_at_counter',payment_status=CASE WHEN total_paise-discount_paise<=COALESCE((SELECT SUM(CASE WHEN p.transaction_type='payment' THEN p.amount_paise ELSE -p.amount_paise END) FROM (SELECT tenant_id,order_id,transaction_type,amount_paise FROM payment_transactions UNION ALL SELECT tenant_id,order_id,transaction_type,amount_paise FROM manual_payment_transactions) p WHERE p.tenant_id=orders.tenant_id AND p.order_id=orders.id),0) THEN 'paid' ELSE 'pending' END WHERE id=?1 AND tenant_id=?2")
        .bind(data.orderId, session.tenantId).run();
      const paid=await DB.prepare("SELECT o.payment_status AS paymentStatus,o.order_number AS orderNumber,sp.label FROM orders o JOIN service_points sp ON sp.id=o.service_point_id AND sp.tenant_id=o.tenant_id WHERE o.id=?1 AND o.tenant_id=?2 AND sp.branch_id=?3")
        .bind(data.orderId,session.tenantId,session.branchId).first<{paymentStatus:string;orderNumber:number;label:string}>();
      if(paid?.paymentStatus==="paid")await notifyTenantSafely(DB,{tenantId:session.tenantId,branchId:session.branchId!,eventKey:"payment:confirmed:"+data.orderId,eventType:"payment_confirmation",title:"Payment confirmed · Order #"+paid.orderNumber,body:"The cashier recorded full payment for "+paid.label+".",href:"/staff/pos",roleKeys:["owner","branch_manager","restaurant_manager","hotel_manager","cashier"]});
      return { paymentId: existing.id, replayed: true };
    }
    const shift = await DB.prepare("SELECT id FROM cashier_shifts WHERE tenant_id = ?1 AND branch_id = ?2 AND membership_id = ?3 AND status = 'open' LIMIT 1")
      .bind(session.tenantId, session.branchId, session.membershipId).first<{ id: string }>();
    if (!shift) throw new Error("Open your cashier shift before recording a payment.");
    const id = crypto.randomUUID();
    const result = data.paymentMethod === "cash"
      ? await DB.prepare(`INSERT INTO payment_transactions(id,tenant_id,branch_id,order_id,shift_id,recorded_by_membership_id,transaction_type,payment_method,amount_paise,idempotency_key,reference)
          SELECT ?1,o.tenant_id,?2,o.id,?3,?4,'payment','cash',?5,?6,?7 FROM orders o
          JOIN service_points sp ON sp.id=o.service_point_id AND sp.tenant_id=o.tenant_id
          WHERE o.id=?8 AND o.tenant_id=?9 AND sp.branch_id=?2 AND sp.active=1 AND o.status<>'cancelled' AND o.payment_method='pay_at_counter'
            AND NOT EXISTS(SELECT 1 FROM payment_transactions x WHERE x.tenant_id=o.tenant_id AND x.idempotency_key=?6)
            AND NOT EXISTS(SELECT 1 FROM manual_payment_transactions x WHERE x.tenant_id=o.tenant_id AND x.idempotency_key=?6)
            AND ?5<=o.total_paise-o.discount_paise-COALESCE((SELECT SUM(CASE WHEN p.transaction_type='payment' THEN p.amount_paise ELSE -p.amount_paise END) FROM (SELECT tenant_id,order_id,transaction_type,amount_paise FROM payment_transactions UNION ALL SELECT tenant_id,order_id,transaction_type,amount_paise FROM manual_payment_transactions) p WHERE p.tenant_id=o.tenant_id AND p.order_id=o.id),0)`)
          .bind(id,session.branchId,shift.id,session.membershipId,data.amountPaise,data.idempotencyKey,data.reference,data.orderId,session.tenantId).run()
      : await DB.prepare(`INSERT INTO manual_payment_transactions(id,tenant_id,branch_id,order_id,shift_id,recorded_by_membership_id,transaction_type,payment_method,amount_paise,idempotency_key,reference)
          SELECT ?1,o.tenant_id,?2,o.id,?3,?4,'payment',?5,?6,?7,?8 FROM orders o
          JOIN service_points sp ON sp.id=o.service_point_id AND sp.tenant_id=o.tenant_id
          WHERE o.id=?9 AND o.tenant_id=?10 AND sp.branch_id=?2 AND sp.active=1 AND o.status<>'cancelled' AND o.payment_method='pay_at_counter'
            AND NOT EXISTS(SELECT 1 FROM payment_transactions x WHERE x.tenant_id=o.tenant_id AND x.idempotency_key=?7)
            AND NOT EXISTS(SELECT 1 FROM manual_payment_transactions x WHERE x.tenant_id=o.tenant_id AND x.idempotency_key=?7)
            AND ?6<=o.total_paise-o.discount_paise-COALESCE((SELECT SUM(CASE WHEN p.transaction_type='payment' THEN p.amount_paise ELSE -p.amount_paise END) FROM (SELECT tenant_id,order_id,transaction_type,amount_paise FROM payment_transactions UNION ALL SELECT tenant_id,order_id,transaction_type,amount_paise FROM manual_payment_transactions) p WHERE p.tenant_id=o.tenant_id AND p.order_id=o.id),0)`)
          .bind(id,session.branchId,shift.id,session.membershipId,data.paymentMethod,data.amountPaise,data.idempotencyKey,data.reference,data.orderId,session.tenantId).run();
    if ((result.meta?.changes ?? 0) !== 1) throw new Error("Payment could not be recorded. Check the balance, order status and duplicate submission.");
    await DB.prepare(`UPDATE orders SET payment_method='pay_at_counter',payment_status=CASE WHEN total_paise-discount_paise<=COALESCE((
      SELECT SUM(CASE WHEN p.transaction_type='payment' THEN p.amount_paise ELSE -p.amount_paise END) FROM (
        SELECT tenant_id,order_id,transaction_type,amount_paise FROM payment_transactions
        UNION ALL SELECT tenant_id,order_id,transaction_type,amount_paise FROM manual_payment_transactions
      ) p WHERE p.tenant_id=orders.tenant_id AND p.order_id=orders.id),0) THEN 'paid' ELSE 'pending' END WHERE id=?1 AND tenant_id=?2`)
      .bind(data.orderId,session.tenantId).run();
    await writeAuditLog(DB, { tenantId: session.tenantId, branchId: session.branchId, actorUserId: session.userId, action: data.paymentMethod === "cash" ? "pos.cash_payment_recorded" : "pos.manual_tender_recorded", entityType: "order", entityId: data.orderId, metadata: { amountPaise: data.amountPaise, paymentMethod: data.paymentMethod, paymentTransactionId: id } });
    const paid=await DB.prepare("SELECT o.payment_status AS paymentStatus,o.order_number AS orderNumber,sp.label FROM orders o JOIN service_points sp ON sp.id=o.service_point_id AND sp.tenant_id=o.tenant_id WHERE o.id=?1 AND o.tenant_id=?2 AND sp.branch_id=?3").bind(data.orderId,session.tenantId,session.branchId).first<{paymentStatus:string;orderNumber:number;label:string}>();
    if(paid?.paymentStatus==="paid")await notifyTenantSafely(DB,{tenantId:session.tenantId,branchId:session.branchId!,eventKey:`payment:confirmed:${data.orderId}`,eventType:"payment_confirmation",title:`Payment confirmed · Order #${paid.orderNumber}`,body:`The cashier recorded full payment for ${paid.label}.`,href:"/staff/pos",roleKeys:["owner","branch_manager","restaurant_manager","hotel_manager","cashier"]});
    return { paymentId: id };
  });

export const recordCashRefund = createServerFn({ method: "POST" })
  .validator(z.object({ paymentId: z.string().uuid(), amountPaise: z.number().int().positive().max(100_000_000), idempotencyKey: z.string().uuid(), reason: z.string().trim().min(3).max(300) }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, session } = await posContext("payments.manage");
    const existing = await DB.prepare("SELECT id,related_payment_id AS relatedPaymentId,branch_id AS branchId,amount_paise AS amountPaise,note FROM payment_transactions WHERE tenant_id=?1 AND idempotency_key=?2 AND transaction_type='refund' UNION ALL SELECT id,related_payment_id AS relatedPaymentId,branch_id AS branchId,amount_paise AS amountPaise,note FROM manual_payment_transactions WHERE tenant_id=?1 AND idempotency_key=?2 AND transaction_type='refund' LIMIT 1")
      .bind(session.tenantId, data.idempotencyKey)
      .first<{ id: string; relatedPaymentId: string; branchId: string; amountPaise: number; note: string }>();
    if (existing) {
      if (existing.relatedPaymentId !== data.paymentId || existing.branchId !== session.branchId ||
          existing.amountPaise !== data.amountPaise || existing.note !== data.reason) {
        throw new Error("This refund retry key was already used for a different refund. Refresh the POS and review the ledger.");
      }
      const refunded=await DB.prepare("SELECT order_id AS orderId FROM payment_transactions WHERE id=?1 AND tenant_id=?2 UNION ALL SELECT order_id AS orderId FROM manual_payment_transactions WHERE id=?1 AND tenant_id=?2 LIMIT 1")
        .bind(data.paymentId,session.tenantId).first<{orderId:string}>();
      if (!refunded) throw new Error("The original payment is no longer available.");
      await DB.prepare("UPDATE orders SET payment_status=CASE WHEN total_paise-discount_paise<=COALESCE((SELECT SUM(CASE WHEN p.transaction_type='payment' THEN p.amount_paise ELSE -p.amount_paise END) FROM (SELECT tenant_id,order_id,transaction_type,amount_paise FROM payment_transactions UNION ALL SELECT tenant_id,order_id,transaction_type,amount_paise FROM manual_payment_transactions) p WHERE p.tenant_id=orders.tenant_id AND p.order_id=orders.id),0) THEN 'paid' ELSE 'pending' END WHERE id=?1 AND tenant_id=?2")
        .bind(refunded.orderId,session.tenantId).run();
      return { refundId: existing.id, replayed: true };
    }
    const shift = await DB.prepare("SELECT id FROM cashier_shifts WHERE tenant_id = ?1 AND branch_id = ?2 AND membership_id = ?3 AND status = 'open' LIMIT 1")
      .bind(session.tenantId, session.branchId, session.membershipId).first<{ id: string }>();
    if (!shift) throw new Error("Open your cashier shift before recording a refund.");
    const id = crypto.randomUUID();
    const originalCash = await DB.prepare("SELECT id,order_id AS orderId,amount_paise AS amountPaise FROM payment_transactions WHERE id=?1 AND tenant_id=?2 AND branch_id=?3 AND transaction_type='payment'")
      .bind(data.paymentId,session.tenantId,session.branchId).first<{id:string;orderId:string;amountPaise:number}>();
    let result: { meta?: { changes?: number } };
    let orderId: string;
    if (originalCash) {
      orderId=originalCash.orderId;
      result=await DB.prepare(`INSERT INTO payment_transactions(id,tenant_id,branch_id,order_id,shift_id,recorded_by_membership_id,transaction_type,payment_method,amount_paise,related_payment_id,idempotency_key,note)
        SELECT ?1,?2,?3,?4,?5,?6,'refund','cash',?7,?8,?9,?10
        WHERE NOT EXISTS(SELECT 1 FROM payment_transactions x WHERE x.tenant_id=?2 AND x.idempotency_key=?9)
          AND NOT EXISTS(SELECT 1 FROM manual_payment_transactions x WHERE x.tenant_id=?2 AND x.idempotency_key=?9)
          AND ?7<=?11-COALESCE((SELECT SUM(amount_paise) FROM payment_transactions WHERE related_payment_id=?8 AND transaction_type='refund' AND tenant_id=?2),0)`)
        .bind(id,session.tenantId,session.branchId,orderId,shift.id,session.membershipId,data.amountPaise,data.paymentId,data.idempotencyKey,data.reason,originalCash.amountPaise).run();
    } else {
      const originalManual=await DB.prepare("SELECT id,order_id AS orderId,amount_paise AS amountPaise,payment_method AS paymentMethod FROM manual_payment_transactions WHERE id=?1 AND tenant_id=?2 AND branch_id=?3 AND transaction_type='payment' AND gateway_verified=0 AND payment_method<>'online'")
        .bind(data.paymentId,session.tenantId,session.branchId).first<{id:string;orderId:string;amountPaise:number;paymentMethod:string}>();
      if(!originalManual)throw new Error("Only available manually recorded tenders can be refunded here. Gateway refunds must be processed by the provider.");
      orderId=originalManual.orderId;
      result=await DB.prepare(`INSERT INTO manual_payment_transactions(id,tenant_id,branch_id,order_id,shift_id,recorded_by_membership_id,transaction_type,payment_method,amount_paise,related_payment_id,idempotency_key,note)
        SELECT ?1,?2,?3,?4,?5,?6,'refund',?7,?8,?9,?10,?11
        WHERE NOT EXISTS(SELECT 1 FROM payment_transactions x WHERE x.tenant_id=?2 AND x.idempotency_key=?10)
          AND NOT EXISTS(SELECT 1 FROM manual_payment_transactions x WHERE x.tenant_id=?2 AND x.idempotency_key=?10)
          AND ?8<=?12-COALESCE((SELECT SUM(amount_paise) FROM manual_payment_transactions WHERE related_payment_id=?9 AND transaction_type='refund' AND tenant_id=?2),0)`)
        .bind(id,session.tenantId,session.branchId,orderId,shift.id,session.membershipId,originalManual.paymentMethod,data.amountPaise,data.paymentId,data.idempotencyKey,data.reason,originalManual.amountPaise).run();
    }
    if ((result.meta?.changes ?? 0) !== 1) throw new Error("Refund could not be recorded. Check the unrefunded amount and duplicate submission.");
    const order = { orderId };
    if (order) {
      await DB.prepare(
        `UPDATE orders SET payment_status=CASE WHEN total_paise-discount_paise<=COALESCE((SELECT SUM(CASE WHEN p.transaction_type='payment' THEN p.amount_paise ELSE -p.amount_paise END) FROM (SELECT tenant_id,order_id,transaction_type,amount_paise FROM payment_transactions UNION ALL SELECT tenant_id,order_id,transaction_type,amount_paise FROM manual_payment_transactions) p WHERE p.tenant_id=orders.tenant_id AND p.order_id=orders.id),0) THEN 'paid' ELSE 'pending' END WHERE id=?1 AND tenant_id=?2`,
      ).bind(order.orderId, session.tenantId).run();
      await writeAuditLog(DB, { tenantId: session.tenantId, branchId: session.branchId, actorUserId: session.userId, action: "pos.manual_refund_recorded", entityType: "order", entityId: order.orderId, metadata: { amountPaise: data.amountPaise, reason: data.reason, refundTransactionId: id } });
    }
    return { refundId: id };
  });

async function hasPermission(db: D1Database, membershipId: string, key: string) {
  const row = await db.prepare("SELECT 1 AS allowed FROM tenant_memberships m JOIN role_permissions rp ON rp.role_id = m.role_id JOIN permissions p ON p.id = rp.permission_id WHERE m.id = ?1 AND m.status = 'active' AND p.permission_key = ?2 LIMIT 1")
    .bind(membershipId, key).first<{ allowed: number }>();
  return Boolean(row);
}


export const requestOrderDiscount = createServerFn({ method: "POST" })
  .validator(z.object({ orderId: z.string().uuid(), amountPaise: z.number().int().positive().max(100_000_000), reason: z.string().trim().min(3).max(300), idempotencyKey: z.string().uuid() }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, session } = await posContext("discount.request");
    const id = crypto.randomUUID();
    const result = await DB.prepare(
      `INSERT INTO discount_requests (id, tenant_id, branch_id, order_id, requested_by_membership_id, amount_paise, idempotency_key, reason)
       SELECT ?1, o.tenant_id, ?2, o.id, ?3, ?4, ?5, ?6 FROM orders o
        JOIN service_points sp ON sp.id = o.service_point_id AND sp.tenant_id = o.tenant_id
       WHERE o.id = ?7 AND o.tenant_id = ?8 AND sp.branch_id = ?2 AND sp.active = 1
         AND o.status != 'cancelled' AND o.payment_status = 'pending'
         AND o.discount_paise + ?4 <= o.total_paise
         AND NOT EXISTS (SELECT 1 FROM payment_transactions p WHERE p.tenant_id = o.tenant_id AND p.order_id = o.id)
         AND NOT EXISTS (SELECT 1 FROM manual_payment_transactions p WHERE p.tenant_id = o.tenant_id AND p.order_id = o.id)
         AND NOT EXISTS (SELECT 1 FROM discount_requests d WHERE d.tenant_id = o.tenant_id AND d.order_id = o.id AND d.status = 'pending')`,
     ).bind(id, session.branchId, session.membershipId, data.amountPaise, data.idempotencyKey, data.reason, data.orderId, session.tenantId).run();
    if ((result.meta?.changes ?? 0) !== 1) throw new Error("Discount request could not be created. The bill may have a payment, an existing request, or an invalid balance.");
    await writeAuditLog(DB, { tenantId: session.tenantId, branchId: session.branchId, actorUserId: session.userId, action: "pos.discount_requested", entityType: "order", entityId: data.orderId, metadata: { requestId: id, amountPaise: data.amountPaise, reason: data.reason } });
    return { requestId: id };
  });

export const decideOrderDiscount = createServerFn({ method: "POST" })
  .validator(z.object({ requestId: z.string().uuid(), decision: z.enum(["approved", "rejected"]), note: z.string().trim().max(300).optional().default("") }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, session } = await posContext("discount.approve");
    const request = await DB.prepare(
      `SELECT d.id, d.order_id AS orderId, d.amount_paise AS amountPaise, d.reason
         FROM discount_requests d JOIN orders o ON o.id = d.order_id AND o.tenant_id = d.tenant_id
         JOIN service_points sp ON sp.id = o.service_point_id AND sp.tenant_id = o.tenant_id
        WHERE d.id = ?1 AND d.tenant_id = ?2 AND d.branch_id = ?3 AND sp.branch_id = ?3
          AND d.status = 'pending' AND o.payment_status = 'pending'
          AND NOT EXISTS (SELECT 1 FROM payment_transactions p WHERE p.tenant_id = o.tenant_id AND p.order_id = o.id)
         AND NOT EXISTS (SELECT 1 FROM manual_payment_transactions p WHERE p.tenant_id = o.tenant_id AND p.order_id = o.id)
        LIMIT 1`,
    ).bind(data.requestId, session.tenantId, session.branchId).first<{ id: string; orderId: string; amountPaise: number; reason: string }>();
    if (!request) throw new Error("This request is no longer pending, is outside your branch, or its bill has already been paid.");
    const claimed = await DB.prepare(
      `UPDATE discount_requests SET status = ?1, decision_note = ?2, decided_by_membership_id = ?3, decided_at = datetime('now')
        WHERE id = ?4 AND tenant_id = ?5 AND branch_id = ?6 AND status = 'pending'`,
    ).bind(data.decision, data.note, session.membershipId, request.id, session.tenantId, session.branchId).run();
    if ((claimed.meta?.changes ?? 0) !== 1) throw new Error("Another manager already decided this request. Refresh the workspace.");
    if (data.decision === "approved") {
      const applied = await DB.prepare(
        `UPDATE orders SET discount_paise = discount_paise + ?1,
            discount_reason = CASE WHEN trim(discount_reason) = '' THEN ?2 ELSE discount_reason || '; ' || ?2 END
          WHERE id = ?3 AND tenant_id = ?4 AND total_paise >= discount_paise + ?1
            AND payment_status = 'pending'
            AND NOT EXISTS (SELECT 1 FROM payment_transactions p WHERE p.tenant_id = orders.tenant_id AND p.order_id = orders.id)
            AND EXISTS (SELECT 1 FROM discount_requests d WHERE d.id = ?5 AND d.status = 'approved'
              AND d.decided_by_membership_id = ?6 AND d.tenant_id = orders.tenant_id AND d.branch_id = ?7)`,
      ).bind(request.amountPaise, request.reason, request.orderId, session.tenantId, request.id, session.membershipId, session.branchId).run();
      if ((applied.meta?.changes ?? 0) !== 1) {
        await DB.prepare(
          `UPDATE discount_requests SET status = 'pending', decision_note = '', decided_by_membership_id = NULL, decided_at = NULL
            WHERE id = ?1 AND tenant_id = ?2 AND branch_id = ?3 AND status = 'approved' AND decided_by_membership_id = ?4`,
        ).bind(request.id, session.tenantId, session.branchId, session.membershipId).run();
        throw new Error("Discount could not be applied because the bill changed. The request has been returned to the approval queue.");
      }
    }
    await writeAuditLog(DB, { tenantId: session.tenantId, branchId: session.branchId, actorUserId: session.userId, action: `pos.discount_${data.decision}`, entityType: "order", entityId: request.orderId, metadata: { requestId: request.id, amountPaise: request.amountPaise, note: data.note } });
    return { decision: data.decision };
  });

import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { bindings } from "../bindings.server";
import { assertSameOriginHeaders, getOwnerSession, writeAuditLog } from "../auth.server";
import { DEFAULT_TAX_POLICY, parseTaxPolicy } from "../billing.rules";
import { resolveActiveQrPoint } from "../qr.server";

async function billingOwnerContext() {
  const { DB } = bindings();
  if (!DB) throw new Error("Billing settings are not configured.");
  const cookie = getRequestHeader("cookie");
  const session = await getOwnerSession(new Request("https://billing-owner.invalid/", { headers: cookie ? { cookie } : {} }), DB);
  if (!session) throw new Error("Sign in as the business owner to manage billing settings.");
  return { DB, session };
}

export const getOwnerBillingWorkspace = createServerFn({ method: "GET" }).handler(async () => {
  setResponseHeader("Cache-Control", "private, no-store, max-age=0");
  const { DB, session } = await billingOwnerContext();
  const [settings, items, invoiceStats, taxReport, gateway, gatewayPayments, gatewayRefunds, settlementRuns, settlementRows] = await Promise.all([
    DB.prepare("SELECT tax_config_json AS taxConfigJson FROM business_settings WHERE tenant_id=?1").bind(session.tenantId).first<{ taxConfigJson: string }>(),
    DB.prepare("SELECT id,name,price_paise AS pricePaise,tax_category AS taxCategory,tax_rate_basis_points AS taxRateBasisPoints,active FROM menu_items WHERE tenant_id=?1 ORDER BY active DESC,name LIMIT 500").bind(session.tenantId).all<{ id: string; name: string; pricePaise: number; taxCategory: string; taxRateBasisPoints: number | null; active: number }>(),
    DB.prepare("SELECT COUNT(*) AS count,COALESCE(SUM(total_paise),0) AS totalPaise FROM invoices WHERE tenant_id=?1").bind(session.tenantId).first<{ count: number; totalPaise: number }>(),
    DB.prepare("SELECT strftime('%Y-%m',issued_at) AS month,COUNT(*) AS invoiceCount,SUM(subtotal_paise) AS subtotalPaise,SUM(discount_paise) AS discountPaise,SUM(charges_paise) AS chargesPaise,SUM(taxable_paise) AS taxablePaise,SUM(tax_paise) AS taxPaise,SUM(total_paise) AS totalPaise FROM invoices WHERE tenant_id=?1 GROUP BY strftime('%Y-%m',issued_at) ORDER BY month DESC LIMIT 12").bind(session.tenantId).all<{ month: string; invoiceCount: number; subtotalPaise: number; discountPaise: number; chargesPaise:number; taxablePaise: number; taxPaise: number; totalPaise: number }>(),
    DB.prepare("SELECT key_id AS keyId,enabled FROM payment_gateway_accounts WHERE tenant_id=?1 AND provider='razorpay'").bind(session.tenantId).first<{keyId:string;enabled:number}>(),
    DB.prepare(`SELECT p.id,p.order_id AS orderId,p.provider_payment_id AS providerPaymentId,p.amount_paise AS amountPaise,o.order_number AS orderNumber,o.invoice_number AS invoiceNumber,
      p.amount_paise-COALESCE((SELECT SUM(x.amount_paise) FROM razorpay_refunds x WHERE x.original_transaction_id=p.id AND x.status<>'failed'),0) AS refundablePaise
      FROM manual_payment_transactions p JOIN orders o ON o.id=p.order_id AND o.tenant_id=p.tenant_id
      WHERE p.tenant_id=?1 AND p.transaction_type='payment' AND p.gateway_verified=1 AND p.provider='razorpay'
      ORDER BY p.created_at DESC LIMIT 50`).bind(session.tenantId).all<{id:string;orderId:string;providerPaymentId:string;amountPaise:number;orderNumber:number;invoiceNumber:string|null;refundablePaise:number}>(),
    DB.prepare(`SELECT r.id,r.order_id AS orderId,r.provider_payment_id AS providerPaymentId,r.provider_refund_id AS providerRefundId,r.amount_paise AS amountPaise,r.status,r.reason,r.created_at AS createdAt,o.order_number AS orderNumber
      FROM razorpay_refunds r JOIN orders o ON o.id=r.order_id AND o.tenant_id=r.tenant_id
      WHERE r.tenant_id=?1 ORDER BY r.created_at DESC LIMIT 50`).bind(session.tenantId).all<{id:string;orderId:string;providerPaymentId:string;providerRefundId:string|null;amountPaise:number;status:string;reason:string;createdAt:string;orderNumber:number}>(),
    DB.prepare(`SELECT id,report_date AS reportDate,status,item_count AS itemCount,matched_count AS matchedCount,unmatched_count AS unmatchedCount,amount_paise AS amountPaise,debit_paise AS debitPaise,credit_paise AS creditPaise,fee_paise AS feePaise,tax_paise AS taxPaise,possibly_more AS possiblyMore,created_at AS createdAt
      FROM razorpay_settlement_recon_runs WHERE tenant_id=?1 ORDER BY created_at DESC LIMIT 12`).bind(session.tenantId).all<{id:string;reportDate:string;status:string;itemCount:number;matchedCount:number;unmatchedCount:number;amountPaise:number;debitPaise:number;creditPaise:number;feePaise:number;taxPaise:number;possiblyMore:number;createdAt:string}>(),
    DB.prepare(`SELECT r.entity_id AS entityId,r.transaction_type AS transactionType,r.amount_paise AS amountPaise,r.debit_paise AS debitPaise,r.credit_paise AS creditPaise,r.fee_paise AS feePaise,r.tax_paise AS taxPaise,r.settled,r.settlement_id AS settlementId,r.settlement_utr AS settlementUtr,r.match_status AS matchStatus,r.on_hold AS onHold,r.provider_settled_at AS settledAt,o.order_number AS orderNumber
      FROM razorpay_settlement_recon_rows r LEFT JOIN orders o ON o.id=r.matched_order_id AND o.tenant_id=r.tenant_id
      WHERE r.tenant_id=?1 AND r.run_id=(SELECT id FROM razorpay_settlement_recon_runs WHERE tenant_id=?1 ORDER BY created_at DESC LIMIT 1)
      ORDER BY r.provider_settled_at DESC LIMIT 100`).bind(session.tenantId).all<{entityId:string;transactionType:string;amountPaise:number;debitPaise:number;creditPaise:number;feePaise:number;taxPaise:number;settled:number;settlementId:string|null;settlementUtr:string|null;matchStatus:string;onHold:number;settledAt:number|null;orderNumber:number|null}>(),
  ]);
  return { settings: parseTaxPolicy(settings?.taxConfigJson), items: items.results, invoiceStats: invoiceStats ?? { count: 0, totalPaise: 0 }, taxReport: taxReport.results, gateway: { configured: Boolean(gateway), enabled: gateway?.enabled === 1, keyId: gateway?.keyId ?? "", webhookPath: "/api/webhooks/razorpay" }, gatewayPayments: gatewayPayments.results, gatewayRefunds: gatewayRefunds.results, settlementRuns: settlementRuns.results, settlementRows: settlementRows.results, defaults: DEFAULT_TAX_POLICY };
});

const settingsSchema = z.object({
  enabled: z.boolean(),
  defaultRateBasisPoints: z.number().int().min(0).max(2800),
  pricesIncludeTax: z.boolean(),
  tableServiceCharge: z.object({enabled:z.boolean(),mode:z.enum(["fixed","percentage"]),value:z.number().int().min(0).max(100_000_000)}),
  roomServiceCharge: z.object({enabled:z.boolean(),mode:z.enum(["fixed","percentage"]),value:z.number().int().min(0).max(100_000_000)}),
  invoicePrefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,10}$/),
  legalName: z.string().trim().max(160),
  gstin: z.string().trim().toUpperCase().max(15).refine((value) => !value || /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(value), "Enter a valid 15-character GSTIN or leave it blank."),
  address: z.string().trim().max(500),
  stateCode: z.string().trim().regex(/^$|^\d{2}$/),
});

export const updateBillingSettings = createServerFn({ method: "POST" }).validator(settingsSchema).handler(async ({ data }) => {
  assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
  const { DB, session } = await billingOwnerContext();
  if (data.tableServiceCharge.mode === "percentage" && data.tableServiceCharge.value > 2800) throw new Error("Table service charge percentage cannot exceed 28%.");
  if (data.roomServiceCharge.mode === "percentage" && data.roomServiceCharge.value > 2800) throw new Error("Room service charge percentage cannot exceed 28%.");
  const config = { ...data };
  await DB.prepare(`INSERT INTO business_settings(id,tenant_id,tax_config_json) VALUES(?1,?2,?3)
    ON CONFLICT(tenant_id) DO UPDATE SET tax_config_json=excluded.tax_config_json,updated_at=datetime('now')`)
    .bind(crypto.randomUUID(), session.tenantId, JSON.stringify(config)).run();
  await writeAuditLog(DB, { tenantId: session.tenantId, actorUserId: session.userId, action: "billing.tax_settings_updated", entityType: "business_settings", metadata: { enabled: data.enabled, defaultRateBasisPoints: data.defaultRateBasisPoints, pricesIncludeTax: data.pricesIncludeTax, tableServiceChargeEnabled:data.tableServiceCharge.enabled,tableServiceChargeMode:data.tableServiceCharge.mode,tableServiceChargeValue:data.tableServiceCharge.value,roomServiceChargeEnabled:data.roomServiceCharge.enabled,roomServiceChargeMode:data.roomServiceCharge.mode,roomServiceChargeValue:data.roomServiceCharge.value, invoicePrefix: data.invoicePrefix, gstinConfigured: Boolean(data.gstin) } });
  return { saved: true };
});

export const updateMenuItemTax = createServerFn({ method: "POST" })
  .validator(z.object({ itemId: z.string().min(1).max(80), taxCategory: z.string().trim().min(1).max(40).regex(/^[a-zA-Z0-9_-]+$/), taxRateBasisPoints: z.number().int().min(0).max(2800).nullable() }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, session } = await billingOwnerContext();
    const result = await DB.prepare("UPDATE menu_items SET tax_category=?1,tax_rate_basis_points=?2 WHERE id=?3 AND tenant_id=?4")
      .bind(data.taxCategory.toLowerCase(), data.taxRateBasisPoints, data.itemId, session.tenantId).run();
    if ((result.meta?.changes ?? 0) !== 1) throw new Error("Menu item not found in this business.");
    await writeAuditLog(DB, { tenantId: session.tenantId, actorUserId: session.userId, action: "billing.menu_item_tax_updated", entityType: "menu_item", entityId: data.itemId, metadata: { taxCategory: data.taxCategory.toLowerCase(), taxRateBasisPoints: data.taxRateBasisPoints } });
    return { saved: true };
  });

import { decryptGatewayCredentials, encryptGatewayCredentials, getRazorpayAccount, razorpayRequest, settleRazorpayPayment, settleRazorpayRefund, hmacSha256Hex, constantTimeHexEqual } from "../razorpay.server";
import { getCustomerSession } from "../auth.server";
import { hashCustomerIdentity } from "../loyalty.rules";

export const updateRazorpaySettings = createServerFn({ method: "POST" })
  .validator(z.object({ keyId: z.string().trim().max(80).default(""), keySecret: z.string().max(200).default(""), webhookSecret: z.string().max(200).default(""), enabled: z.boolean() }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { session, DB } = await billingOwnerContext();
    const { AUTH_SECRET } = bindings();
    if (!AUTH_SECRET || AUTH_SECRET.length < 32) throw new Error("AUTH_SECRET must be configured before storing gateway credentials.");
    const existing = await DB.prepare("SELECT key_id,credentials_ciphertext FROM payment_gateway_accounts WHERE tenant_id=?1 AND provider='razorpay'").bind(session.tenantId).first<{ key_id: string; credentials_ciphertext: string }>();
    const keyId = data.keyId || existing?.key_id || "";
    if (data.enabled && !/^rzp_(test|live)_[A-Za-z0-9]+$/.test(keyId)) throw new Error("Enter a valid Razorpay Key ID (rzp_test_… or rzp_live_…).");
    if (existing && (data.keySecret || data.webhookSecret || keyId !== existing.key_id)) {
      const pending = await DB.prepare("SELECT COUNT(*) AS count FROM razorpay_payment_attempts WHERE tenant_id=?1 AND status IN ('creating','created')").bind(session.tenantId).first<{count:number}>();
      if ((pending?.count ?? 0) > 0) throw new Error("Complete or cancel pending Razorpay checkouts before rotating merchant keys or the webhook secret.");
    }
    let credentials: { keySecret: string; webhookSecret: string };
    if (data.keySecret && data.webhookSecret) credentials = { keySecret: data.keySecret, webhookSecret: data.webhookSecret };
    else if (existing && !data.keySecret && !data.webhookSecret && keyId === existing.key_id) credentials = await decryptGatewayCredentials(session.tenantId, existing.credentials_ciphertext);
    else if (!data.enabled && !existing) return { saved: true, configured: false };
    else throw new Error("For first-time setup or key rotation, enter both the Razorpay Key Secret and Webhook Secret.");
    if (credentials.keySecret.length < 12 || credentials.webhookSecret.length < 12) throw new Error("Razorpay secrets appear too short. Check the values from your Razorpay dashboard.");
    const ciphertext = await encryptGatewayCredentials(session.tenantId, credentials);
    await DB.prepare(`INSERT INTO payment_gateway_accounts(tenant_id,provider,key_id,credentials_ciphertext,enabled)
      VALUES(?1,'razorpay',?2,?3,?4) ON CONFLICT(tenant_id) DO UPDATE SET key_id=excluded.key_id,credentials_ciphertext=excluded.credentials_ciphertext,enabled=excluded.enabled,updated_at=datetime('now')`)
      .bind(session.tenantId, keyId, ciphertext, data.enabled ? 1 : 0).run();
    await writeAuditLog(DB, { tenantId: session.tenantId, actorUserId: session.userId, action: "billing.razorpay_settings_updated", entityType: "payment_gateway_account", metadata: { enabled: data.enabled, configured: true, keyMode: keyId.startsWith("rzp_live_") ? "live" : "test" } });
    return { saved: true, configured: true, enabled: data.enabled };
  });

export const createRazorpayRefund = createServerFn({ method: "POST" })
  .validator(z.object({ paymentTransactionId: z.string().uuid(), amountPaise: z.number().int().min(100).max(100_000_000), reason: z.string().trim().min(3).max(300), idempotencyKey: z.string().uuid() }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, session } = await billingOwnerContext();
    const payment = await DB.prepare(`SELECT p.id,p.branch_id,p.order_id,p.provider_payment_id,p.provider_order_id,p.amount_paise,p.gateway_verified
      FROM manual_payment_transactions p WHERE p.id=?1 AND p.tenant_id=?2 AND p.transaction_type='payment' AND p.provider='razorpay' AND p.payment_method='online'`)
      .bind(data.paymentTransactionId,session.tenantId).first<{id:string;branch_id:string;order_id:string;provider_payment_id:string;provider_order_id:string;amount_paise:number;gateway_verified:number}>();
    if (!payment || payment.gateway_verified !== 1 || !payment.provider_payment_id || !payment.provider_order_id) throw new Error("Only a server-verified Razorpay capture can be refunded through this workflow.");
    const existing = await DB.prepare("SELECT id,status,provider_refund_id,amount_paise,original_transaction_id,reason FROM razorpay_refunds WHERE tenant_id=?1 AND idempotency_key=?2")
      .bind(session.tenantId,data.idempotencyKey).first<{id:string;status:string;provider_refund_id:string|null;amount_paise:number;original_transaction_id:string;reason:string}>();
    if (existing && (existing.amount_paise !== data.amountPaise || existing.original_transaction_id !== payment.id || existing.reason !== data.reason)) throw new Error("This idempotency key was already used for a different refund request.");
    if (existing && existing.status !== "submitting") return { refundId: existing.id, status: existing.status, providerRefundId: existing.provider_refund_id, amountPaise: existing.amount_paise, duplicate: true };
    const actorMembership = await DB.prepare("SELECT id FROM tenant_memberships WHERE tenant_id=?1 AND user_id=?2 AND role_id='role.owner' AND status='active' LIMIT 1").bind(session.tenantId,session.userId).first<{id:string}>();
    if (!actorMembership) throw new Error("An active owner membership is required to issue a provider refund.");
    const refundId = existing?.id ?? crypto.randomUUID();
    const inserted = existing ? { meta: { changes: 1 } } : await DB.prepare(`INSERT INTO razorpay_refunds(id,tenant_id,branch_id,order_id,original_transaction_id,provider_payment_id,amount_paise,status,idempotency_key,reason,requested_by_user_id,requested_by_membership_id)
      SELECT ?1,?2,?3,?4,?5,?6,?7,'submitting',?8,?9,?10,?11
      WHERE ?7<=?12-COALESCE((SELECT SUM(amount_paise) FROM razorpay_refunds WHERE original_transaction_id=?5 AND status<>'failed' AND tenant_id=?2),0)
        AND NOT EXISTS(SELECT 1 FROM razorpay_refunds WHERE tenant_id=?2 AND idempotency_key=?8)`)
      .bind(refundId,session.tenantId,payment.branch_id,payment.order_id,payment.id,payment.provider_payment_id,data.amountPaise,data.idempotencyKey,data.reason,session.userId,actorMembership.id,payment.amount_paise).run();
    if ((inserted.meta?.changes ?? 0) !== 1) throw new Error("Refund exceeds the remaining captured amount, or another refund is already reserved. Refresh the billing page.");
    const account = await getRazorpayAccount(DB,session.tenantId,false);
    try {
      const response = await razorpayRequest<{id:string;payment_id:string;amount:number;status:string}>(account.keyId,account.credentials.keySecret,`/payments/${encodeURIComponent(payment.provider_payment_id)}/refund`,{
        method:"POST",headers:{"X-Refund-Idempotency":data.idempotencyKey},body:JSON.stringify({amount:data.amountPaise,receipt:refundId,notes:{suvidha_refund_id:refundId,order_id:payment.order_id,reason:data.reason}}),
      });
      if (!response.id || response.payment_id !== payment.provider_payment_id || response.amount !== data.amountPaise || !["pending","processed","failed"].includes(response.status)) throw new Error("Razorpay returned an unexpected refund response. Check the Razorpay dashboard before retrying.");
      await DB.prepare("UPDATE razorpay_refunds SET provider_refund_id=?1,status=?2,updated_at=datetime('now') WHERE id=?3 AND tenant_id=?4 AND status='submitting'")
        .bind(response.id,response.status,refundId,session.tenantId).run();
      if (response.status === "processed" || response.status === "failed") await settleRazorpayRefund(DB,refundId,response.status);
      await writeAuditLog(DB,{tenantId:session.tenantId,branchId:payment.branch_id,actorUserId:session.userId,action:"billing.razorpay_refund_submitted",entityType:"razorpay_refund",entityId:refundId,metadata:{amountPaise:data.amountPaise,status:response.status,providerRefundId:response.id}});
      return {refundId,status:response.status,providerRefundId:response.id,amountPaise:data.amountPaise,duplicate:Boolean(existing)};
    } catch (error) {
      // A network timeout can happen after the provider accepted the refund. Keep the reservation to prevent duplicate payouts.
      await writeAuditLog(DB,{tenantId:session.tenantId,branchId:payment.branch_id,actorUserId:session.userId,action:"billing.razorpay_refund_outcome_unknown",entityType:"razorpay_refund",entityId:refundId,metadata:{amountPaise:data.amountPaise}});
      const message = error instanceof Error ? `${error.message} If the request timed out, verify this refund in Razorpay before submitting another.` : "Refund outcome is unknown. Verify it in Razorpay before retrying.";
      throw new Error(message,{cause:error});
    }
  });

export const syncRazorpaySettlementRecon = createServerFn({ method: "POST" })
  .validator(z.object({ year:z.number().int().min(2020).max(2100),month:z.number().int().min(1).max(12),day:z.number().int().min(1).max(31) }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host"));
    const { DB,session } = await billingOwnerContext();
    const account = await getRazorpayAccount(DB,session.tenantId,false);
    const reportDate = `${data.year}-${String(data.month).padStart(2,"0")}-${String(data.day).padStart(2,"0")}`;
    const validDate = new Date(`${reportDate}T00:00:00.000Z`);
    if (validDate.getUTCFullYear()!==data.year || validDate.getUTCMonth()+1!==data.month || validDate.getUTCDate()!==data.day) throw new Error("Choose a valid settlement report date.");
    const runId=crypto.randomUUID();
    await DB.prepare("INSERT INTO razorpay_settlement_recon_runs(id,tenant_id,report_date,status) VALUES(?1,?2,?3,'processing')").bind(runId,session.tenantId,reportDate).run();
    try {
      const response = await razorpayRequest<{count?:number;items?:Array<{entity_id:string;type:string;amount:number;debit:number;credit:number;currency:string;fee:number;tax:number;on_hold:boolean;settled:boolean;created_at:number;settled_at:number|null;settlement_id:string|null;settlement_utr:string|null;payment_id:string|null;order_id:string|null}>}>(account.keyId,account.credentials.keySecret,`/settlements/recon/combined?year=${data.year}&month=${data.month}&day=${data.day}&count=1000&skip=0`);
      if (!Array.isArray(response.items) || response.items.length>1000) throw new Error("Razorpay returned an invalid settlement report.");
      const paymentIds=[...new Set(response.items.filter(item=>item.type==="payment").map(item=>item.entity_id))];
      const refundIds=[...new Set(response.items.filter(item=>item.type==="refund").map(item=>item.entity_id))];
      const paymentMatches=new Map<string,{order_id:string;amount_paise:number;provider_order_id:string|null}>();
      const refundMatches=new Map<string,{order_id:string;amount_paise:number}>();
      for (let i=0;i<paymentIds.length;i+=80) {
        const ids=paymentIds.slice(i,i+80),placeholders=ids.map((_,index)=>`?${index+2}`).join(",");
        const rows=await DB.prepare(`SELECT provider_payment_id,order_id,amount_paise,provider_order_id FROM manual_payment_transactions WHERE tenant_id=?1 AND provider='razorpay' AND transaction_type='payment' AND gateway_verified=1 AND provider_payment_id IN (${placeholders})`).bind(session.tenantId,...ids).all<{provider_payment_id:string;order_id:string;amount_paise:number;provider_order_id:string|null}>();
        for (const row of rows.results) paymentMatches.set(row.provider_payment_id,row);
      }
      for (let i=0;i<refundIds.length;i+=80) {
        const ids=refundIds.slice(i,i+80),placeholders=ids.map((_,index)=>`?${index+2}`).join(",");
        const rows=await DB.prepare(`SELECT provider_refund_id,order_id,amount_paise FROM razorpay_refunds WHERE tenant_id=?1 AND status='processed' AND provider_refund_id IN (${placeholders})`).bind(session.tenantId,...ids).all<{provider_refund_id:string;order_id:string;amount_paise:number}>();
        for (const row of rows.results) refundMatches.set(row.provider_refund_id,row);
      }
      let matched=0,unmatched=0,totalAmount=0,totalDebit=0,totalCredit=0,totalFee=0,totalTax=0;
      const statements: Array<{sql: string; values: unknown[]}> = [];
      for (const item of response.items) {
        if (!item.entity_id || item.entity_id.length>100 || !["payment","refund","transfer","adjustment"].includes(item.type) || !Number.isSafeInteger(item.amount) || item.amount<0 || !Number.isSafeInteger(item.debit) || item.debit<0 || !Number.isSafeInteger(item.credit) || item.credit<0 || !Number.isSafeInteger(item.fee) || item.fee<0 || !Number.isSafeInteger(item.tax) || item.tax<0 || item.currency!=="INR" || typeof item.settled!=="boolean" || typeof item.on_hold!=="boolean" || !Number.isSafeInteger(item.created_at) || (item.settled_at!==null&&!Number.isSafeInteger(item.settled_at))) throw new Error("Razorpay settlement report contains an invalid transaction row.");
        let matchStatus="unmatched",matchedOrderId:string|null=null,providerOrderId:string|null=item.order_id;
        if (item.type==="payment") {
          const payment=paymentMatches.get(item.entity_id);
          if (payment) { matchedOrderId=payment.order_id;providerOrderId=payment.provider_order_id;matchStatus=payment.amount_paise===item.amount?(item.settled?"matched":"not_settled"):"amount_mismatch"; }
        } else if (item.type==="refund") {
          const refund=refundMatches.get(item.entity_id);
          if (refund) { matchedOrderId=refund.order_id;matchStatus=refund.amount_paise===item.amount?(item.settled?"matched":"not_settled"):"amount_mismatch"; }
        }
        if (matchStatus==="matched") matched++; else unmatched++;
        totalAmount+=item.amount;totalDebit+=item.debit;totalCredit+=item.credit;totalFee+=item.fee;totalTax+=item.tax;
        statements.push({sql:`INSERT INTO razorpay_settlement_recon_rows(id,tenant_id,run_id,entity_id,transaction_type,amount_paise,debit_paise,credit_paise,currency,fee_paise,tax_paise,settled,on_hold,settlement_id,settlement_utr,payment_id,provider_order_id,provider_created_at,provider_settled_at,match_status,matched_order_id)
          VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21)`,values:[crypto.randomUUID(),session.tenantId,runId,item.entity_id,item.type,item.amount,item.debit,item.credit,item.currency,item.fee,item.tax,item.settled?1:0,item.on_hold?1:0,item.settlement_id,item.settlement_utr,item.payment_id,providerOrderId,item.created_at,item.settled_at,matchStatus,matchedOrderId]});
      }
      if (![totalAmount,totalDebit,totalCredit,totalFee,totalTax].every(Number.isSafeInteger)) throw new Error("Settlement report totals exceed safe accounting precision.");
      for (let i=0;i<statements.length;i+=50) await DB.batch(statements.slice(i,i+50).map(statement=>DB.prepare(statement.sql).bind(...statement.values)));
      await DB.prepare(`UPDATE razorpay_settlement_recon_runs SET status='completed',item_count=?1,matched_count=?2,unmatched_count=?3,amount_paise=?4,debit_paise=?5,credit_paise=?6,fee_paise=?7,tax_paise=?8,possibly_more=?9,completed_at=datetime('now') WHERE id=?10 AND tenant_id=?11`)
        .bind(response.items.length,matched,unmatched,totalAmount,totalDebit,totalCredit,totalFee,totalTax,response.items.length===1000?1:0,runId,session.tenantId).run();
      await writeAuditLog(DB,{tenantId:session.tenantId,actorUserId:session.userId,action:"billing.razorpay_settlement_reconciled",entityType:"razorpay_settlement_recon_run",entityId:runId,metadata:{reportDate,itemCount:response.items.length,matchedCount:matched,unmatchedCount:unmatched,totalCreditPaise:totalCredit,feePaise:totalFee,taxPaise:totalTax}});
      return {runId,reportDate,itemCount:response.items.length,matchedCount:matched,unmatchedCount:unmatched,totalAmountPaise:totalAmount,totalDebitPaise:totalDebit,totalCreditPaise:totalCredit,feePaise:totalFee,taxPaise:totalTax,possiblyMore:response.items.length===1000};
    } catch (error) {
      await DB.prepare("UPDATE razorpay_settlement_recon_runs SET status='failed',completed_at=datetime('now') WHERE id=?1 AND tenant_id=?2").bind(runId,session.tenantId).run();
      throw new Error(error instanceof Error?error.message:"Could not fetch Razorpay settlement report.",{cause:error});
    }
  });

const razorpayCheckoutSchema = z.object({ slug: z.string().min(2).max(80).regex(/^[a-z0-9-]+$/), qrToken: z.string().regex(/^[a-f0-9]{64}$/), orderId: z.string().uuid() });

export const createRazorpayCheckout = createServerFn({ method: "POST" }).validator(razorpayCheckoutSchema).handler(async ({ data }) => {
  assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
  const { DB, AUTH_SECRET } = bindings();
  if (!DB || !AUTH_SECRET || AUTH_SECRET.length < 32) throw new Error("Online payment is not configured.");
  const tenant = await DB.prepare("SELECT id,currency,name FROM tenants WHERE slug=?1 AND status='active'").bind(data.slug).first<{id:string;currency:string;name:string}>();
  if (!tenant) throw new Error("Business not found.");
  const resolved=await resolveActiveQrPoint(DB,data.slug,data.qrToken);const point=resolved?{id:resolved.point_id,branch_id:resolved.branch_id,tenant_id:resolved.tenant_id}:null;
  if (!point || !point.branch_id) throw new Error("Online payment requires an active branch-linked QR code.");
  const guest = await getCustomerSession(DB,getRequestHeader("cookie"),tenant.id,point.id);
  if (!guest) throw new Error("EMAIL_VERIFICATION_REQUIRED");
  const customerHash = await hashCustomerIdentity(guest.email,AUTH_SECRET);
  const order = await DB.prepare(`SELECT id,order_number,total_paise,discount_paise,payment_method,payment_status,status,customer_key_hash
    FROM orders WHERE id=?1 AND tenant_id=?2 AND service_point_id=?3`).bind(data.orderId,tenant.id,point.id).first<{id:string;order_number:number;total_paise:number;discount_paise:number;payment_method:string;payment_status:string;status:string;customer_key_hash:string|null}>();
  if (!order || order.customer_key_hash !== customerHash || order.payment_method !== "online" || order.status === "cancelled") throw new Error("This order cannot be paid from the current guest session.");
  if (order.payment_status === "paid") throw new Error("This order is already paid.");
  if (tenant.currency !== "INR") throw new Error("Razorpay checkout is currently configured for INR businesses only.");
  const amountPaise = order.total_paise - order.discount_paise;
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) throw new Error("Order payable amount is invalid.");
  const account = await getRazorpayAccount(DB,tenant.id);
  const attempt = await DB.prepare("SELECT id,provider_order_id,status,amount_paise FROM razorpay_payment_attempts WHERE tenant_id=?1 AND order_id=?2").bind(tenant.id,order.id).first<{id:string;provider_order_id:string|null;status:string;amount_paise:number}>();
  if (attempt?.provider_order_id && attempt.amount_paise === amountPaise && ["created","captured"].includes(attempt.status)) {
    return { keyId: account.keyId, razorpayOrderId: attempt.provider_order_id, amountPaise, currency: "INR", businessName: tenant.name, orderNumber: order.order_number };
  }
  if (attempt?.status === "creating") throw new Error("Payment setup is still processing. Wait a moment and try again.");
  if (!attempt) {
    const id = crypto.randomUUID();
    await DB.prepare(`INSERT INTO razorpay_payment_attempts(id,tenant_id,branch_id,order_id,receipt,amount_paise,currency,status,idempotency_key)
      VALUES(?1,?2,?3,?4,?5,?6,'INR','creating',?4)`).bind(id,tenant.id,point.branch_id,order.id,`SS${order.order_number}-${order.id.slice(0,12)}`,amountPaise).run();
  } else {
    const claimed = await DB.prepare("UPDATE razorpay_payment_attempts SET status='creating',amount_paise=?1,updated_at=datetime('now') WHERE tenant_id=?2 AND id=?3 AND status IN ('create_failed','failed')")
      .bind(amountPaise,tenant.id,attempt.id).run();
    if ((claimed.meta?.changes ?? 0) !== 1) throw new Error("Another checkout attempt is already being prepared. Wait a moment and retry.");
  }
  const receipt = `SS${order.order_number}-${order.id.slice(0,12)}`;
  try {
    const response = await razorpayRequest<{id:string;amount:number;currency:string}>(account.keyId,account.credentials.keySecret,"/orders",{
      method:"POST",body:JSON.stringify({amount:amountPaise,currency:"INR",receipt,notes:{suvidha_order_id:order.id,tenant_id:tenant.id}}),
    });
    if (!response.id || response.amount !== amountPaise || response.currency !== "INR") throw new Error("Razorpay returned an unexpected order amount.");
    await DB.prepare("UPDATE razorpay_payment_attempts SET provider_order_id=?1,status='created',updated_at=datetime('now') WHERE tenant_id=?2 AND order_id=?3 AND status='creating'")
      .bind(response.id,tenant.id,order.id).run();
    return { keyId:account.keyId,razorpayOrderId:response.id,amountPaise,currency:"INR",businessName:tenant.name,orderNumber:order.order_number };
  } catch (error) {
    await DB.prepare("UPDATE razorpay_payment_attempts SET status='create_failed',updated_at=datetime('now') WHERE tenant_id=?1 AND order_id=?2 AND status='creating'").bind(tenant.id,order.id).run();
    throw new Error(error instanceof Error ? error.message : "Could not start Razorpay checkout.",{cause:error});
  }
});

export const verifyRazorpayCheckout = createServerFn({ method: "POST" })
  .validator(razorpayCheckoutSchema.extend({ razorpayOrderId:z.string().min(5).max(80),razorpayPaymentId:z.string().min(5).max(80),razorpaySignature:z.string().regex(/^[a-f0-9]{64}$/i) }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host"));
    const { DB, AUTH_SECRET } = bindings();
    if (!DB || !AUTH_SECRET || AUTH_SECRET.length < 32) throw new Error("Payment verification is unavailable.");
    const tenant = await DB.prepare("SELECT id FROM tenants WHERE slug=?1 AND status='active'").bind(data.slug).first<{id:string}>();
    if (!tenant) throw new Error("Business not found.");
    const resolved=await resolveActiveQrPoint(DB,data.slug,data.qrToken);const point=resolved?{id:resolved.point_id}:null;
    if (!point) throw new Error("QR location is not active.");
    const guest = await getCustomerSession(DB,getRequestHeader("cookie"),tenant.id,point.id);
    if (!guest) throw new Error("EMAIL_VERIFICATION_REQUIRED");
    const customerHash = await hashCustomerIdentity(guest.email,AUTH_SECRET);
    const order = await DB.prepare("SELECT id,customer_key_hash FROM orders WHERE id=?1 AND tenant_id=?2 AND service_point_id=?3 AND payment_method='online'").bind(data.orderId,tenant.id,point.id).first<{id:string;customer_key_hash:string|null}>();
    if (!order || order.customer_key_hash !== customerHash) throw new Error("Order access denied.");
    const attempt = await DB.prepare("SELECT provider_order_id,amount_paise,currency FROM razorpay_payment_attempts WHERE tenant_id=?1 AND order_id=?2").bind(tenant.id,order.id).first<{provider_order_id:string|null;amount_paise:number;currency:string}>();
    if (!attempt?.provider_order_id || attempt.provider_order_id !== data.razorpayOrderId) throw new Error("Razorpay order does not match this invoice.");
    const account = await getRazorpayAccount(DB,tenant.id,false);
    const expected = await hmacSha256Hex(account.credentials.keySecret,`${data.razorpayOrderId}|${data.razorpayPaymentId}`);
    if (!constantTimeHexEqual(expected,data.razorpaySignature)) throw new Error("Razorpay payment signature is invalid.");
    const payment = await razorpayRequest<{id:string;order_id:string;amount:number;currency:string;status:string}>(account.keyId,account.credentials.keySecret,`/payments/${encodeURIComponent(data.razorpayPaymentId)}`);
    if (payment.id !== data.razorpayPaymentId || payment.order_id !== data.razorpayOrderId || payment.amount !== attempt.amount_paise || payment.currency !== attempt.currency) throw new Error("Razorpay payment details do not match this invoice.");
    if (payment.status === "failed") {
      await DB.batch([
        DB.prepare("UPDATE razorpay_payment_attempts SET status='failed',updated_at=datetime('now') WHERE tenant_id=?1 AND order_id=?2 AND status<>'captured'").bind(tenant.id,order.id),
        DB.prepare("UPDATE orders SET payment_status='failed' WHERE id=?1 AND tenant_id=?2 AND payment_status<>'paid'").bind(order.id,tenant.id),
      ]);
      return { verified:false, paymentStatus:"failed", message:"Razorpay reports that this attempt failed. You can retry checkout securely." };
    }
    if (payment.status !== "captured") return { verified:false, paymentStatus:payment.status, message:"Razorpay has not confirmed a captured payment yet. We will keep checking the verified webhook." };
    await settleRazorpayPayment(DB,{tenantId:tenant.id,paymentId:payment.id,orderId:order.id,amountPaise:payment.amount,currency:payment.currency,razorpayOrderId:payment.order_id});
    return { verified:true,paymentStatus:"paid",message:"Payment verified successfully." };
  });

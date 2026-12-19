import type { D1Database } from "@cloudflare/workers-types";
import { bindings } from "./bindings.server";
import { notifyTenantSafely } from "./notifications.server";

type RazorpayCredentials = { keySecret: string; webhookSecret: string };
const encoder = new TextEncoder();
function toBase64(bytes:Uint8Array):string{let binary="";for(const byte of bytes)binary+=String.fromCharCode(byte);return btoa(binary);}
import { encryptCredentials, decryptCredentials, hmacSha256Hex, constantTimeHexEqual } from "./razorpay.crypto";
export { hmacSha256Hex, constantTimeHexEqual } from "./razorpay.crypto";
export async function encryptGatewayCredentials(tenantId:string,credentials:{keySecret:string;webhookSecret:string}):Promise<string>{
  const secret=bindings().AUTH_SECRET;if(!secret)throw new Error("AUTH_SECRET is not configured.");return encryptCredentials(secret,tenantId,credentials);
}
export async function decryptGatewayCredentials(tenantId:string,ciphertext:string){
  const secret=bindings().AUTH_SECRET;if(!secret)throw new Error("AUTH_SECRET is not configured.");return decryptCredentials(secret,tenantId,ciphertext);
}

export async function razorpayRequest<T>(keyId: string, keySecret: string, path: string, init?: RequestInit): Promise<T> {
  const authorization = `Basic ${toBase64(encoder.encode(`${keyId}:${keySecret}`))}`;
  const response = await fetch(`https://api.razorpay.com/v1${path}`, {
    ...init,
    headers: { Authorization: authorization, "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = await response.json().catch(() => ({})) as { error?: { description?: string; reason?: string } } & T;
  if (!response.ok) throw new Error(body.error?.description || `Razorpay request failed (${response.status}).`);
  return body;
}

export type GatewayAccount = { key_id: string; credentials_ciphertext: string; enabled: number };
export async function getRazorpayAccount(DB: D1Database, tenantId: string, requireEnabled = true) {
  const account = await DB.prepare("SELECT key_id,credentials_ciphertext,enabled FROM payment_gateway_accounts WHERE tenant_id=?1 AND provider='razorpay'").bind(tenantId).first<GatewayAccount>();
  if (!account || (requireEnabled && account.enabled !== 1)) throw new Error("Online payment is not enabled for this business.");
  return { keyId: account.key_id, credentials: await decryptGatewayCredentials(tenantId, account.credentials_ciphertext), enabled: account.enabled === 1 };
}

export async function settleRazorpayPayment(DB: D1Database, input: { tenantId: string; paymentId: string; orderId: string; amountPaise: number; currency: string; razorpayOrderId: string; paymentMethod?: string }) {
  if (!input.paymentId || input.paymentId.length > 80 || input.amountPaise <= 0 || input.currency !== "INR") throw new Error("Razorpay payment details are invalid.");
  const attempt = await DB.prepare("SELECT id,branch_id,order_id,amount_paise,currency,status FROM razorpay_payment_attempts WHERE tenant_id=?1 AND provider_order_id=?2 AND order_id=?3")
    .bind(input.tenantId, input.razorpayOrderId, input.orderId).first<{ id: string; branch_id: string; order_id: string; amount_paise: number; currency: string; status: string }>();
  if (!attempt || attempt.amount_paise !== input.amountPaise || attempt.currency !== input.currency) throw new Error("Payment does not match the original order amount.");
  const order = await DB.prepare("SELECT total_paise,discount_paise,payment_method,payment_status,status FROM orders WHERE id=?1 AND tenant_id=?2").bind(input.orderId,input.tenantId).first<{total_paise:number;discount_paise:number;payment_method:string;payment_status:string;status:string}>();
  if (!order || order.payment_method !== "online" || order.total_paise-order.discount_paise !== input.amountPaise) throw new Error("Payment does not match an online invoice.");
  const priorPayment = await DB.prepare("SELECT tenant_id,order_id,amount_paise,provider_order_id FROM manual_payment_transactions WHERE provider='razorpay' AND provider_payment_id=?1 LIMIT 1")
    .bind(input.paymentId).first<{tenant_id:string;order_id:string;amount_paise:number;provider_order_id:string}>();
  if (priorPayment && (priorPayment.tenant_id !== input.tenantId || priorPayment.order_id !== input.orderId || priorPayment.amount_paise !== input.amountPaise || priorPayment.provider_order_id !== input.razorpayOrderId)) throw new Error("This Razorpay payment ID is already linked to a different invoice.");
  const results=await DB.batch([
    DB.prepare(`INSERT OR IGNORE INTO manual_payment_transactions(id,tenant_id,branch_id,order_id,recorded_by_membership_id,transaction_type,payment_method,amount_paise,idempotency_key,reference,note,gateway_verified,provider,provider_order_id,provider_payment_id,settled_at)
      VALUES(?1,?2,?3,?4,NULL,'payment','online',?5,?6,?7,'Razorpay server-verified capture',1,'razorpay',?8,?7,datetime('now'))`)
      .bind(crypto.randomUUID(),input.tenantId,attempt.branch_id,input.orderId,input.amountPaise,`razorpay-payment:${input.paymentId}`,input.paymentId,input.razorpayOrderId),
    DB.prepare("UPDATE razorpay_payment_attempts SET status='captured',updated_at=datetime('now') WHERE tenant_id=?1 AND id=?2 AND status<>'captured'").bind(input.tenantId,attempt.id),
    DB.prepare(`UPDATE orders SET payment_status='paid' WHERE id=?1 AND tenant_id=?2 AND payment_status<>'paid'
      AND total_paise-discount_paise<=COALESCE((SELECT SUM(CASE WHEN p.transaction_type='payment' THEN p.amount_paise ELSE -p.amount_paise END) FROM (
        SELECT tenant_id,order_id,transaction_type,amount_paise FROM payment_transactions UNION ALL
        SELECT tenant_id,order_id,transaction_type,amount_paise FROM manual_payment_transactions
      ) p WHERE p.tenant_id=orders.tenant_id AND p.order_id=orders.id),0)`).bind(input.orderId,input.tenantId),
  ]);
}

export async function settleRazorpayRefund(DB: D1Database, refundId: string, status: "pending" | "processed" | "failed") {
  const refund = await DB.prepare(`SELECT id,tenant_id,branch_id,order_id,original_transaction_id,provider_payment_id,provider_refund_id,amount_paise,status,requested_by_membership_id,reason
    FROM razorpay_refunds WHERE id=?1`).bind(refundId).first<{id:string;tenant_id:string;branch_id:string;order_id:string;original_transaction_id:string;provider_payment_id:string;provider_refund_id:string|null;amount_paise:number;status:string;requested_by_membership_id:string;reason:string}>();
  if (!refund) throw new Error("Razorpay refund request was not found.");
  if (refund.status === "processed" && status !== "processed") return;
  if (refund.status === "failed" && status !== "failed") return;
  await DB.prepare("UPDATE razorpay_refunds SET status=?1,updated_at=datetime('now') WHERE id=?2 AND tenant_id=?3 AND status<>'processed'")
    .bind(status,refund.id,refund.tenant_id).run();
  if (status !== "processed") return;
  await DB.prepare(`INSERT OR IGNORE INTO manual_payment_transactions(id,tenant_id,branch_id,order_id,recorded_by_membership_id,transaction_type,payment_method,amount_paise,related_payment_id,idempotency_key,reference,note,gateway_verified,provider,provider_order_id,settled_at)
    SELECT ?1,?2,?3,?4,?5,'refund','online',?6,?7,?8,?9,?10,0,'razorpay',p.provider_order_id,datetime('now')
    FROM manual_payment_transactions p WHERE p.id=?7 AND p.tenant_id=?2 AND p.transaction_type='payment' AND p.gateway_verified=1`)
    .bind(crypto.randomUUID(),refund.tenant_id,refund.branch_id,refund.order_id,refund.requested_by_membership_id,refund.amount_paise,refund.original_transaction_id,`razorpay-refund:${refund.id}`,refund.provider_payment_id,`Razorpay refund ${refund.provider_refund_id ?? refund.id}: ${refund.reason}`).run();
  await DB.prepare(`UPDATE orders SET payment_status=CASE WHEN total_paise-discount_paise<=COALESCE((SELECT SUM(CASE WHEN p.transaction_type='payment' THEN p.amount_paise ELSE -p.amount_paise END) FROM (SELECT tenant_id,order_id,transaction_type,amount_paise FROM payment_transactions UNION ALL SELECT tenant_id,order_id,transaction_type,amount_paise FROM manual_payment_transactions) p WHERE p.tenant_id=orders.tenant_id AND p.order_id=orders.id),0) THEN 'paid' ELSE 'pending' END WHERE id=?1 AND tenant_id=?2`)
    .bind(refund.order_id,refund.tenant_id).run();
}

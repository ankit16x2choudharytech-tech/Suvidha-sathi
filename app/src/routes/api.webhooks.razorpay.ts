import { createFileRoute } from "@tanstack/react-router";
import { bindings } from "../lib/bindings.server";
import { constantTimeHexEqual, decryptGatewayCredentials, hmacSha256Hex, settleRazorpayPayment, settleRazorpayRefund } from "../lib/razorpay.server";

type RefundRequestRow = {id:string;tenant_id:string;order_id:string;amount_paise:number;provider_payment_id:string;provider_refund_id:string|null;status:string};
type PaymentAttemptRow = {id:string;tenant_id:string;order_id:string;amount_paise:number;currency:string;credentials_ciphertext:string;provider_order_id:string};
type RazorpayPayload = {
  event?: string;
  payload?: {
    payment?: { entity?: { id?: string; order_id?: string; amount?: number; currency?: string; status?: string } };
    order?: { entity?: { id?: string } };
    refund?: { entity?: { id?: string; payment_id?: string; amount?: number; status?: string; notes?: Record<string,string> } };
  };
};

export const Route = createFileRoute("/api/webhooks/razorpay")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { DB } = bindings();
        if (!DB) return new Response("Unavailable", { status: 503 });
        const rawBody = await request.text();
        if (rawBody.length > 1_000_000) return new Response("Payload too large", { status: 413 });
        const signature = request.headers.get("x-razorpay-signature") ?? "";
        const eventId = request.headers.get("x-razorpay-event-id") ?? "";
        if (!/^[a-f0-9]{64}$/i.test(signature) || !eventId || eventId.length > 120) return new Response("Invalid webhook headers", { status: 400 });
        let payload: RazorpayPayload;
        try { payload = JSON.parse(rawBody) as RazorpayPayload; } catch { return new Response("Invalid JSON", { status: 400 }); }
        const payment = payload.payload?.payment?.entity;
        const refund = payload.payload?.refund?.entity;
        const isRefundEvent = Boolean(payload.event?.startsWith("refund."));
        let tenantId: string;
        let credentialsCiphertext: string;
        let attempt: PaymentAttemptRow | null = null;
        let refundRequest: RefundRequestRow | null = null;

        if (isRefundEvent) {
          const refundRequestId = refund?.notes?.suvidha_refund_id;
          if (!refund?.id || !refund.payment_id || !Number.isSafeInteger(refund.amount) || refund.amount! <= 0) return new Response("Invalid refund event", { status: 400 });
          refundRequest = await DB.prepare(`SELECT r.id,r.tenant_id,r.order_id,r.amount_paise,r.provider_payment_id,r.provider_refund_id,r.status
            FROM razorpay_refunds r WHERE (r.id=?1 OR r.provider_refund_id=?2) LIMIT 1`).bind(refundRequestId ?? "",refund.id).first<RefundRequestRow>();
          if (!refundRequest) return new Response("Unknown refund", { status: 404 });
          if (refundRequest.provider_payment_id !== refund.payment_id || refundRequest.amount_paise !== refund.amount) return new Response("Refund does not match request", { status: 409 });
          tenantId = refundRequest.tenant_id;
          const account = await DB.prepare("SELECT credentials_ciphertext FROM payment_gateway_accounts WHERE tenant_id=?1 AND provider='razorpay'").bind(tenantId).first<{credentials_ciphertext:string}>();
          if (!account) return new Response("Webhook configuration error", { status: 503 });
          credentialsCiphertext = account.credentials_ciphertext;
        } else {
          const razorpayOrderId = payment?.order_id ?? payload.payload?.order?.entity?.id;
          if (!razorpayOrderId || razorpayOrderId.length > 80) return new Response("Unknown payment order", { status: 404 });
          attempt = await DB.prepare(`SELECT a.id,a.tenant_id,a.order_id,a.amount_paise,a.currency,a.provider_order_id,t.credentials_ciphertext
            FROM razorpay_payment_attempts a JOIN payment_gateway_accounts t ON t.tenant_id=a.tenant_id AND t.provider='razorpay'
            WHERE a.provider_order_id=?1 LIMIT 1`).bind(razorpayOrderId).first<PaymentAttemptRow>();
          if (!attempt) return new Response("Unknown payment order", { status: 404 });
          tenantId = attempt.tenant_id;
          credentialsCiphertext = attempt.credentials_ciphertext;
        }
        let credentials: { keySecret: string; webhookSecret: string };
        try { credentials = await decryptGatewayCredentials(tenantId,credentialsCiphertext); }
        catch { return new Response("Webhook configuration error", { status: 503 }); }
        const expected = await hmacSha256Hex(credentials.webhookSecret,rawBody);
        if (!constantTimeHexEqual(expected,signature)) return new Response("Invalid signature", { status: 401 });
        const digest = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(rawBody));
        const payloadHash = Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,"0")).join("");
        try {
          if (isRefundEvent && refundRequest && refund) {
            const nextStatus = payload.event === "refund.processed" ? "processed" : payload.event === "refund.failed" ? "failed" : "pending";
            await DB.prepare("UPDATE razorpay_refunds SET provider_refund_id=COALESCE(provider_refund_id,?1),updated_at=datetime('now') WHERE id=?2 AND tenant_id=?3")
              .bind(refund.id,refundRequest.id,tenantId).run();
            await settleRazorpayRefund(DB,refundRequest.id,nextStatus);
          } else if (payload.event === "payment.captured" && payment && attempt) {
            if (!payment.id || payment.status !== "captured" || payment.order_id !== attempt.provider_order_id || payment.amount !== attempt.amount_paise || payment.currency !== attempt.currency) return new Response("Payment does not match invoice", { status: 409 });
            const razorpayOrderId = payment.order_id!;
            await settleRazorpayPayment(DB,{tenantId,paymentId:payment.id,orderId:attempt.order_id,amountPaise:payment.amount!,currency:payment.currency!,razorpayOrderId});
          } else if (payload.event === "payment.failed" && payment && attempt) {
            if (payment.id && payment.order_id) {
              const failed = await DB.prepare("UPDATE razorpay_payment_attempts SET status='failed',updated_at=datetime('now') WHERE tenant_id=?1 AND id=?2 AND status<>'captured'").bind(tenantId,attempt.id).run();
              if ((failed.meta?.changes ?? 0) > 0) await DB.prepare("UPDATE orders SET payment_status='failed' WHERE id=?1 AND tenant_id=?2 AND payment_status<>'paid'").bind(attempt.order_id,tenantId).run();
            }
          }
          await DB.prepare("INSERT OR IGNORE INTO payment_gateway_webhook_events(id,tenant_id,provider,provider_event_id,event_type,payload_sha256) VALUES(?1,?2,'razorpay',?3,?4,?5)")
            .bind(crypto.randomUUID(),tenantId,eventId,(payload.event??"unknown").slice(0,100),payloadHash).run();
          return new Response("ok",{status:200,headers:{"Cache-Control":"no-store"}});
        } catch {
          // Non-2xx prompts Razorpay to retry; payment and refund ledger writes are idempotent.
          return new Response("Webhook processing failed",{status:500});
        }
      },
    },
  },
});

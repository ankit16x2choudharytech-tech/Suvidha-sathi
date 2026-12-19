import type { D1Database } from "@cloudflare/workers-types";
import { bindings } from "./bindings.server";
import { sendTransactionalEmail } from "./email.server";
import { buildInvoiceEmail, type InvoiceEmailContent } from "./invoice-email-content";
import { generateInvoicePdf } from "./invoice-pdf.server";
import { invoiceEmailFailureState } from "./invoice-email-retry";

type InvoiceEmailRow = {
  orderId: string;
  orderNumber: number;
  createdAt: string;
  paymentMethod: string;
  status: string;
  paymentStatus: string;
  invoiceId: string;
  invoiceNumber: string;
  currency: string;
  subtotalPaise: number;
  discountPaise: number;
  chargesPaise: number;
  taxPaise: number;
  totalPaise: number;
  tableName: string;
  branchName: string;
  branchAddress: string;
  branchPhone: string;
  branchEmail: string;
  restaurantName: string;
  tenantPhone: string;
  tenantEmail: string;
  customerEmail: string;
  customerName: string | null;
  snapshotJson: string;
};

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function parseInvoiceLines(snapshotJson: string): Array<{ name: string; quantity: number; unitPricePaise: number }> {
  const snapshot = JSON.parse(snapshotJson) as {
    lines?: Array<{ name?: string; quantity?: number; unitPricePaise?: number }>;
  };
  if (!Array.isArray(snapshot.lines)) throw new Error("INVOICE_SNAPSHOT_INVALID");
  return snapshot.lines.map((line) => ({
    name: typeof line.name === "string" ? line.name : "Item",
    quantity: Number.isInteger(line.quantity) && Number(line.quantity) > 0 ? Number(line.quantity) : 1,
    unitPricePaise: Number.isSafeInteger(line.unitPricePaise) && Number(line.unitPricePaise) >= 0 ? Number(line.unitPricePaise) : 0,
  }));
}

async function loadInvoiceEmailRow(DB: D1Database, tenantId: string, orderId: string): Promise<InvoiceEmailRow | null> {
  return DB.prepare(`SELECT o.id AS orderId,o.order_number AS orderNumber,o.created_at AS createdAt,
      o.payment_method AS paymentMethod,o.status,o.payment_status AS paymentStatus,
      i.id AS invoiceId,i.invoice_number AS invoiceNumber,i.currency,i.subtotal_paise AS subtotalPaise,
      i.discount_paise AS discountPaise,i.charges_paise AS chargesPaise,i.tax_paise AS taxPaise,
      i.total_paise AS totalPaise,i.snapshot_json AS snapshotJson,
      sp.label AS tableName,b.name AS branchName,b.address AS branchAddress,b.phone AS branchPhone,
      b.email AS branchEmail,t.name AS restaurantName,t.phone AS tenantPhone,t.email AS tenantEmail,
      cp.email_normalized AS customerEmail,cp.display_name AS customerName
    FROM orders o JOIN invoices i ON i.tenant_id=o.tenant_id AND i.order_id=o.id
    JOIN service_points sp ON sp.id=o.service_point_id AND sp.tenant_id=o.tenant_id
    LEFT JOIN branches b ON b.id=sp.branch_id AND b.tenant_id=o.tenant_id
    JOIN tenants t ON t.id=o.tenant_id
    LEFT JOIN customer_profiles cp ON cp.id=o.customer_id AND cp.tenant_id=o.tenant_id
    WHERE o.id=?1 AND o.tenant_id=?2 AND o.payment_status='paid' AND o.status<> 'cancelled'
    LIMIT 1`).bind(orderId, tenantId).first<InvoiceEmailRow>();
}

async function processInvoiceEmailJob(DB: D1Database, tenantId: string, orderId: string): Promise<void> {
  const row = await loadInvoiceEmailRow(DB, tenantId, orderId);
  if (!row || !row.customerEmail) throw new Error("CUSTOMER_EMAIL_NOT_FOUND");
  const lines = parseInvoiceLines(row.snapshotJson);
  const content: InvoiceEmailContent = {
    restaurantName: row.restaurantName,
    branchName: row.branchName || "Main branch",
    branchAddress: row.branchAddress || "",
    branchPhone: row.branchPhone || row.tenantPhone || "",
    branchEmail: row.branchEmail || row.tenantEmail || "",
    customerName: row.customerName || "",
    customerEmail: row.customerEmail,
    invoiceNumber: row.invoiceNumber,
    orderId: row.orderId,
    orderNumber: row.orderNumber,
    tableName: row.tableName,
    createdAt: row.createdAt,
    currency: row.currency,
    paymentMethod: row.paymentMethod,
    subtotalPaise: row.subtotalPaise,
    discountPaise: row.discountPaise,
    chargesPaise: row.chargesPaise,
    taxPaise: row.taxPaise,
    totalPaise: Math.max(0, row.totalPaise - row.discountPaise),
    lines,
  };
  const email = buildInvoiceEmail(content);
  await DB.prepare(`INSERT INTO invoice_email_deliveries(id,tenant_id,order_id,invoice_id,recipient_email_normalized,recipient_name,subject,status,attempt_count)
    VALUES(?1,?2,?3,?4,?5,?6,?7,'sending',1)
    ON CONFLICT(tenant_id,order_id) DO UPDATE SET invoice_id=excluded.invoice_id,
      recipient_email_normalized=excluded.recipient_email_normalized,recipient_name=excluded.recipient_name,
      subject=excluded.subject,status='sending',attempt_count=attempt_count+1,failure_code=NULL,updated_at=datetime('now')`)
    .bind(crypto.randomUUID(), tenantId, orderId, row.invoiceId, row.customerEmail, row.customerName, email.subject).run();
  const pdf = generateInvoicePdf(content);
  const result = await sendTransactionalEmail({
    to: row.customerEmail,
    purpose: "invoice_email",
    subject: email.subject,
    html: email.html,
    text: email.text,
    attachments: [{ name: `${row.invoiceNumber}.pdf`, contentBase64: toBase64(pdf) }],
  });
  await DB.prepare(`UPDATE invoice_email_deliveries SET status='sent',provider_message_id=?1,sent_at=datetime('now'),
    failure_code=NULL,updated_at=datetime('now') WHERE tenant_id=?2 AND order_id=?3`)
    .bind(result.messageId, tenantId, orderId).run();
}

export async function processPendingInvoiceEmails(DB: D1Database, orderId?: string): Promise<{ processed: number; failed: number }> {
  const jobs = await DB.prepare(`SELECT id,tenant_id AS tenantId,order_id AS orderId,attempt_count AS attemptCount
    FROM invoice_email_jobs
    WHERE ((status IN ('pending','failed') AND next_attempt_at<=datetime('now'))
      OR (status='processing' AND last_attempt_at<=datetime('now','-10 minutes')))
      AND attempt_count<5
      AND (?1 IS NULL OR order_id=?1)
    ORDER BY next_attempt_at ASC LIMIT 20`)
    .bind(orderId ?? null).all<{id:string;tenantId:string;orderId:string;attemptCount:number}>();
  let processed = 0;
  let failed = 0;
  for (const job of jobs.results) {
    const claimed = await DB.prepare(`UPDATE invoice_email_jobs SET status='processing',attempt_count=attempt_count+1,
      last_attempt_at=datetime('now'),updated_at=datetime('now')
      WHERE id=?1 AND ((status IN ('pending','failed') AND next_attempt_at<=datetime('now'))
        OR (status='processing' AND last_attempt_at<=datetime('now','-10 minutes')))
        AND attempt_count<5
      RETURNING id`)
      .bind(job.id).first<{id:string}>();
    if (!claimed) continue;
    try {
      await processInvoiceEmailJob(DB, job.tenantId, job.orderId);
      await DB.prepare("UPDATE invoice_email_jobs SET status='done',error_code=NULL,updated_at=datetime('now') WHERE id=?1")
        .bind(job.id).run();
      processed += 1;
    } catch (error) {
      const failure = invoiceEmailFailureState(job.attemptCount + 1, error);
      await DB.prepare(`UPDATE invoice_email_jobs SET status=?1,error_code=?2,
        next_attempt_at=datetime('now','+5 minutes'),updated_at=datetime('now') WHERE id=?3`)
        .bind(failure.status, failure.errorCode, job.id).run();
      await DB.prepare(`UPDATE invoice_email_deliveries SET status='failed',failure_code=?1,updated_at=datetime('now')
        WHERE tenant_id=?2 AND order_id=?3`)
        .bind(failure.errorCode, job.tenantId, job.orderId).run();
      failed += 1;
    }
  }
  return { processed, failed };
}

export async function resendInvoiceEmailForOrder(DB: D1Database, tenantId: string, orderId: string): Promise<{ sent: boolean }> {
  const invoice = await DB.prepare(`SELECT 1 FROM orders o JOIN invoices i ON i.tenant_id=o.tenant_id AND i.order_id=o.id
    WHERE o.id=?1 AND o.tenant_id=?2 AND o.payment_status='paid' AND o.status<> 'cancelled' LIMIT 1`)
    .bind(orderId, tenantId).first();
  if (!invoice) throw new Error("A paid invoice was not found for this order.");
  await DB.prepare(`INSERT OR IGNORE INTO invoice_email_jobs(id,tenant_id,order_id,status,attempt_count,next_attempt_at)
    VALUES(?1,?2,?3,'pending',0,datetime('now'))`)
    .bind(crypto.randomUUID(), tenantId, orderId).run();
  await DB.prepare(`UPDATE invoice_email_jobs SET status='pending',attempt_count=0,next_attempt_at=datetime('now'),
    error_code=NULL,updated_at=datetime('now') WHERE tenant_id=?1 AND order_id=?2`)
    .bind(tenantId, orderId).run();
  await DB.prepare(`UPDATE invoice_email_deliveries SET status='pending',failure_code=NULL,updated_at=datetime('now')
    WHERE tenant_id=?1 AND order_id=?2`)
    .bind(tenantId, orderId).run();
  const result = await processPendingInvoiceEmails(DB, orderId);
  if (result.failed > 0) throw new Error("Invoice email delivery failed. Please retry.");
  return { sent: result.processed === 1 };
}

export async function processScheduledInvoiceEmails(): Promise<void> {
  const { DB } = bindings();
  if (!DB) return;
  await processPendingInvoiceEmails(DB);
}

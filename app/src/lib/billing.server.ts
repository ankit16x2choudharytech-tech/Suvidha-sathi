import type { D1Database } from "@cloudflare/workers-types";
import { formatInvoiceNumber, parseTaxPolicy, type TaxPolicy } from "./billing.rules";

export async function getTenantTaxPolicy(DB: D1Database, tenantId: string): Promise<TaxPolicy> {
  const row = await DB.prepare("SELECT tax_config_json AS taxConfigJson FROM business_settings WHERE tenant_id = ?1")
    .bind(tenantId).first<{ taxConfigJson: string }>();
  return parseTaxPolicy(row?.taxConfigJson);
}

export async function prepareInvoice(
  DB: D1Database,
  input: {
    tenantId: string;
    branchId: string | null;
    orderId: string;
    orderNumber: number;
    currency: string;
    billing: {
      subtotalPaise: number;
      discountPaise: number;
      chargesPaise: number;
      charges: Array<{kind:string;label:string;amountPaise:number;taxableBasePaise:number;taxPaise:number;rateBasisPoints:number}>;
      taxableBasePaise: number;
      taxPaise: number;
      totalPaise: number;
      amountDuePaise: number;
      lines: unknown[];
      taxBreakdown: unknown[];
    };
    policy: TaxPolicy;
  },
) {
  await DB.prepare("INSERT INTO invoice_counters(tenant_id,next_number) VALUES(?1,1) ON CONFLICT(tenant_id) DO NOTHING")
    .bind(input.tenantId).run();
  const counter = await DB.prepare("UPDATE invoice_counters SET next_number=next_number+1,updated_at=datetime('now') WHERE tenant_id=?1 RETURNING next_number-1 AS sequence")
    .bind(input.tenantId).first<{ sequence: number }>();
  if (!counter) throw new Error("Could not allocate an invoice number. Please retry.");
  const invoiceNumber = formatInvoiceNumber(input.policy.invoicePrefix, counter.sequence);
  const issuedAt = new Date().toISOString();
  const snapshot = {
    invoiceNumber,
    issuedAt,
    orderNumber: input.orderNumber,
    currency: input.currency,
    seller: {
      legalName: input.policy.legalName,
      gstin: input.policy.gstin,
      address: input.policy.address,
      stateCode: input.policy.stateCode,
    },
    pricing: {
      subtotalPaise: input.billing.subtotalPaise,
      discountPaise: input.billing.discountPaise,
      chargesPaise: input.billing.chargesPaise,
      charges: input.billing.charges,
      taxableBasePaise: input.billing.taxableBasePaise,
      taxPaise: input.billing.taxPaise,
      totalPaise: input.billing.totalPaise,
      amountDuePaise: input.billing.amountDuePaise,
      pricesIncludeTax: input.policy.pricesIncludeTax,
    },
    taxBreakdown: input.billing.taxBreakdown,
    lines: input.billing.lines,
  };
  return {
    invoiceNumber,
    snapshotJson: JSON.stringify(snapshot),
    statement: DB.prepare(`INSERT INTO invoices(id,tenant_id,branch_id,order_id,invoice_number,currency,subtotal_paise,discount_paise,charges_paise,taxable_paise,tax_paise,total_paise,snapshot_json,issued_at)
      VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)`)
      .bind(crypto.randomUUID(), input.tenantId, input.branchId, input.orderId, invoiceNumber, input.currency,
        input.billing.subtotalPaise, input.billing.discountPaise, input.billing.chargesPaise, input.billing.taxableBasePaise, input.billing.taxPaise, input.billing.totalPaise, JSON.stringify(snapshot), issuedAt),
  };
}

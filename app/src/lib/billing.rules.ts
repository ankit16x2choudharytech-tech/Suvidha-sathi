export type ChargeRule = { enabled: boolean; mode: "fixed" | "percentage"; value: number };
export type TaxPolicy = {
  enabled: boolean;
  tableServiceCharge?: ChargeRule;
  roomServiceCharge?: ChargeRule;
  defaultRateBasisPoints: number;
  pricesIncludeTax: boolean;
  invoicePrefix: string;
  legalName: string;
  gstin: string;
  address: string;
  stateCode: string;
};

export type BillingLineInput = {
  itemId: string;
  name: string;
  quantity: number;
  unitPricePaise: number;
  taxCategory?: string;
  taxRateBasisPoints?: number | null;
};

export type BillingLine = BillingLineInput & {
  lineSubtotalPaise: number;
  discountPaise: number;
  taxablePaise: number;
  taxableBasePaise: number;
  taxPaise: number;
  effectiveTaxRateBasisPoints: number;
};

const DEFAULT_CHARGE: ChargeRule = { enabled: false, mode: "fixed", value: 0 };
export const DEFAULT_TAX_POLICY: TaxPolicy = {
  enabled: false,
  tableServiceCharge: { ...DEFAULT_CHARGE },
  roomServiceCharge: { ...DEFAULT_CHARGE },
  defaultRateBasisPoints: 0,
  pricesIncludeTax: false,
  invoicePrefix: "INV",
  legalName: "",
  gstin: "",
  address: "",
  stateCode: "",
};

function parseChargeRule(value: unknown): ChargeRule {
  if (!value || typeof value !== "object") return { ...DEFAULT_CHARGE };
  const raw = value as Partial<ChargeRule>;
  const mode = raw.mode === "percentage" ? "percentage" : "fixed";
  const max = mode === "percentage" ? 2800 : 100_000_000;
  const amount = Number(raw.value ?? 0);
  return { enabled: raw.enabled === true, mode, value: Number.isSafeInteger(amount) && amount >= 0 && amount <= max ? amount : 0 };
}

export function parseTaxPolicy(value: string | null | undefined): TaxPolicy {
  try {
    const raw = JSON.parse(value || "{}") as Partial<TaxPolicy>;
    const rate = Number(raw.defaultRateBasisPoints ?? 0);
    const prefix = String(raw.invoicePrefix ?? "INV").trim().toUpperCase();
    return {
      enabled: raw.enabled === true,
      tableServiceCharge: parseChargeRule(raw.tableServiceCharge),
      roomServiceCharge: parseChargeRule(raw.roomServiceCharge),
      defaultRateBasisPoints: Number.isInteger(rate) && rate >= 0 && rate <= 2800 ? rate : 0,
      pricesIncludeTax: raw.pricesIncludeTax === true,
      invoicePrefix: /^[A-Z0-9]{1,10}$/.test(prefix) ? prefix : "INV",
      legalName: typeof raw.legalName === "string" ? raw.legalName.slice(0, 160) : "",
      gstin: typeof raw.gstin === "string" ? raw.gstin.toUpperCase().slice(0, 15) : "",
      address: typeof raw.address === "string" ? raw.address.slice(0, 500) : "",
      stateCode: typeof raw.stateCode === "string" && /^\d{2}$/.test(raw.stateCode) ? raw.stateCode : "",
    };
  } catch {
    return { ...DEFAULT_TAX_POLICY };
  }
}

export function calculateBilling(lines: BillingLineInput[], discountPaise: number, policy: TaxPolicy, chargeKind: "table" | "room" | "none" = "none") {
  const subtotalPaise = lines.reduce((sum, line) => sum + line.quantity * line.unitPricePaise, 0);
  if (!Number.isSafeInteger(subtotalPaise) || subtotalPaise < 0 || !Number.isSafeInteger(discountPaise) || discountPaise < 0 || discountPaise > subtotalPaise) {
    throw new Error("Invalid billing amounts.");
  }
  const lineSubtotals = lines.map(line => line.quantity * line.unitPricePaise);
  const allocatedDiscounts = lineSubtotals.map(value => subtotalPaise === 0 ? 0 : Math.floor(discountPaise * value / subtotalPaise));
  let remainder = discountPaise - allocatedDiscounts.reduce((sum, value) => sum + value, 0);
  const remainderOrder = lineSubtotals.map((value, index) => ({ index, fraction: subtotalPaise === 0 ? 0 : discountPaise * value / subtotalPaise - allocatedDiscounts[index] }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (const entry of remainderOrder) {
    if (remainder <= 0) break;
    if (allocatedDiscounts[entry.index] < lineSubtotals[entry.index]) { allocatedDiscounts[entry.index] += 1; remainder -= 1; }
  }
  const result: BillingLine[] = lines.map((line, index) => {
    const lineSubtotalPaise = lineSubtotals[index];
    const discountPaiseForLine = allocatedDiscounts[index];
    const taxablePaise = lineSubtotalPaise - discountPaiseForLine;
    const effectiveTaxRateBasisPoints = policy.enabled
      ? (line.taxRateBasisPoints ?? policy.defaultRateBasisPoints)
      : 0;
    if (!Number.isInteger(effectiveTaxRateBasisPoints) || effectiveTaxRateBasisPoints < 0 || effectiveTaxRateBasisPoints > 2800) {
      throw new Error("Tax rate must be between 0% and 28%.");
    }
    const taxPaise = effectiveTaxRateBasisPoints === 0 ? 0 : policy.pricesIncludeTax
      ? taxablePaise - Math.round(taxablePaise * 10000 / (10000 + effectiveTaxRateBasisPoints))
      : Math.round(taxablePaise * effectiveTaxRateBasisPoints / 10000);
    const taxableBasePaise = policy.pricesIncludeTax ? taxablePaise - taxPaise : taxablePaise;
    return { ...line, lineSubtotalPaise, discountPaise: discountPaiseForLine, taxablePaise, taxableBasePaise, taxPaise, effectiveTaxRateBasisPoints };
  });
  const chargeRule = chargeKind === "table" ? policy.tableServiceCharge ?? DEFAULT_CHARGE : chargeKind === "room" ? policy.roomServiceCharge ?? DEFAULT_CHARGE : DEFAULT_CHARGE;
  const chargeBasePaise = subtotalPaise - discountPaise;
  const chargePaise = !chargeRule.enabled ? 0 : chargeRule.mode === "fixed"
    ? chargeRule.value
    : Math.round(chargeBasePaise * chargeRule.value / 10000);
  if (!Number.isSafeInteger(chargePaise) || chargePaise < 0 || chargePaise > 100_000_000) throw new Error("Configured service charge is outside the supported amount range.");
  const chargeRate = policy.enabled ? policy.defaultRateBasisPoints : 0;
  const chargeTaxPaise = !chargePaise || !chargeRate ? 0 : policy.pricesIncludeTax
    ? chargePaise - Math.round(chargePaise * 10000 / (10000 + chargeRate))
    : Math.round(chargePaise * chargeRate / 10000);
  const menuTaxPaise = result.reduce((sum, line) => sum + line.taxPaise, 0);
  const taxPaise = menuTaxPaise + chargeTaxPaise;
  const taxableBasePaise = result.reduce((sum, line) => sum + line.taxableBasePaise, 0) + (policy.pricesIncludeTax ? chargePaise - chargeTaxPaise : chargePaise);
  const totalPaise = subtotalPaise + chargePaise + (policy.pricesIncludeTax ? 0 : taxPaise);
  const charges = chargePaise > 0 ? [{ kind: chargeKind === "room" ? "room_service_delivery" : "table_service", label: chargeKind === "room" ? "Room service / delivery charge" : "Service charge", amountPaise: chargePaise, taxableBasePaise: policy.pricesIncludeTax ? chargePaise - chargeTaxPaise : chargePaise, taxPaise: chargeTaxPaise, rateBasisPoints: chargeRate }] : [];
  const taxBreakdown = new Map<string, { category: string; rateBasisPoints: number; taxablePaise: number; taxPaise: number }>();
  for (const line of result) {
    const key = `${line.taxCategory ?? "standard"}:${line.effectiveTaxRateBasisPoints}`;
    const current = taxBreakdown.get(key) ?? { category: line.taxCategory ?? "standard", rateBasisPoints: line.effectiveTaxRateBasisPoints, taxablePaise: 0, taxPaise: 0 };
    current.taxablePaise += line.taxableBasePaise;
    current.taxPaise += line.taxPaise;
    taxBreakdown.set(key, current);
  }
  if (chargeTaxPaise > 0) {
    const key = `service_charge:${chargeRate}`;
    const current = taxBreakdown.get(key) ?? { category: "service_charge", rateBasisPoints: chargeRate, taxablePaise: 0, taxPaise: 0 };
    current.taxablePaise += policy.pricesIncludeTax ? chargePaise - chargeTaxPaise : chargePaise;
    current.taxPaise += chargeTaxPaise;
    taxBreakdown.set(key, current);
  }
  return { subtotalPaise, discountPaise, chargesPaise: chargePaise, charges, taxableBasePaise, taxPaise, totalPaise, amountDuePaise: totalPaise - discountPaise, lines: result, taxBreakdown: [...taxBreakdown.values()] };
}

export function formatInvoiceNumber(prefix: string, sequence: number) {
  if (!Number.isInteger(sequence) || sequence < 1) throw new Error("Invalid invoice sequence.");
  const safePrefix = /^[A-Z0-9]{1,10}$/.test(prefix) ? prefix : "INV";
  return `${safePrefix}-${String(sequence).padStart(6, "0")}`;
}

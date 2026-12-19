export type CouponType = "percentage" | "fixed" | "item";
export type CouponInput = { type: CouponType; value: number; itemId?: string | null };
export type CouponLine = { itemId: string; quantity: number; unitPricePaise: number };
export function calculateCouponDiscount(coupon: CouponInput, lines: CouponLine[]): number {
  const eligible = coupon.type === "item" ? lines.filter(line => line.itemId === coupon.itemId) : lines;
  const base = eligible.reduce((sum, line) => sum + line.quantity * line.unitPricePaise, 0);
  if (base <= 0) throw new Error("This coupon does not apply to items in your cart.");
  if (!Number.isSafeInteger(coupon.value) || coupon.value <= 0) throw new Error("Invalid coupon value.");
  if (coupon.type === "percentage" || coupon.type === "item") {
    if (coupon.value > 100) throw new Error("Percentage coupon cannot exceed 100%.");
    return Math.floor(base * coupon.value / 100);
  }
  return Math.min(base, coupon.value);
}
export function calculateEarnedPoints(netPaidPaise: number, rupeesPerPoint: number, minimumOrderPaise: number): number {
  if (![netPaidPaise, rupeesPerPoint, minimumOrderPaise].every(Number.isSafeInteger) || netPaidPaise < minimumOrderPaise || rupeesPerPoint < 1) return 0;
  return Math.floor(netPaidPaise / (rupeesPerPoint * 100));
}
export function normalizeCouponCode(value: string): string {
  const code = value.trim().toUpperCase();
  if (!/^[A-Z0-9_-]{3,32}$/.test(code)) throw new Error("Coupon code must contain 3–32 letters, numbers, hyphens or underscores.");
  return code;
}

export async function hashCustomerIdentity(email:string,secret:string):Promise<string>{
  if(secret.length<32)throw new Error("Customer identity protection is not configured.");
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const digest=await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(email.trim().toLowerCase()));
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
}

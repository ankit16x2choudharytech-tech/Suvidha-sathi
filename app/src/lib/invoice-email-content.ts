export type InvoiceEmailLine = {
  name: string;
  quantity: number;
  unitPricePaise: number;
};

export type InvoiceEmailContent = {
  restaurantName: string;
  branchName: string;
  branchAddress: string;
  branchPhone: string;
  branchEmail: string;
  customerName: string;
  customerEmail: string;
  invoiceNumber: string;
  orderId: string;
  orderNumber: number;
  tableName: string;
  createdAt: string;
  currency: string;
  paymentMethod: string;
  subtotalPaise: number;
  discountPaise: number;
  chargesPaise: number;
  taxPaise: number;
  totalPaise: number;
  lines: InvoiceEmailLine[];
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character] ?? character);
}

function money(paise: number, currency: string): string {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 2 }).format(paise / 100);
}

function dateTime(value: string): string {
  return new Date(`${value.replace(" ", "T")}Z`).toLocaleString("en-IN", {
    dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
  });
}

export function buildInvoiceEmail(input: InvoiceEmailContent) {
  const restaurant = escapeHtml(input.restaurantName);
  const branch = escapeHtml(input.branchName);
  const customer = escapeHtml(input.customerName || "Guest");
  const email = escapeHtml(input.customerEmail);
  const table = escapeHtml(input.tableName);
  const contactParts = [input.branchAddress, input.branchPhone, input.branchEmail].filter(Boolean).map(escapeHtml);
  const rows = input.lines.map((line) => `<tr><td>${escapeHtml(line.name)}</td><td align="center">${line.quantity}</td><td align="right">${money(line.unitPricePaise, input.currency)}</td><td align="right">${money(line.unitPricePaise * line.quantity, input.currency)}</td></tr>`).join("");
  const paymentMethod = input.paymentMethod === "pay_at_counter" ? "Cash / Pay at counter" : input.paymentMethod === "online" ? "Online payment" : input.paymentMethod.replaceAll("_", " ");
  const subject = `Your Order Invoice #${input.orderId} | Thank You for Dining with ${input.restaurantName}!`;
  const html = `<!doctype html><html><body style="margin:0;background:#f4f5f1;font-family:Arial,Helvetica,sans-serif;color:#21352d"><div style="max-width:680px;margin:0 auto;background:#fff"><div style="padding:34px 38px;background:#193c32;color:#fff"><div style="font-size:13px;letter-spacing:2px;text-transform:uppercase;opacity:.85">Suvidha Sathi</div><h1 style="margin:12px 0 8px;font-size:30px;line-height:1.2">${restaurant}</h1><p style="margin:0;font-size:14px;opacity:.9">${branch} · ${table}</p></div><div style="padding:36px 38px"><p style="margin:0 0 10px;font-size:14px">Hello ${customer},</p><h2 style="margin:0 0 12px;font-size:23px;color:#193c32">Thank you for dining with us!</h2><p style="margin:0 0 24px;font-size:14px;line-height:1.65;color:#59665f">Thank you for choosing ${restaurant}! Your payment has been successfully received. Your invoice is attached to this email. We hope you enjoyed your experience and look forward to serving you again.</p><div style="padding:18px;background:#f5f7f3;border:1px solid #dde6dc;border-radius:10px;font-size:13px;line-height:1.7"><strong>Invoice:</strong> ${escapeHtml(input.invoiceNumber)}<br><strong>Order ID:</strong> ${escapeHtml(input.orderId)}<br><strong>Order date:</strong> ${dateTime(input.createdAt)}<br><strong>Customer email:</strong> ${email}</div><h3 style="margin:28px 0 12px;font-size:16px">Order summary</h3><table width="100%" cellpadding="10" cellspacing="0" style="border-collapse:collapse;font-size:13px"><thead><tr style="background:#193c32;color:#fff"><th align="left">Item</th><th align="center">Qty</th><th align="right">Unit</th><th align="right">Total</th></tr></thead><tbody>${rows}</tbody></table><div style="margin-top:20px;padding:18px;background:#f5f7f3;border-radius:10px;font-size:13px"><div style="display:flex;justify-content:space-between;margin-bottom:8px"><span>Subtotal</span><strong>${money(input.subtotalPaise, input.currency)}</strong></div>${input.discountPaise > 0 ? `<div style=\"display:flex;justify-content:space-between;margin-bottom:8px\"><span>Discount</span><strong>-${money(input.discountPaise, input.currency)}</strong></div>` : ""}${input.chargesPaise > 0 ? `<div style=\"display:flex;justify-content:space-between;margin-bottom:8px\"><span>Service / delivery charges</span><strong>${money(input.chargesPaise, input.currency)}</strong></div>` : ""}${input.taxPaise > 0 ? `<div style=\"display:flex;justify-content:space-between;margin-bottom:8px\"><span>Tax / GST</span><strong>${money(input.taxPaise, input.currency)}</strong></div>` : ""}<div style="display:flex;justify-content:space-between;padding-top:12px;border-top:1px solid #d9e1d7;font-size:16px"><span>Final amount</span><strong>${money(input.totalPaise, input.currency)}</strong></div><p style="margin:12px 0 0;color:#59665f">Payment method: ${escapeHtml(paymentMethod)} · Status: <strong style="color:#3f7651">PAID</strong></p></div></div><div style="padding:24px 38px;background:#eef1ec;text-align:center;font-size:12px;line-height:1.7;color:#59665f"><strong>${restaurant}</strong><br>${contactParts.join(" · ") || "Thank you for visiting."}<br><span>We appreciate your visit and look forward to serving you again.</span></div></div></body></html>`;
  const text = `Hello ${input.customerName || "Guest"},\n\nThank you for choosing ${input.restaurantName}! Your payment has been successfully received. Your invoice is attached.\n\nInvoice: ${input.invoiceNumber}\nOrder ID: ${input.orderId}\nOrder date: ${dateTime(input.createdAt)}\nRestaurant: ${input.restaurantName}\nBranch: ${input.branchName}\nTable: ${input.tableName}\nCustomer email: ${input.customerEmail}\n\nOrder summary:\n${input.lines.map((line) => `${line.quantity} x ${line.name} - ${money(line.unitPricePaise * line.quantity, input.currency)}`).join("\n")}\n\nSubtotal: ${money(input.subtotalPaise, input.currency)}\nDiscount: ${money(input.discountPaise, input.currency)}\nTax/GST: ${money(input.taxPaise, input.currency)}\nFinal amount: ${money(input.totalPaise, input.currency)}\nPayment method: ${paymentMethod}\nPayment status: PAID\n\nThank you for dining with us. We look forward to serving you again.\n${contactParts.join(" · ")}`;
  return { subject, html, text };
}

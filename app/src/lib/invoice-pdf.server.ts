import type { InvoiceEmailContent } from "./invoice-email-content";

function pdfText(value: string): string {
  return value.normalize("NFKD").replace(/[^\x20-\x7E]/g, "").replace(/([\\()])/g, "\\$1");
}

function money(paise: number, currency: string): string {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 2 }).format(paise / 100);
}

function dateTime(value: string): string {
  return new Date(`${value.replace(" ", "T")}Z`).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
}

function pdfStream(lines: string[]): string {
  const commands = ["BT", "/F1 10 Tf", "50 800 Td"];
  for (let index = 0; index < lines.length; index += 1) {
    if (index > 0) commands.push("0 -18 Td");
    commands.push(`(${pdfText(lines[index])}) Tj`);
  }
  commands.push("ET");
  return commands.join("\n");
}

export function generateInvoicePdf(input: InvoiceEmailContent): Uint8Array {
  const lines = [
    input.restaurantName,
    input.branchName,
    `Invoice ${input.invoiceNumber}`,
    `Order ID ${input.orderId}`,
    `Order date ${dateTime(input.createdAt)}`,
    `Table ${input.tableName}`,
    `Customer ${input.customerEmail}`,
    "",
    "ITEM                                      QTY       UNIT       TOTAL",
    "----------------------------------------------------------------",
    ...input.lines.map((line) => `${line.name.slice(0, 34).padEnd(34)} ${String(line.quantity).padStart(3)} ${money(line.unitPricePaise, input.currency).padStart(12)} ${money(line.unitPricePaise * line.quantity, input.currency).padStart(12)}`),
    "----------------------------------------------------------------",
    `Subtotal: ${money(input.subtotalPaise, input.currency)}`,
    `Discount: ${money(input.discountPaise, input.currency)}`,
    `Service / delivery charges: ${money(input.chargesPaise, input.currency)}`,
    `Tax / GST: ${money(input.taxPaise, input.currency)}`,
    `Final amount: ${money(input.totalPaise, input.currency)}`,
    `Payment method: ${input.paymentMethod === "pay_at_counter" ? "Cash / Pay at counter" : input.paymentMethod}`,
    "Payment status: PAID",
    "",
    "Thank you for dining with us.",
    [input.branchAddress, input.branchPhone, input.branchEmail].filter(Boolean).join(" · "),
  ];
  const pageLines = 38;
  const pages = Array.from({ length: Math.ceil(lines.length / pageLines) }, (_, pageIndex) => lines.slice(pageIndex * pageLines, (pageIndex + 1) * pageLines));
  const objects: string[] = ["", "<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [" + pages.map((_, index) => `${4 + index * 2} 0 R`).join(" ") + "] /Count " + pages.length + " >>", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  pages.forEach((page, index) => {
    const content = pdfStream(page);
    const pageId = 4 + index * 2;
    const contentId = pageId + 1;
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`;
    objects[contentId] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (let index = 1; index < objects.length; index += 1) {
    offsets[index] = pdf.length;
    pdf += `${index} 0 obj\n${objects[index]}\nendobj\n`;
  }
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let index = 1; index < objects.length; index += 1) pdf += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

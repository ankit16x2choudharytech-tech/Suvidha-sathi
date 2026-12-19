import { describe, expect, test } from "bun:test";
import { buildInvoiceEmail, type InvoiceEmailContent } from "../src/lib/invoice-email-content";
import { generateInvoicePdf } from "../src/lib/invoice-pdf.server";
import { invoiceEmailFailureState } from "../src/lib/invoice-email-retry";

const invoice: InvoiceEmailContent = {
  restaurantName: "Test Restaurant",
  branchName: "Main Branch",
  branchAddress: "12 Market Road",
  branchPhone: "+91 99999 99999",
  branchEmail: "hello@test.local",
  customerName: "Aditi",
  customerEmail: "aditi@example.test",
  invoiceNumber: "INV-000001",
  orderId: "11111111-1111-4111-8111-111111111111",
  orderNumber: 1,
  tableName: "Table 08",
  createdAt: "2026-12-14 10:30:00",
  currency: "INR",
  paymentMethod: "online",
  subtotalPaise: 10000,
  discountPaise: 1000,
  chargesPaise: 500,
  taxPaise: 900,
  totalPaise: 10400,
  lines: [{ name: "Paneer Tikka", quantity: 2, unitPricePaise: 5000 }],
};

describe("invoice email content", () => {
  test("builds personalized HTML and text with verified payment totals", () => {
    const email = buildInvoiceEmail(invoice);
    expect(email.subject).toContain("Test Restaurant");
    expect(email.html).toContain("Hello Aditi");
    expect(email.html).toContain("PAID");
    expect(email.text).toContain("Final amount: ₹104.00");
    expect(email.text).toContain("2 x Paneer Tikka");
  });

  test("generates a printable PDF containing invoice and verified amount", () => {
    const pdf = generateInvoicePdf(invoice);
    const text = new TextDecoder().decode(pdf);
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text).toContain("Invoice INV-000001");
    expect(text).toContain("Final amount:");
    expect(text).toContain("104.00");
  });

  test("email failure retries until the fifth attempt then becomes terminal", () => {
    expect(invoiceEmailFailureState(1, new Error("PROVIDER_HTTP_503")).status).toBe("pending");
    expect(invoiceEmailFailureState(5, new Error("PROVIDER_HTTP_503"))).toEqual({
      status: "failed",
      errorCode: "PROVIDER_HTTP_503",
    });
  });
});

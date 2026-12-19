import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { calculateBilling, formatInvoiceNumber, parseTaxPolicy } from "../src/lib/billing.rules";

function billingDb(stopBefore?: string) {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  const dir = new URL("../migrations/", import.meta.url).pathname;
  const tenantId = randomUUID(), branchId = randomUUID(), ownerId = randomUUID();
  for (const file of readdirSync(dir).filter(file => file.endsWith(".sql")).sort()) {
    if (file === stopBefore) break;
    if (file === "0009_staff_access.sql") {
      db.query("INSERT INTO tenants(id,slug,name,kind,email,currency) VALUES(?,?,?,'restaurant',?,'INR')").run(tenantId, `billing-${tenantId}`, "Billing Test", "billing@test.local");
      db.query("INSERT INTO branches(id,tenant_id,slug,name,timezone) VALUES(?,?,'main','Main','Asia/Kolkata')").run(branchId, tenantId);
      db.query("INSERT INTO users(id,email,email_normalized,full_name,password_hash,email_verified_at,status) VALUES(?,?,?,'Owner','$argon2id$test',datetime('now'),'active')").run(ownerId, "billing@test.local", "billing@test.local");
    }
    const sql = readFileSync(join(dir, file), "utf8");
    if (sql.split(/\r?\n/).some(line => line.trim() && !line.trim().startsWith("--"))) db.exec(sql);
  }
  return { db, tenantId, branchId, ownerId };
}

test("tax policy safely defaults to disabled and ignores malformed rates", () => {
  expect(parseTaxPolicy("{}").enabled).toBe(false);
  expect(parseTaxPolicy("not-json").defaultRateBasisPoints).toBe(0);
  expect(parseTaxPolicy(JSON.stringify({ enabled: true, defaultRateBasisPoints: 5000 })).defaultRateBasisPoints).toBe(0);
});

test("exclusive tax is calculated after proportional discounts and added to payable total", () => {
  const result = calculateBilling([
    { itemId: "a", name: "A", quantity: 1, unitPricePaise: 10000, taxCategory: "food", taxRateBasisPoints: 500 },
    { itemId: "b", name: "B", quantity: 1, unitPricePaise: 10000, taxCategory: "beverage", taxRateBasisPoints: 1200 },
  ], 2000, { enabled: true, defaultRateBasisPoints: 0, pricesIncludeTax: false, invoicePrefix: "INV", legalName: "", gstin: "", address: "", stateCode: "" });
  expect(result.subtotalPaise).toBe(20000);
  expect(result.discountPaise).toBe(2000);
  expect(result.taxPaise).toBe(1530);
  expect(result.totalPaise).toBe(21530);
  expect(result.amountDuePaise).toBe(19530);
});

test("inclusive tax is extracted from listed prices rather than added twice", () => {
  const result = calculateBilling([{ itemId: "a", name: "A", quantity: 1, unitPricePaise: 10500, taxCategory: "food", taxRateBasisPoints: 500 }], 0,
    { enabled: true, defaultRateBasisPoints: 0, pricesIncludeTax: true, invoicePrefix: "INV", legalName: "", gstin: "", address: "", stateCode: "" });
  expect(result.taxPaise).toBe(500);
  expect(result.taxBreakdown[0]?.taxablePaise).toBe(10000);
  expect(result.totalPaise).toBe(10500);
  expect(result.amountDuePaise).toBe(10500);
});

test("item-level zero rate overrides the business default and discount cannot exceed subtotal", () => {
  const result = calculateBilling([{ itemId: "a", name: "A", quantity: 2, unitPricePaise: 5000, taxCategory: "exempt", taxRateBasisPoints: 0 }], 1000,
    { enabled: true, defaultRateBasisPoints: 1800, pricesIncludeTax: false, invoicePrefix: "INV", legalName: "", gstin: "", address: "", stateCode: "" });
  expect(result.taxPaise).toBe(0);
  expect(result.amountDuePaise).toBe(9000);
  expect(() => calculateBilling([], 1, { enabled: false, defaultRateBasisPoints: 0, pricesIncludeTax: false, invoicePrefix: "INV", legalName: "", gstin: "", address: "", stateCode: "" })).toThrow();
});

test("invoice number formatting is stable and validates sequence", () => {
  expect(formatInvoiceNumber("SS", 42)).toBe("SS-000042");
  expect(() => formatInvoiceNumber("SS", 0)).toThrow();
});

test("migration creates independent invoice records with immutable snapshots and tenant-scoped numbering", () => {
  const { db, tenantId, branchId } = billingDb();
  try {
    const pointId = randomUUID(), itemId = randomUUID(), orderId = randomUUID();
    db.query("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type) VALUES(?,?,?,'T01','Table 1','table')").run(pointId, tenantId, branchId);
    db.query("INSERT INTO menu_items(id,tenant_id,name,price_paise) VALUES(?,?, 'Tea',10000)").run(itemId, tenantId);
    db.query("INSERT INTO orders(id,tenant_id,service_point_id,order_number,total_paise,subtotal_paise,charges_paise,tax_paise,invoice_number,billing_snapshot_json) VALUES(?,?,?,1,11550,10000,1000,550,'INV-000001','{}')").run(orderId, tenantId, pointId);
    db.query("INSERT INTO invoices(id,tenant_id,branch_id,order_id,invoice_number,currency,subtotal_paise,discount_paise,charges_paise,taxable_paise,tax_paise,total_paise,snapshot_json) VALUES(?,?,?,?,?,'INR',10000,0,1000,11000,550,11550,'{\"test\":true}')").run(randomUUID(), tenantId, branchId, orderId, "INV-000001");
    expect(db.query("SELECT invoice_number FROM invoices WHERE order_id=?").get(orderId)).toEqual({ invoice_number: "INV-000001" });
    expect(() => db.query("UPDATE orders SET tax_paise=0 WHERE id=?").run(orderId)).toThrow();
    expect(() => db.query("UPDATE orders SET charges_paise=0 WHERE id=?").run(orderId)).toThrow();
    expect(db.query("SELECT COUNT(*) AS invoiceCount,SUM(charges_paise) AS chargesPaise,SUM(taxable_paise) AS taxablePaise,SUM(tax_paise) AS taxPaise FROM invoices WHERE tenant_id=?").get(tenantId)).toEqual({ invoiceCount: 1, chargesPaise: 1000, taxablePaise: 11000, taxPaise: 550 });
    expect(() => db.query("UPDATE invoices SET snapshot_json='{}' WHERE order_id=?").run(orderId)).toThrow();
    expect(() => db.query("DELETE FROM invoices WHERE order_id=?").run(orderId)).toThrow();
    expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
  } finally { db.close(); }
});


test("loyalty accrual excludes tax after billing starts storing tax-inclusive totals", () => {
  const { db, tenantId, branchId } = billingDb();
  try {
    const pointId = randomUUID(), orderId = randomUUID();
    db.query("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type) VALUES(?,?,?,'TAX','Tax table','table')").run(pointId, tenantId, branchId);
    db.query("INSERT INTO business_settings(id,tenant_id,loyalty_enabled,loyalty_rupees_per_point,loyalty_minimum_order_paise) VALUES(?,?,1,100,10000) ON CONFLICT(tenant_id) DO UPDATE SET loyalty_enabled=1,loyalty_rupees_per_point=100,loyalty_minimum_order_paise=10000").run(randomUUID(), tenantId);
    db.query("INSERT INTO orders(id,tenant_id,service_point_id,order_number,total_paise,subtotal_paise,tax_paise,discount_paise,customer_key_hash) VALUES(?,?,?,99,55000,50000,5000,0,'tax-guest')").run(orderId, tenantId, pointId);
    db.query("UPDATE orders SET payment_status='paid' WHERE id=?").run(orderId);
    expect(db.query("SELECT points_balance FROM loyalty_accounts WHERE tenant_id=? AND customer_key_hash='tax-guest'").get(tenantId)).toEqual({ points_balance: 5 });
  } finally { db.close(); }
});


test("table and room service charges are server-calculated, separately itemized and taxed", () => {
  const policy={enabled:true,defaultRateBasisPoints:500,pricesIncludeTax:false,invoicePrefix:"INV",legalName:"",gstin:"",address:"",stateCode:"",tableServiceCharge:{enabled:true,mode:"percentage" as const,value:1000},roomServiceCharge:{enabled:true,mode:"fixed" as const,value:5000}};
  const table=calculateBilling([{itemId:"tea",name:"Tea",quantity:2,unitPricePaise:5000,taxCategory:"food",taxRateBasisPoints:500}],1000,policy,"table");
  expect(table.subtotalPaise).toBe(10000);
  expect(table.chargesPaise).toBe(900);
  expect(table.charges[0]).toMatchObject({kind:"table_service",amountPaise:900,rateBasisPoints:500});
  expect(table.taxPaise).toBe(495);
  expect(table.totalPaise).toBe(11395);
  expect(table.amountDuePaise).toBe(10395);
  expect(table.taxBreakdown.find(row=>row.category==="service_charge")).toMatchObject({taxablePaise:900,taxPaise:45});
  const room=calculateBilling([{itemId:"tea",name:"Tea",quantity:1,unitPricePaise:10000}],0,policy,"room");
  expect(room.chargesPaise).toBe(5000);
  expect(room.charges[0]?.label).toBe("Room service / delivery charge");
  const disabled=calculateBilling([{itemId:"tea",name:"Tea",quantity:1,unitPricePaise:10000}],0,{...policy,tableServiceCharge:{enabled:false,mode:"fixed",value:1000}},"table");
  expect(disabled.chargesPaise).toBe(0);
});

test("inclusive-tax service charges are included in total and their tax is extracted",()=>{
  const policy={enabled:true,defaultRateBasisPoints:500,pricesIncludeTax:true,invoicePrefix:"INV",legalName:"",gstin:"",address:"",stateCode:"",tableServiceCharge:{enabled:true,mode:"fixed" as const,value:10500}};
  const result=calculateBilling([{itemId:"meal",name:"Meal",quantity:1,unitPricePaise:10500,taxRateBasisPoints:500}],0,policy,"table");
  expect(result.chargesPaise).toBe(10500);
  expect(result.taxBreakdown.find(row=>row.category==="service_charge")).toMatchObject({taxablePaise:10000,taxPaise:500});
  expect(result.totalPaise).toBe(21000);
});

test("discount remainder distribution never discounts a line below zero", () => {
  const result = calculateBilling([
    { itemId: "large", name: "Large", quantity: 1, unitPricePaise: 9800 },
    { itemId: "small-a", name: "Small A", quantity: 1, unitPricePaise: 100 },
    { itemId: "small-b", name: "Small B", quantity: 1, unitPricePaise: 100 },
  ], 9999, { enabled: false, defaultRateBasisPoints: 0, pricesIncludeTax: false, invoicePrefix: "INV", legalName: "", gstin: "", address: "", stateCode: "" });
  expect(result.lines.map(line => line.taxablePaise)).toEqual([1, 0, 0]);
  expect(result.amountDuePaise).toBe(1);
});


test("one invoice can be settled by multiple manual tender methods with method-bound partial refunds", () => {
  const { db, tenantId, branchId, ownerId } = billingDb();
  try {
    const membershipId = randomUUID(), pointId = randomUUID(), orderId = randomUUID(), shiftId = randomUUID();
    db.query("INSERT INTO tenant_memberships(id,tenant_id,user_id,role_id,branch_id,status,joined_at) VALUES(?,?,?,'role.owner',?,'active',datetime('now'))").run(membershipId, tenantId, ownerId, branchId);
    db.query("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type) VALUES(?,?,?,'PAY','Payment table','table')").run(pointId, tenantId, branchId);
    db.query("INSERT INTO orders(id,tenant_id,service_point_id,order_number,total_paise,subtotal_paise) VALUES(?,?,?,100,10000,10000)").run(orderId, tenantId, pointId);
    db.query("INSERT INTO cashier_shifts(id,tenant_id,branch_id,membership_id,opening_float_paise) VALUES(?,?,?,?,2000)").run(shiftId, tenantId, branchId, membershipId);
    const cashId = randomUUID(), upiId = randomUUID();
    db.query("INSERT INTO payment_transactions(id,tenant_id,branch_id,order_id,shift_id,recorded_by_membership_id,transaction_type,payment_method,amount_paise,idempotency_key) VALUES(?,?,?,?,?,?,'payment','cash',4000,'cash-part')").run(cashId, tenantId, branchId, orderId, shiftId, membershipId);
    db.query("INSERT INTO manual_payment_transactions(id,tenant_id,branch_id,order_id,shift_id,recorded_by_membership_id,transaction_type,payment_method,amount_paise,idempotency_key,reference) VALUES(?,?,?,?,?,?,'payment','upi',6000,'upi-part','UPI reference')").run(upiId, tenantId, branchId, orderId, shiftId, membershipId);
    const refundId = randomUUID();
    db.query("INSERT INTO manual_payment_transactions(id,tenant_id,branch_id,order_id,shift_id,recorded_by_membership_id,transaction_type,payment_method,amount_paise,related_payment_id,idempotency_key,note) VALUES(?,?,?,?,?,?,'refund','upi',2000,?,'upi-refund','Partial refund')").run(refundId, tenantId, branchId, orderId, shiftId, membershipId, upiId);
    expect(db.query("SELECT SUM(amount_paise) AS net FROM (SELECT CASE WHEN transaction_type='payment' THEN amount_paise ELSE -amount_paise END AS amount_paise FROM payment_transactions WHERE order_id=? UNION ALL SELECT CASE WHEN transaction_type='payment' THEN amount_paise ELSE -amount_paise END FROM manual_payment_transactions WHERE order_id=?)").get(orderId,orderId)).toEqual({ net: 8000 });
    expect(db.query("SELECT SUM(amount_paise) AS refunded FROM manual_payment_transactions WHERE order_id=? AND transaction_type='refund'").get(orderId)).toEqual({ refunded: 2000 });
    const methodSummary = db.query(`SELECT p.payment_method AS method,SUM(CASE WHEN p.transaction_type='payment' THEN p.amount_paise ELSE -p.amount_paise END) AS net FROM (SELECT tenant_id,branch_id,payment_method,transaction_type,amount_paise FROM payment_transactions UNION ALL SELECT tenant_id,branch_id,payment_method,transaction_type,amount_paise FROM manual_payment_transactions) p WHERE p.tenant_id=? AND p.branch_id=? GROUP BY p.payment_method ORDER BY p.payment_method`).all(tenantId,branchId);
    expect(methodSummary).toEqual([{ method: "cash", net: 4000 }, { method: "upi", net: 4000 }]);
    const outstanding = db.query(`SELECT COUNT(*) AS unpaidOrders,COALESCE(SUM(MAX(0,o.total_paise-o.discount_paise-COALESCE((SELECT SUM(CASE WHEN p.transaction_type='payment' THEN p.amount_paise ELSE -p.amount_paise END) FROM (SELECT tenant_id,order_id,transaction_type,amount_paise FROM payment_transactions UNION ALL SELECT tenant_id,order_id,transaction_type,amount_paise FROM manual_payment_transactions) p WHERE p.tenant_id=o.tenant_id AND p.order_id=o.id),0))),0) AS outstandingPaise FROM orders o JOIN service_points sp ON sp.id=o.service_point_id AND sp.tenant_id=o.tenant_id WHERE o.tenant_id=? AND sp.branch_id=? AND o.payment_status<>'paid'`).get(tenantId,branchId);
    expect(outstanding).toEqual({ unpaidOrders: 1, outstandingPaise: 2000 });
    expect(db.query("SELECT opening_float_paise + COALESCE((SELECT SUM(CASE WHEN transaction_type='payment' THEN amount_paise ELSE -amount_paise END) FROM payment_transactions WHERE shift_id=? AND payment_method='cash'),0) AS expected_cash FROM cashier_shifts WHERE id=?").get(shiftId, shiftId)).toEqual({ expected_cash: 6000 });
    expect(() => db.query("INSERT INTO manual_payment_transactions(id,tenant_id,branch_id,order_id,recorded_by_membership_id,transaction_type,payment_method,amount_paise,idempotency_key,gateway_verified) VALUES(?,?,?,?,?,'payment','upi',100,'bad-gateway',1)").run(randomUUID(), tenantId, branchId, orderId, membershipId)).toThrow();
    expect(() => db.query("UPDATE payment_transactions SET reference='changed' WHERE id=?").run(cashId)).not.toThrow();
    expect(() => db.query("UPDATE manual_payment_transactions SET reference='changed' WHERE id=?").run(upiId)).toThrow();
    expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
  } finally { db.close(); }
});


test("migration 0028 preserves existing cash payments and refund references", () => {
  const { db, tenantId, branchId, ownerId } = billingDb("0028_multi_method_payments.sql");
  try {
    const membershipId = randomUUID(), pointId = randomUUID(), orderId = randomUUID(), shiftId = randomUUID();
    db.query("INSERT INTO tenant_memberships(id,tenant_id,user_id,role_id,branch_id,status,joined_at) VALUES(?,?,?,'role.owner',?,'active',datetime('now'))").run(membershipId, tenantId, ownerId, branchId);
    db.query("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type) VALUES(?,?,?,'OLD','Legacy payment table','table')").run(pointId, tenantId, branchId);
    db.query("INSERT INTO orders(id,tenant_id,service_point_id,order_number,total_paise,subtotal_paise) VALUES(?,?,?,101,5000,5000)").run(orderId, tenantId, pointId);
    db.query("INSERT INTO cashier_shifts(id,tenant_id,branch_id,membership_id) VALUES(?,?,?,?)").run(shiftId, tenantId, branchId, membershipId);
    const paymentId = randomUUID(), refundId = randomUUID();
    db.query("INSERT INTO payment_transactions(id,tenant_id,branch_id,order_id,shift_id,recorded_by_membership_id,transaction_type,payment_method,amount_paise,idempotency_key) VALUES(?,?,?,?,?,?,'payment','cash',5000,'legacy-cash')").run(paymentId, tenantId, branchId, orderId, shiftId, membershipId);
    db.query("INSERT INTO payment_transactions(id,tenant_id,branch_id,order_id,shift_id,recorded_by_membership_id,transaction_type,payment_method,amount_paise,related_payment_id,idempotency_key) VALUES(?,?,?,?,?,?,'refund','cash',1000,?,'legacy-refund')").run(refundId, tenantId, branchId, orderId, shiftId, membershipId, paymentId);
    db.exec(readFileSync(join(new URL("../migrations/", import.meta.url).pathname, "0028_multi_method_payments.sql"), "utf8"));
    expect(db.query("SELECT id,payment_method FROM payment_transactions WHERE id=?").get(paymentId)).toEqual({ id: paymentId, payment_method: "cash" });
    expect(db.query("SELECT related_payment_id,payment_method FROM payment_transactions WHERE id=?").get(refundId)).toEqual({ related_payment_id: paymentId, payment_method: "cash" });
    expect(db.query("SELECT COUNT(*) AS count FROM manual_payment_transactions").get()).toEqual({ count: 0 });
    expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
  } finally { db.close(); }
});

import { constantTimeHexEqual, decryptCredentials, encryptCredentials, hmacSha256Hex } from "../src/lib/razorpay.crypto";

test("Razorpay credentials are authenticated-encrypted and tenant-bound", async () => {
  const secret = "test-auth-secret-with-more-than-thirty-two-characters";
  const credentials = { keySecret: "rzp_test_private_key_secret", webhookSecret: "private_webhook_secret_value" };
  const encrypted = await encryptCredentials(secret,"tenant-a",credentials);
  expect(encrypted).not.toContain(credentials.keySecret);
  expect(encrypted).not.toContain(credentials.webhookSecret);
  expect(await decryptCredentials(secret,"tenant-a",encrypted)).toEqual(credentials);
  await expect(decryptCredentials(secret,"tenant-b",encrypted)).rejects.toThrow();
  const [iv,data] = encrypted.split(".");
  const altered = `${iv}.${data.slice(0,-4)}AAAA`;
  await expect(decryptCredentials(secret,"tenant-a",altered)).rejects.toThrow();
});

test("Razorpay HMAC comparison rejects malformed or changed signatures", async () => {
  const signature = await hmacSha256Hex("webhook-secret","exact raw body");
  expect(signature).toHaveLength(64);
  expect(constantTimeHexEqual(signature,signature)).toBe(true);
  expect(constantTimeHexEqual(signature,`${signature.slice(0,-1)}0`)).toBe(false);
  expect(constantTimeHexEqual("bad",signature)).toBe(false);
  expect(await hmacSha256Hex("webhook-secret","different body")).not.toBe(signature);
});

test("Razorpay gateway migration stores verified captures without a cashier identity and deduplicates webhook events", () => {
  const { db, tenantId, branchId } = billingDb();
  try {
    const pointId=randomUUID(),orderId=randomUUID(),attemptId=randomUUID(),paymentId=randomUUID();
    db.query("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type) VALUES(?,?,?,'RZP','Gateway table','table')").run(pointId,tenantId,branchId);
    db.query("INSERT INTO orders(id,tenant_id,service_point_id,order_number,total_paise,subtotal_paise,payment_method) VALUES(?,?,?,700,12000,12000,'online')").run(orderId,tenantId,pointId);
    db.query("INSERT INTO payment_gateway_accounts(tenant_id,provider,key_id,credentials_ciphertext,enabled) VALUES(?,'razorpay','rzp_test_public','ciphertext',1)").run(tenantId);
    db.query("INSERT INTO razorpay_payment_attempts(id,tenant_id,branch_id,order_id,provider_order_id,receipt,amount_paise,currency,status,idempotency_key) VALUES(?,?,?,?,?,'SS700',12000,'INR','created',?)").run(attemptId,tenantId,branchId,orderId,"order_test_123",orderId);
    db.query("INSERT INTO manual_payment_transactions(id,tenant_id,branch_id,order_id,recorded_by_membership_id,transaction_type,payment_method,amount_paise,idempotency_key,reference,note,gateway_verified,provider,provider_order_id,provider_payment_id,settled_at) VALUES(?,?,?, ?,NULL,'payment','online',12000,'razorpay-payment:pay_test_123','pay_test_123','Razorpay server-verified capture',1,'razorpay','order_test_123','pay_test_123',datetime('now'))").run(paymentId,tenantId,branchId,orderId);
    db.query("UPDATE razorpay_payment_attempts SET status='captured' WHERE id=?").run(attemptId);
    db.query("UPDATE orders SET payment_status='paid' WHERE id=?").run(orderId);
    expect(db.query("SELECT payment_status FROM orders WHERE id=?").get(orderId)).toEqual({payment_status:"paid"});
    expect(db.query("SELECT recorded_by_membership_id,gateway_verified,provider,provider_payment_id FROM manual_payment_transactions WHERE id=?").get(paymentId)).toEqual({recorded_by_membership_id:null,gateway_verified:1,provider:"razorpay",provider_payment_id:"pay_test_123"});
    const eventId=randomUUID();
    const eventSql="INSERT OR IGNORE INTO payment_gateway_webhook_events(id,tenant_id,provider,provider_event_id,event_type,payload_sha256) VALUES(?,?,'razorpay','evt_capture_1','payment.captured','hash')";
    db.query(eventSql).run(eventId,tenantId);db.query(eventSql).run(randomUUID(),tenantId);
    expect(db.query("SELECT COUNT(*) AS count FROM payment_gateway_webhook_events WHERE tenant_id=?").get(tenantId)).toEqual({count:1});
    expect(() => db.query("UPDATE manual_payment_transactions SET note='tampered' WHERE id=?").run(paymentId)).toThrow();
    expect(() => db.query("INSERT INTO manual_payment_transactions(id,tenant_id,branch_id,order_id,recorded_by_membership_id,transaction_type,payment_method,amount_paise,idempotency_key) VALUES(?,?,?, ?,NULL,'payment','online',100,'unverified-online')").run(randomUUID(),tenantId,branchId,orderId)).toThrow();
    expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
  } finally { db.close(); }
});

test("Razorpay refunds reserve captured balance, release failures and ledger only processed refunds", () => {
  const { db, tenantId, branchId, ownerId } = billingDb();
  try {
    const membershipId=randomUUID(),pointId=randomUUID(),orderId=randomUUID(),paymentId=randomUUID();
    db.query("INSERT INTO tenant_memberships(id,tenant_id,user_id,role_id,branch_id,status,joined_at) VALUES(?,?,?,'role.owner',?,'active',datetime('now'))").run(membershipId,tenantId,ownerId,branchId);
    db.query("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type) VALUES(?,?,?,'RFND','Refund test','table')").run(pointId,tenantId,branchId);
    db.query("INSERT INTO orders(id,tenant_id,service_point_id,order_number,total_paise,subtotal_paise,payment_method,payment_status) VALUES(?,?,?,900,10000,10000,'online','paid')").run(orderId,tenantId,pointId);
    db.query("INSERT INTO manual_payment_transactions(id,tenant_id,branch_id,order_id,recorded_by_membership_id,transaction_type,payment_method,amount_paise,idempotency_key,reference,note,gateway_verified,provider,provider_order_id,provider_payment_id,settled_at) VALUES(?,?,?, ?,NULL,'payment','online',10000,'gateway-refund-test','pay_refund_test','Verified capture',1,'razorpay','order_refund_test','pay_refund_test',datetime('now'))").run(paymentId,tenantId,branchId,orderId);
    const refundId=randomUUID();
    db.query("INSERT INTO razorpay_refunds(id,tenant_id,branch_id,order_id,original_transaction_id,provider_payment_id,amount_paise,status,idempotency_key,reason,requested_by_user_id,requested_by_membership_id) VALUES(?,?,?,?,?, ?,6000,'submitting','refund-key-0001','Customer cancellation',?,?)").run(refundId,tenantId,branchId,orderId,paymentId,"pay_refund_test",ownerId,membershipId);
    const excess=db.query(`INSERT INTO razorpay_refunds(id,tenant_id,branch_id,order_id,original_transaction_id,provider_payment_id,amount_paise,status,idempotency_key,reason,requested_by_user_id,requested_by_membership_id)
      SELECT ?,?,?,?,?,?,5000,'submitting','refund-key-0002','Over limit',?,? WHERE 5000<=10000-COALESCE((SELECT SUM(amount_paise) FROM razorpay_refunds WHERE original_transaction_id=? AND status IN ('submitting','pending')),0)`).run(randomUUID(),tenantId,branchId,orderId,paymentId,"pay_refund_test",ownerId,membershipId,paymentId);
    expect(excess.changes).toBe(0);
    db.query("UPDATE razorpay_refunds SET provider_refund_id='rfnd_refund_test',status='processed' WHERE id=?").run(refundId);
    db.query(`INSERT INTO manual_payment_transactions(id,tenant_id,branch_id,order_id,recorded_by_membership_id,transaction_type,payment_method,amount_paise,related_payment_id,idempotency_key,reference,note,provider,provider_order_id,settled_at)
      SELECT ?,?,?,?,?, 'refund','online',6000,?,'razorpay-refund:'||?,'pay_refund_test','Razorpay refund confirmed','razorpay','order_refund_test',datetime('now') FROM manual_payment_transactions WHERE id=?`).run(randomUUID(),tenantId,branchId,orderId,membershipId,paymentId,refundId,paymentId);
    expect(db.query("SELECT SUM(amount_paise) AS refunded FROM manual_payment_transactions WHERE related_payment_id=? AND transaction_type='refund'").get(paymentId)).toEqual({refunded:6000});
    expect(db.query("SELECT 10000-COALESCE(SUM(amount_paise),0) AS remaining FROM razorpay_refunds WHERE original_transaction_id=? AND status<>'failed'").get(paymentId)).toEqual({remaining:4000});
    const failedId=randomUUID();
    db.query("INSERT INTO razorpay_refunds(id,tenant_id,branch_id,order_id,original_transaction_id,provider_payment_id,amount_paise,status,idempotency_key,reason,requested_by_user_id,requested_by_membership_id) VALUES(?,?,?,?,?, ?,4000,'failed','refund-key-failed','Provider declined',?,?)").run(failedId,tenantId,branchId,orderId,paymentId,"pay_refund_test",ownerId,membershipId);
    const retryId=randomUUID();
    const retry=db.query(`INSERT INTO razorpay_refunds(id,tenant_id,branch_id,order_id,original_transaction_id,provider_payment_id,amount_paise,status,idempotency_key,reason,requested_by_user_id,requested_by_membership_id)
      SELECT ?,?,?,?,?,?,4000,'submitting','refund-key-retry','Retry after failed refund',?,? WHERE 4000<=10000-COALESCE((SELECT SUM(amount_paise) FROM razorpay_refunds WHERE original_transaction_id=? AND status<>'failed'),0)`).run(retryId,tenantId,branchId,orderId,paymentId,"pay_refund_test",ownerId,membershipId,paymentId);
    expect(retry.changes).toBe(1);
    expect(db.query("SELECT status,provider_refund_id FROM razorpay_refunds WHERE id=?").get(refundId)).toEqual({status:"processed",provider_refund_id:"rfnd_refund_test"});
    expect(() => db.query("UPDATE razorpay_refunds SET amount_paise=1 WHERE id=?").run(refundId)).toThrow();
    expect(() => db.query("UPDATE razorpay_refunds SET status='failed' WHERE id=?").run(refundId)).toThrow();
    expect(() => db.query("DELETE FROM razorpay_refunds WHERE id=?").run(refundId)).toThrow();
    expect(() => db.query("UPDATE manual_payment_transactions SET note='tampered' WHERE related_payment_id=? AND transaction_type='refund'").run(paymentId)).toThrow();
    expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
  } finally { db.close(); }
});

test("settlement reconciliation imports immutable provider rows with payment matching and UTR metadata", () => {
  const { db, tenantId, branchId, ownerId } = billingDb();
  try {
    const membershipId=randomUUID(),pointId=randomUUID(),orderId=randomUUID(),paymentId=randomUUID(),runId=randomUUID(),rowId=randomUUID();
    db.query("INSERT INTO tenant_memberships(id,tenant_id,user_id,role_id,branch_id,status,joined_at) VALUES(?,?,?,'role.owner',?,'active',datetime('now'))").run(membershipId,tenantId,ownerId,branchId);
    db.query("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type) VALUES(?,?,?,'SETL','Settlement test','table')").run(pointId,tenantId,branchId);
    db.query("INSERT INTO orders(id,tenant_id,service_point_id,order_number,total_paise,subtotal_paise,payment_method) VALUES(?,?,?,901,10000,10000,'online')").run(orderId,tenantId,pointId);
    db.query("INSERT INTO manual_payment_transactions(id,tenant_id,branch_id,order_id,recorded_by_membership_id,transaction_type,payment_method,amount_paise,idempotency_key,reference,note,gateway_verified,provider,provider_order_id,provider_payment_id,settled_at) VALUES(?,?,?, ?,NULL,'payment','online',10000,'settlement-match','pay_settlement_test','Verified capture',1,'razorpay','order_settlement_test','pay_settlement_test',datetime('now'))").run(paymentId,tenantId,branchId,orderId);
    db.query("INSERT INTO razorpay_settlement_recon_runs(id,tenant_id,report_date,status,item_count,matched_count,unmatched_count,amount_paise,debit_paise,credit_paise,fee_paise,tax_paise,completed_at) VALUES(?,?,'2026-12-10','completed',1,1,0,10000,0,9700,200,100,datetime('now'))").run(runId,tenantId);
    db.query("INSERT INTO razorpay_settlement_recon_rows(id,tenant_id,run_id,entity_id,transaction_type,amount_paise,debit_paise,credit_paise,currency,fee_paise,tax_paise,settled,on_hold,settlement_id,settlement_utr,payment_id,provider_order_id,provider_created_at,provider_settled_at,match_status,matched_order_id) VALUES(?,?,?,?,'payment',10000,0,9700,'INR',200,100,1,0,'setl_test','UTR123','pay_settlement_test','order_settlement_test',1765320000,1765406400,'matched',?)").run(rowId,tenantId,runId,"pay_settlement_test",orderId);
    expect(db.query("SELECT match_status,settlement_id,settlement_utr,credit_paise FROM razorpay_settlement_recon_rows WHERE id=?").get(rowId)).toEqual({match_status:"matched",settlement_id:"setl_test",settlement_utr:"UTR123",credit_paise:9700});
    expect(() => db.query("UPDATE razorpay_settlement_recon_rows SET match_status='unmatched' WHERE id=?").run(rowId)).toThrow();
    expect(() => db.query("DELETE FROM razorpay_settlement_recon_rows WHERE id=?").run(rowId)).toThrow();
    expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
  } finally { db.close(); }
});

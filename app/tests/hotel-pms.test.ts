import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

function hotelDatabase() {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  const migrations = readdirSync(new URL("../migrations/", import.meta.url).pathname).filter((name) => name.endsWith(".sql")).sort();
  const tenantId = randomUUID(); const branchId = randomUUID(); const ownerId = randomUUID();
  for (const migration of migrations) {
    if (migration === "0009_staff_access.sql") {
      db.query("INSERT INTO tenants (id, slug, name, kind, email, currency) VALUES (?, ?, ?, 'hotel', ?, 'INR')").run(tenantId, `hotel-${tenantId}`, "PMS Test Hotel", "owner@hotel.test");
      db.query("INSERT INTO branches (id, tenant_id, slug, name) VALUES (?, ?, 'main', 'Main Branch')").run(branchId, tenantId);
      db.query("INSERT INTO users (id, email, email_normalized, full_name, password_hash, email_verified_at, status) VALUES (?, ?, ?, 'Hotel Owner', '$argon2id$test', datetime('now'), 'active')").run(ownerId, "owner@hotel.test", "owner@hotel.test");
    }
    const sql = readFileSync(join(new URL("../migrations/", import.meta.url).pathname, migration), "utf8");
    if (sql.replace(/--[^\n]*/g, "").trim()) db.exec(sql);
  }
  const membershipId = randomUUID();
  db.query("INSERT INTO tenant_memberships (id, tenant_id, user_id, role_id, branch_id, status, joined_at) VALUES (?, ?, ?, 'role.reception', ?, 'active', datetime('now'))").run(membershipId, tenantId, ownerId, branchId);
  db.query("UPDATE tenants SET business_type='hotel' WHERE id=?").run(tenantId);
  return { db, tenantId, branchId, ownerId, membershipId };
}

test("hotel PMS migrations create branch-scoped rooms, reservations and guest stays", () => {
  const { db, tenantId, branchId, ownerId, membershipId } = hotelDatabase();
  try {
    const roomId = randomUUID();
    db.query("INSERT INTO hotel_rooms (id, tenant_id, branch_id, room_number, room_type, capacity_adults, capacity_children, base_rate_paise) VALUES (?, ?, ?, '204', 'Deluxe', 2, 1, 450000)").run(roomId, tenantId, branchId);
    const room = db.query("SELECT room_number, room_type, room_status, housekeeping_status FROM hotel_rooms WHERE id=? AND tenant_id=? AND branch_id=?").get(roomId, tenantId, branchId) as {room_number:string;room_type:string;room_status:string;housekeeping_status:string};
    expect(room).toEqual({ room_number: "204", room_type: "Deluxe", room_status: "available", housekeeping_status: "clean" });

    const permission = db.query("SELECT count(*) AS count FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE rp.role_id='role.reception' AND p.permission_key IN ('hotel.read','hotel.manage')").get() as {count:number};
    expect(permission.count).toBe(2);

    const reservationId = randomUUID();
    db.query("INSERT INTO hotel_reservations (id,tenant_id,branch_id,room_id,guest_name,guest_email,guest_phone,adults,children,check_in_date,check_out_date,rate_paise,created_by_membership_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(reservationId,tenantId,branchId,roomId,"Aarav Guest","guest@example.test","9999999999",2,1,"2027-01-10","2027-01-12",450000,membershipId);
    const overlapping = db.query(`INSERT INTO hotel_reservations(id,tenant_id,branch_id,room_id,guest_name,check_in_date,check_out_date,rate_paise,created_by_membership_id)
      SELECT ?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM hotel_reservations WHERE tenant_id=? AND branch_id=? AND room_id=? AND status IN ('pending','confirmed','checked_in') AND check_in_date < ? AND check_out_date > ?)`)
      .run(randomUUID(),tenantId,branchId,roomId,"Another Guest","2027-01-11","2027-01-13",450000,membershipId,tenantId,branchId,roomId,"2027-01-13","2027-01-11");
    expect(overlapping.changes).toBe(0);

    const stayId = randomUUID();
    db.query("INSERT INTO guest_stays (id,tenant_id,branch_id,room_id,reservation_id,guest_name,expected_check_out_at,rate_paise,checked_in_by_membership_id) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(stayId,tenantId,branchId,roomId,reservationId,"Aarav Guest","2027-01-12",450000,membershipId);
    expect(() => db.query("INSERT INTO guest_stays (id,tenant_id,branch_id,room_id,guest_name,expected_check_out_at,rate_paise,checked_in_by_membership_id) VALUES (?,?,?,?,?,?,?,?)")
      .run(randomUUID(),tenantId,branchId,roomId,"Duplicate Guest","2027-01-12",450000,membershipId)).toThrow();

    db.query("UPDATE guest_stays SET status='checked_out',checked_out_at=datetime('now'),checked_out_by_membership_id=? WHERE id=? AND tenant_id=? AND branch_id=? AND status='checked_in'").run(membershipId,stayId,tenantId,branchId);
    const nextStay = db.query("INSERT INTO guest_stays (id,tenant_id,branch_id,room_id,guest_name,expected_check_out_at,rate_paise,checked_in_by_membership_id) VALUES (?,?,?,?,?,?,?,?)").run(randomUUID(),tenantId,branchId,roomId,"Next Guest","2027-01-14",450000,membershipId);
    expect(nextStay.changes).toBe(1);

    const otherBranch = randomUUID();
    db.query("INSERT INTO branches (id,tenant_id,slug,name) VALUES (?,?,'other','Other Branch')").run(otherBranch,tenantId);
    expect(() => db.query("INSERT INTO hotel_reservations (id,tenant_id,branch_id,room_id,guest_name,check_in_date,check_out_date,rate_paise,created_by_membership_id) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(randomUUID(),tenantId,otherBranch,roomId,"Cross Branch","2027-02-01","2027-02-02",450000,membershipId)).toThrow();
    expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
  } finally { db.close(); }
});

test("guest folio ledger is branch-scoped, idempotent and prevents over-collection", () => {
  const { db, tenantId, branchId, ownerId, membershipId } = hotelDatabase();
  try {
    const roomId = randomUUID(); const stayId = randomUUID();
    db.query("INSERT INTO hotel_rooms(id,tenant_id,branch_id,room_number) VALUES(?,?,?,'305')").run(roomId,tenantId,branchId);
    db.query("INSERT INTO guest_stays(id,tenant_id,branch_id,room_id,guest_name,expected_check_out_at,rate_paise,checked_in_by_membership_id) VALUES(?,?,?,?,?,?,?,?)")
      .run(stayId,tenantId,branchId,roomId,"Folio Guest","2027-02-02",250000,membershipId);
    const chargeId = randomUUID();
    db.query(`INSERT INTO guest_folio_charges(id,tenant_id,branch_id,stay_id,source_type,source_id,description,department,amount_paise,tax_paise,created_by_membership_id)
      VALUES(?,?,?,?,'manual','request-1','Extra towels','amenities',10000,1800,?)`).run(chargeId,tenantId,branchId,stayId,membershipId);
    expect(() => db.query(`INSERT INTO guest_folio_charges(id,tenant_id,branch_id,stay_id,source_type,source_id,description,department,amount_paise,created_by_membership_id)
      VALUES(?,?,?,?,'manual','request-1','Duplicate','amenities',10000,?)`).run(randomUUID(),tenantId,branchId,stayId,membershipId)).toThrow();
    const paymentId = randomUUID();
    db.query(`INSERT INTO guest_folio_payments(id,tenant_id,branch_id,stay_id,transaction_type,payment_method,amount_paise,idempotency_key,recorded_by_membership_id)
      VALUES(?,?,?,?,'payment','cash',11800,'payment-1',?)`).run(paymentId,tenantId,branchId,stayId,membershipId);
    const balance = db.query(`SELECT (SELECT COALESCE(SUM(amount_paise+tax_paise),0) FROM guest_folio_charges WHERE stay_id=? AND status='posted')-
      (SELECT COALESCE(SUM(CASE WHEN transaction_type='payment' THEN amount_paise ELSE -amount_paise END),0) FROM guest_folio_payments WHERE stay_id=?) AS due`).get(stayId,stayId) as {due:number};
    expect(balance.due).toBe(0);
    const overpayment = db.query(`INSERT INTO guest_folio_payments(id,tenant_id,branch_id,stay_id,transaction_type,payment_method,amount_paise,idempotency_key,recorded_by_membership_id)
      SELECT ?,?,?,?,'payment','cash',1,'payment-2',? WHERE 1 <=
      (SELECT COALESCE(SUM(amount_paise+tax_paise),0) FROM guest_folio_charges WHERE stay_id=? AND status='posted')-
      (SELECT COALESCE(SUM(CASE WHEN transaction_type='payment' THEN amount_paise ELSE -amount_paise END),0) FROM guest_folio_payments WHERE stay_id=?)`)
      .run(randomUUID(),tenantId,branchId,stayId,membershipId,stayId,stayId);
    expect(overpayment.changes).toBe(0);
    const otherBranch = randomUUID(); db.query("INSERT INTO branches(id,tenant_id,slug,name) VALUES(?,?,'folio-other','Other')").run(otherBranch,tenantId);
    expect(() => db.query(`INSERT INTO guest_folio_charges(id,tenant_id,branch_id,stay_id,source_type,description,department,amount_paise,created_by_membership_id)
      VALUES(?,?,?,?,'manual','Cross branch','other',100,?)`).run(randomUUID(),tenantId,otherBranch,stayId,membershipId)).toThrow();
    expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
  } finally { db.close(); }
});

test("customer complaints are tenant/branch scoped, idempotent and auditable", () => {
  const { db, tenantId, branchId, ownerId, membershipId } = hotelDatabase();
  try {
    const pointId=randomUUID();db.query("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type) VALUES(?,?,?,'CMP1','Table CMP1','table')").run(pointId,tenantId,branchId);
    const complaintId=randomUUID();
    db.query(`INSERT INTO customer_complaints(id,tenant_id,branch_id,service_point_id,complaint_number,category,description,department,idempotency_key,request_hash)
      VALUES(?,?,?,?,'CMP-12345678','missing_item','One item was missing from the order.','service','complaint-key-1','hash-1')`).run(complaintId,tenantId,branchId,pointId);
    expect(()=>db.query(`INSERT INTO customer_complaints(id,tenant_id,branch_id,service_point_id,complaint_number,category,description,department,idempotency_key,request_hash)
      VALUES(?,?,?,?,'CMP-87654321','other','Duplicate complaint attempt.','front_desk','complaint-key-1','hash-2')`).run(randomUUID(),tenantId,branchId,pointId)).toThrow();
    db.query(`INSERT INTO complaint_events(id,tenant_id,branch_id,complaint_id,actor_membership_id,event_type,from_status,to_status,note)
      VALUES(?,?,?,?,?,'complaint.reviewed','submitted','under_review','Manager started review')`).run(randomUUID(),tenantId,branchId,complaintId,membershipId);
    const event=db.query("SELECT to_status,note FROM complaint_events WHERE complaint_id=? AND tenant_id=? AND branch_id=?").get(complaintId,tenantId,branchId) as {to_status:string;note:string};
    expect(event).toEqual({to_status:"under_review",note:"Manager started review"});
    const perms=db.query("SELECT count(*) AS count FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE rp.role_id='role.reception' AND p.permission_key IN ('complaints.read','complaints.manage')").get() as {count:number};
    expect(perms.count).toBe(2);
    const otherBranch=randomUUID();db.query("INSERT INTO branches(id,tenant_id,slug,name) VALUES(?,?,'complaint-other','Other')").run(otherBranch,tenantId);
    expect(()=>db.query(`INSERT INTO customer_complaints(id,tenant_id,branch_id,service_point_id,complaint_number,category,description,idempotency_key,request_hash)
      VALUES(?,?,?,?,'CMP-11111111','other','Cross branch complaint','cross-branch','hash-3')`).run(randomUUID(),tenantId,otherBranch,pointId)).toThrow();
    expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
  } finally { db.close(); }
});

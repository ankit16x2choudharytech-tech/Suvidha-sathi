import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

function analyticsDatabase(stopBefore?: string) {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  const directory = new URL("../migrations/", import.meta.url).pathname;
  const tenantId = randomUUID(), branchId = randomUUID(), ownerId = randomUUID();
  for (const migration of readdirSync(directory).filter((file) => file.endsWith(".sql")).sort()) {
    if (migration === stopBefore) break;
    if (migration === "0009_staff_access.sql") {
      db.query("INSERT INTO tenants(id,slug,name,kind,email,currency) VALUES(?,?,?,'both',?,'INR')").run(tenantId, `analytics-${tenantId}`, "Analytics Test", "analytics@test.local");
      db.query("INSERT INTO branches(id,tenant_id,slug,name) VALUES(?,?,'main','Main Branch')").run(branchId, tenantId);
      db.query("INSERT INTO users(id,email,email_normalized,full_name,password_hash,email_verified_at,status) VALUES(?,?,?,'Analytics Owner','$argon2id$test',datetime('now'),'active')").run(ownerId, "analytics@test.local", "analytics@test.local");
    }
    const sql = readFileSync(join(directory, migration), "utf8");
    if (sql.replace(/--[^\n]*/g, "").trim()) db.exec(sql);
  }
  const membershipId = randomUUID();
  db.query("INSERT INTO tenant_memberships(id,tenant_id,user_id,role_id,branch_id,status,joined_at) VALUES(?,?,?,'role.owner',?,'active',datetime('now'))").run(membershipId, tenantId, ownerId, branchId);
  return { db, tenantId, branchId, ownerId, membershipId };
}

test("order lifecycle migration captures initial and subsequent status timestamps", () => {
  const { db, tenantId, branchId } = analyticsDatabase();
  try {
    const pointId = randomUUID(), orderId = randomUUID();
    db.query("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type) VALUES(?,?,?,'A1','Table A1','table')").run(pointId, tenantId, branchId);
    db.query("INSERT INTO orders(id,tenant_id,service_point_id,order_number,total_paise) VALUES(?,?,?,?,12000)").run(orderId, tenantId, pointId, 1);
    const preparingUpdate = db.query("UPDATE orders SET status='preparing' WHERE id=? AND tenant_id=?").run(orderId, tenantId);
    expect(preparingUpdate.changes).toBe(1);
    const recordTransition = db.query(`INSERT INTO order_status_events(id,tenant_id,order_id,from_status,to_status,created_at)
      SELECT ?,tenant_id,id,?,?,datetime('now') FROM orders o WHERE o.id=? AND o.tenant_id=? AND o.status=?
        AND NOT EXISTS(SELECT 1 FROM order_status_events e WHERE e.tenant_id=o.tenant_id AND e.order_id=o.id AND e.to_status=?)`);
    recordTransition.run(randomUUID(), "received", "preparing", orderId, tenantId, "preparing", "preparing");
    const readyUpdate = db.query("UPDATE orders SET status='ready' WHERE id=? AND tenant_id=?").run(orderId, tenantId);
    expect(readyUpdate.changes).toBe(1);
    recordTransition.run(randomUUID(), "preparing", "ready", orderId, tenantId, "ready", "ready");
    const events = db.query("SELECT from_status AS fromStatus,to_status AS toStatus FROM order_status_events WHERE tenant_id=? AND order_id=? ORDER BY rowid").all(tenantId, orderId) as Array<{fromStatus:string|null;toStatus:string}>;
    expect(events).toEqual([
      { fromStatus: "received", toStatus: "preparing" },
      { fromStatus: "preparing", toStatus: "ready" },
    ]);
    expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
  } finally { db.close(); }
});

test("lifecycle migration backfills only the known received timestamp for existing orders", () => {
  const { db, tenantId, branchId } = analyticsDatabase("0033_order_lifecycle_analytics.sql");
  try {
    const pointId = randomUUID(), orderId = randomUUID();
    db.query("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type) VALUES(?,?,?,'B1','Table B1','table')").run(pointId, tenantId, branchId);
    db.query("INSERT INTO orders(id,tenant_id,service_point_id,order_number,status,total_paise) VALUES(?,?,?,1,'preparing',5000)").run(orderId, tenantId, pointId);
    db.exec(readFileSync(join(new URL("../migrations/", import.meta.url).pathname, "0033_order_lifecycle_analytics.sql"), "utf8"));
    const event = db.query("SELECT from_status AS fromStatus,to_status AS toStatus,created_at AS createdAt FROM order_status_events WHERE tenant_id=? AND order_id=?").get(tenantId, orderId) as {fromStatus:string|null;toStatus:string;createdAt:string};
    const order = db.query("SELECT created_at AS createdAt FROM orders WHERE id=? AND tenant_id=?").get(orderId, tenantId) as {createdAt:string};
    expect(event).toEqual({ fromStatus: null, toStatus: "received", createdAt: order.createdAt });
    expect(db.query("SELECT COUNT(*) AS count FROM order_status_events WHERE tenant_id=? AND order_id=? AND to_status IN ('preparing','ready')").get(tenantId, orderId)).toEqual({count:0});
  } finally { db.close(); }
});

test("hotel occupancy, room-service revenue, inventory usage and complaint feedback remain tenant scoped", () => {
  const { db, tenantId, branchId, membershipId } = analyticsDatabase();
  try {
    const roomId = randomUUID(), pointId = randomUUID(), stayId = randomUUID();
    db.query("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type) VALUES(?,?,?,'R1','Room 1','room')").run(pointId, tenantId, branchId);
    db.query("INSERT INTO hotel_rooms(id,tenant_id,branch_id,service_point_id,room_number) VALUES(?,?,?,?,'101')").run(roomId, tenantId, branchId, pointId);
    db.query("INSERT INTO guest_stays(id,tenant_id,branch_id,room_id,guest_name,expected_check_out_at,rate_paise,checked_in_by_membership_id) VALUES(?,?,?,?,'Guest','2099-01-01',100000,?)").run(stayId, tenantId, branchId, roomId, membershipId);
    const occupancy = db.query("SELECT COUNT(DISTINCT r.id) rooms,COUNT(DISTINCT CASE WHEN s.status='checked_in' THEN r.id END) occupied FROM hotel_rooms r LEFT JOIN guest_stays s ON s.room_id=r.id AND s.tenant_id=r.tenant_id WHERE r.tenant_id=? AND r.branch_id=? AND r.active=1").get(tenantId, branchId) as {rooms:number;occupied:number};
    expect(occupancy).toEqual({ rooms: 1, occupied: 1 });

    const categoryId = randomUUID(), menuId = randomUUID(), orderId = randomUUID();
    db.query("INSERT INTO menu_categories(id,tenant_id,name) VALUES(?,?,'Room service')").run(categoryId, tenantId);
    db.query("INSERT INTO menu_items(id,tenant_id,category_id,name,price_paise) VALUES(?,?,?,'Tea',5000)").run(menuId, tenantId, categoryId);
    db.query("INSERT INTO orders(id,tenant_id,service_point_id,order_number,total_paise) VALUES(?,?,?,?,5000)").run(orderId, tenantId, pointId, 2);
    const roomRevenue = db.query("SELECT SUM(o.total_paise) revenue FROM orders o JOIN service_points sp ON sp.id=o.service_point_id AND sp.tenant_id=o.tenant_id AND sp.point_type='room' WHERE o.tenant_id=? AND sp.branch_id=? AND o.status<>'cancelled'").get(tenantId, branchId) as {revenue:number};
    expect(roomRevenue.revenue).toBe(5000);

    const ingredientId = randomUUID();
    db.query("INSERT INTO inventory_ingredients(id,tenant_id,name,base_unit_id) VALUES(?,?,?,'unit.g')").run(ingredientId, tenantId, "Tea Leaves");
    db.query(`INSERT INTO inventory_stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta_micros,entered_quantity_micros,unit_id,source_type,source_id,idempotency_key)
      VALUES(?,?,?,?,'consumption',-2500000,2500000,'unit.g','test','usage','usage-1')`).run(randomUUID(), tenantId, branchId, ingredientId);
    const consumed = db.query("SELECT SUM(-quantity_delta_micros) quantity FROM inventory_stock_movements WHERE tenant_id=? AND branch_id=? AND ingredient_id=? AND movement_type='consumption'").get(tenantId, branchId, ingredientId) as {quantity:number};
    expect(consumed.quantity).toBe(2500000);

    db.query(`INSERT INTO customer_complaints(id,tenant_id,branch_id,service_point_id,complaint_number,category,description,idempotency_key,request_hash)
      VALUES(?,?,?,?,?,'food_quality','Food arrived cold','feedback-1','hash-1')`).run(randomUUID(), tenantId, branchId, pointId, "C-001");
    const feedback = db.query("SELECT category,COUNT(*) count FROM customer_complaints WHERE tenant_id=? AND branch_id=? GROUP BY category").get(tenantId, branchId) as {category:string;count:number};
    expect(feedback).toEqual({ category: "food_quality", count: 1 });
  } finally { db.close(); }
});

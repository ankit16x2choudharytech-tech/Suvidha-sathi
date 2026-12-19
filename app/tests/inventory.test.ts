import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

function inventoryDatabase() {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  const migrationDirectory = new URL("../migrations/", import.meta.url).pathname;
  const tenantId = randomUUID(); const branchId = randomUUID(); const userId = randomUUID();
  for (const migration of readdirSync(migrationDirectory).filter((name) => name.endsWith(".sql")).sort()) {
    if (migration === "0009_staff_access.sql") {
      db.query("INSERT INTO tenants(id,slug,name,kind,email,currency) VALUES(?,?,?,'restaurant',?,'INR')").run(tenantId, `inventory-${tenantId}`, "Inventory Test", "owner@inventory.test");
      db.query("INSERT INTO branches(id,tenant_id,slug,name) VALUES(?,?,'main','Main Branch')").run(branchId, tenantId);
      db.query("INSERT INTO users(id,email,email_normalized,full_name,password_hash,email_verified_at,status) VALUES(?,?,?,'Inventory Owner','$argon2id$test',datetime('now'),'active')").run(userId, "owner@inventory.test", "owner@inventory.test");
    }
    const sql = readFileSync(join(migrationDirectory, migration), "utf8");
    if (sql.split(/\r?\n/).some((line) => line.trim() && !line.trim().startsWith("--"))) db.exec(sql);
  }
  const membershipId = randomUUID();
  db.query("INSERT INTO tenant_memberships(id,tenant_id,user_id,role_id,branch_id,status,joined_at) VALUES(?,?,?,'role.restaurant_manager',?,'active',datetime('now'))").run(membershipId, tenantId, userId, branchId);
  const pointId = randomUUID();
  db.query("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type) VALUES(?,?,?,'INV1','Inventory Table','table')").run(pointId, tenantId, branchId);
  const categoryId = randomUUID(); const menuItemId = randomUUID();
  db.query("INSERT INTO menu_categories(id,tenant_id,name) VALUES(?,?, 'Mains')").run(categoryId, tenantId);
  db.query("INSERT INTO menu_items(id,tenant_id,category_id,name,price_paise) VALUES(?,?,?,'Rice Bowl',25000)").run(menuItemId, tenantId, categoryId);
  return { db, tenantId, branchId, userId, membershipId, pointId, menuItemId };
}

test("inventory purchase, wastage and stock ledger stay branch-scoped and idempotent", () => {
  const { db, tenantId, branchId, membershipId } = inventoryDatabase();
  try {
    const ingredientId = randomUUID();
    db.query("INSERT INTO inventory_ingredients(id,tenant_id,name,base_unit_id,default_low_stock_threshold_micros,created_by_membership_id) VALUES(?,?,?,'unit.g',6500000000,?)").run(ingredientId, tenantId, "Basmati Rice", membershipId);
    const supplierId = randomUUID();
    db.query("INSERT INTO inventory_suppliers(id,tenant_id,name) VALUES(?,?, 'Local Foods')").run(supplierId, tenantId);
    db.query(`INSERT INTO inventory_stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta_micros,entered_quantity_micros,unit_id,source_type,source_id,idempotency_key,note,created_by_membership_id)
      VALUES(?,?,?,?,'opening',5000000000,5000000000,'unit.g','opening','opening-1','opening-1','Opening stock',?)`).run(randomUUID(), tenantId, branchId, ingredientId, membershipId);
    const purchaseId = randomUUID();
    db.query("INSERT INTO inventory_purchases(id,tenant_id,branch_id,supplier_id,total_cost_paise,idempotency_key,request_hash,created_by_membership_id) VALUES(?,?,?,?,6000,'purchase-1','hash-1',?)").run(purchaseId, tenantId, branchId, supplierId, membershipId);
    db.query(`INSERT INTO inventory_purchase_items(id,tenant_id,branch_id,purchase_id,ingredient_id,unit_id,entered_quantity_micros,base_quantity_micros,unit_cost_paise,total_cost_paise)
      VALUES(?,?,?, ?,?,'unit.kg',2000000,2000000000,3000,6000)`).run(randomUUID(), tenantId, branchId, purchaseId, ingredientId);
    db.query(`INSERT INTO inventory_stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta_micros,entered_quantity_micros,unit_id,source_type,source_id,idempotency_key,note,created_by_membership_id)
      VALUES(?,?,?,?,'purchase',?,?,?,?,?,?,?,?)`).run(randomUUID(), tenantId, branchId, ingredientId, 2000000000, 2000000, "unit.kg", "purchase", `${purchaseId}:line-1`, `purchase:${purchaseId}:0`, "Purchase invoice", membershipId);
    db.query(`INSERT INTO inventory_stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta_micros,entered_quantity_micros,unit_id,source_type,source_id,idempotency_key,note,created_by_membership_id)
      VALUES(?,?,?,?,'wastage',-1000000000,1000000000,'unit.g','wastage','wastage-1','wastage-1','Expired rice',?)`).run(randomUUID(), tenantId, branchId, ingredientId, membershipId);
    const balance = db.query("SELECT SUM(quantity_delta_micros) AS onHand FROM inventory_stock_movements WHERE tenant_id=? AND branch_id=? AND ingredient_id=?").get(tenantId, branchId, ingredientId) as { onHand: number };
    expect(balance.onHand).toBe(6000000000);
    const low = db.query("SELECT CASE WHEN ? <= default_low_stock_threshold_micros THEN 1 ELSE 0 END AS low FROM inventory_ingredients WHERE id=?").get(balance.onHand, ingredientId) as { low: number };
    expect(low.low).toBe(1);
    expect(() => db.query(`INSERT INTO inventory_stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta_micros,entered_quantity_micros,unit_id,source_type,source_id,idempotency_key)
      VALUES(?,?,?,?,'wastage',-1,1,'unit.g','wastage','wastage-2','wastage-1')`).run(randomUUID(), tenantId, branchId, ingredientId)).toThrow();
    const otherBranch = randomUUID();
    db.query("INSERT INTO branches(id,tenant_id,slug,name) VALUES(?,?,'other','Other')").run(otherBranch, tenantId);
    db.query(`INSERT INTO inventory_stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta_micros,entered_quantity_micros,unit_id,source_type,source_id,idempotency_key)
      VALUES(?,?,?,?,'adjustment',1000000,1000000,'unit.g','adjustment','other-branch','other-branch')`).run(randomUUID(), tenantId, otherBranch, ingredientId);
    const mainBranchBalance = db.query("SELECT SUM(quantity_delta_micros) AS onHand FROM inventory_stock_movements WHERE tenant_id=? AND branch_id=? AND ingredient_id=?").get(tenantId, branchId, ingredientId) as { onHand: number };
    expect(mainBranchBalance.onHand).toBe(6000000000);
    const foreignTenant = randomUUID(); const foreignBranch = randomUUID();
    db.query("INSERT INTO tenants(id,slug,name,kind,email,currency) VALUES(?,?,?,'restaurant',?,'INR')").run(foreignTenant, `other-${foreignTenant}`, "Other Tenant", "other@inventory.test");
    db.query("INSERT INTO branches(id,tenant_id,slug,name) VALUES(?,?,'foreign','Foreign')").run(foreignBranch, foreignTenant);
    expect(() => db.query(`INSERT INTO inventory_stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta_micros,entered_quantity_micros,unit_id,source_type,source_id,idempotency_key)
      VALUES(?,?,?,?,'adjustment',100,100,'unit.g','adjustment','cross','cross')`).run(randomUUID(), tenantId, foreignBranch, ingredientId)).toThrow();
    const kitchenPermissions = db.query(`SELECT p.permission_key AS key FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id
      WHERE rp.role_id='role.kitchen' AND p.permission_key LIKE 'inventory.%' ORDER BY p.permission_key`).all() as Array<{ key: string }>;
    expect(kitchenPermissions.map((item) => item.key)).toEqual(["inventory.read", "inventory.wastage"]);
    const ownerPermissionCount = db.query(`SELECT COUNT(*) AS count FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id
      WHERE rp.role_id='role.owner' AND p.permission_key LIKE 'inventory.%'`).get() as { count: number };
    expect(ownerPermissionCount.count).toBe(4);
    expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
  } finally { db.close(); }
});

test("recipe requirements are snapshotted per order and consumption is deduplicated", () => {
  const { db, tenantId, branchId, membershipId, pointId, menuItemId } = inventoryDatabase();
  try {
    const ingredientId = randomUUID();
    db.query("INSERT INTO inventory_ingredients(id,tenant_id,name,base_unit_id,created_by_membership_id) VALUES(?,?,?,'unit.g',?)").run(ingredientId, tenantId, "Rice", membershipId);
    db.query(`INSERT INTO menu_item_recipes(id,tenant_id,menu_item_id,ingredient_id,unit_id,entered_quantity_micros,quantity_per_item_micros)
      VALUES(?,?,?,?,'unit.g',250000000,250000000)`).run(randomUUID(), tenantId, menuItemId, ingredientId);
    const defaultStage = db.query("SELECT deduction_stage AS stage FROM inventory_settings WHERE tenant_id=?").get(tenantId) as { stage: string };
    expect(defaultStage.stage).toBe("accepted");
    const orderId = randomUUID();
    db.query("INSERT INTO orders(id,tenant_id,service_point_id,order_number,idempotency_key,request_hash,total_paise) VALUES(?,?,?,?,?,?,?)").run(orderId, tenantId, pointId, 1, "order-1", "hash", 50000);
    db.query("INSERT INTO order_items(id,tenant_id,order_id,menu_item_id,item_name,quantity,unit_price_paise) VALUES(?,?,?,?,?,2,25000)").run(randomUUID(), tenantId, orderId, menuItemId, "Rice Bowl");
    db.query(`INSERT INTO order_inventory_requirements(id,tenant_id,branch_id,order_id,ingredient_id,base_unit_id,quantity_micros,deduction_stage)
      VALUES(?,?,?, ?,?,'unit.g',500000000,'accepted')`).run(randomUUID(), tenantId, branchId, orderId, ingredientId);
    db.query("UPDATE menu_item_recipes SET quantity_per_item_micros=1000000000 WHERE tenant_id=? AND menu_item_id=? AND ingredient_id=?").run(tenantId, menuItemId, ingredientId);
    const snapshot = db.query("SELECT quantity_micros AS quantity FROM order_inventory_requirements WHERE tenant_id=? AND order_id=? AND ingredient_id=?").get(tenantId, orderId, ingredientId) as { quantity: number };
    expect(snapshot.quantity).toBe(500000000);
    const movementSql = `INSERT OR IGNORE INTO inventory_stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta_micros,entered_quantity_micros,unit_id,source_type,source_id,idempotency_key,note)
      SELECT ?,?,?,?,'consumption',-?,?,'unit.g','order',?,?,'Recipe consumption' WHERE EXISTS(SELECT 1 FROM orders WHERE id=? AND tenant_id=? AND status='received')`;
    const key = `order:${orderId}:${ingredientId}:consumption`;
    db.query(movementSql).run(randomUUID(), tenantId, branchId, ingredientId, snapshot.quantity, snapshot.quantity, orderId, key, orderId, tenantId);
    db.query(movementSql).run(randomUUID(), tenantId, branchId, ingredientId, snapshot.quantity, snapshot.quantity, orderId, key, orderId, tenantId);
    const count = db.query("SELECT COUNT(*) AS count FROM inventory_stock_movements WHERE tenant_id=? AND source_type='order' AND source_id=?").get(tenantId, orderId) as { count: number };
    expect(count.count).toBe(1);
    const movement = db.query("SELECT quantity_delta_micros AS delta FROM inventory_stock_movements WHERE tenant_id=? AND source_type='order' AND source_id=?").get(tenantId, orderId) as { delta: number };
    expect(movement.delta).toBe(-500000000);
    expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
  } finally { db.close(); }
});

test("prepared deduction waits until the kitchen marks an order ready", () => {
  const { db, tenantId, branchId, membershipId, pointId, menuItemId } = inventoryDatabase();
  try {
    const ingredientId = randomUUID();
    db.query("INSERT INTO inventory_ingredients(id,tenant_id,name,base_unit_id,created_by_membership_id) VALUES(?,?,?,'unit.ml',?)").run(ingredientId, tenantId, "Milk", membershipId);
    db.query("INSERT INTO inventory_settings(tenant_id,deduction_stage) VALUES(?,'prepared') ON CONFLICT(tenant_id) DO UPDATE SET deduction_stage='prepared'").run(tenantId);
    db.query(`INSERT INTO menu_item_recipes(id,tenant_id,menu_item_id,ingredient_id,unit_id,entered_quantity_micros,quantity_per_item_micros)
      VALUES(?,?,?,?,'unit.ml',150000000,150000000)`).run(randomUUID(), tenantId, menuItemId, ingredientId);
    const orderId = randomUUID();
    db.query("INSERT INTO orders(id,tenant_id,service_point_id,order_number,idempotency_key,request_hash,total_paise) VALUES(?,?,?,?,?,?,?)").run(orderId, tenantId, pointId, 2, "order-2", "hash-2", 25000);
    db.query("INSERT INTO order_items(id,tenant_id,order_id,menu_item_id,item_name,quantity,unit_price_paise) VALUES(?,?,?,?,?,1,25000)").run(randomUUID(), tenantId, orderId, menuItemId, "Milk Bowl");
    db.query(`INSERT INTO order_inventory_requirements(id,tenant_id,branch_id,order_id,ingredient_id,base_unit_id,quantity_micros,deduction_stage)
      VALUES(?,?,?, ?,?,'unit.ml',150000000,'prepared')`).run(randomUUID(), tenantId, branchId, orderId, ingredientId);
    db.query("UPDATE inventory_settings SET deduction_stage='completed' WHERE tenant_id=?").run(tenantId);
    const orderStage = db.query("SELECT DISTINCT deduction_stage AS stage FROM order_inventory_requirements WHERE tenant_id=? AND order_id=?").get(tenantId, orderId) as { stage: string };
    expect(orderStage.stage).toBe("prepared");
    expect(db.query("SELECT COUNT(*) AS count FROM inventory_stock_movements WHERE tenant_id=? AND source_id=?").get(tenantId, orderId)).toEqual({ count: 0 });
    db.query("UPDATE orders SET status='ready' WHERE id=? AND tenant_id=? AND status='received'").run(orderId, tenantId);
    db.query(`INSERT OR IGNORE INTO inventory_stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta_micros,entered_quantity_micros,unit_id,source_type,source_id,idempotency_key,note)
      SELECT ?,?,?,?,'consumption',-150000000,150000000,'unit.ml','order',?,'order-2-milk','Recipe consumption'
      WHERE EXISTS(SELECT 1 FROM orders WHERE id=? AND tenant_id=? AND status='ready')`).run(randomUUID(), tenantId, branchId, ingredientId, orderId, orderId, tenantId);
    const movement = db.query("SELECT quantity_delta_micros AS delta FROM inventory_stock_movements WHERE tenant_id=? AND source_id=?").get(tenantId, orderId) as { delta: number };
    expect(movement.delta).toBe(-150000000);
  } finally { db.close(); }
});

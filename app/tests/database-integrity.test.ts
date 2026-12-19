import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

function database() {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  const directory = new URL("../migrations/", import.meta.url).pathname;
  for (const migration of readdirSync(directory).filter((file) => file.endsWith(".sql")).sort()) {
    const sql = readFileSync(join(directory, migration), "utf8");
    if (sql.replace(/--[^\n]*/g, "").trim()) db.exec(sql);
  }
  return db;
}

test("all migrations apply with foreign keys enabled and no orphaned rows", () => {
  const db = database();
  try {
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    const tables = db.query("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get() as {count:number};
    expect(tables.count).toBeGreaterThanOrEqual(90);
  } finally { db.close(); }
});

test("incremental upgrade from the live 0001-0002 baseline preserves existing tenant operations", () => {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  const directory = new URL("../migrations/", import.meta.url).pathname;
  const migrations = readdirSync(directory).filter((file) => file.endsWith(".sql")).sort();
  try {
    db.exec("CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT UNIQUE,applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)");
    for (const migration of migrations.slice(0, 2)) {
      const sql = readFileSync(join(directory, migration), "utf8");
      if (sql.replace(/--[^\n]*/g, "").trim()) db.exec(sql);
      db.query("INSERT INTO d1_migrations(name) VALUES(?)").run(migration);
    }

    // Representative pre-upgrade rows matching the currently observed base schema.
    const tenantId = randomUUID();
    const pointId = randomUUID();
    const categoryId = randomUUID();
    const itemId = randomUUID();
    const orderId = randomUUID();
    const orderItemId = randomUUID();
    const requestId = randomUUID();
    db.query("INSERT INTO tenants(id,slug,name,kind) VALUES(?,?,?,'restaurant')").run(tenantId, `upgrade-${tenantId}`, "Upgrade rehearsal tenant");
    db.query("INSERT INTO service_points(id,tenant_id,code,label,point_type) VALUES(?,?, 'T-01','Table 01','table')").run(pointId, tenantId);
    db.query("INSERT INTO menu_categories(id,tenant_id,name,sort_order) VALUES(?,?, 'Mains',1)").run(categoryId, tenantId);
    db.query("INSERT INTO menu_items(id,tenant_id,category_id,name,description,price_paise) VALUES(?,?,?,'Test meal','Existing menu row',12500)").run(itemId, tenantId, categoryId);
    db.query("INSERT INTO orders(id,tenant_id,service_point_id,order_number,notes,total_paise) VALUES(?,?,?,1,'Existing order',12500)").run(orderId, tenantId, pointId);
    db.query("INSERT INTO order_items(id,tenant_id,order_id,menu_item_id,item_name,quantity,unit_price_paise) VALUES(?,?,?,?, 'Test meal',1,12500)").run(orderItemId, tenantId, orderId, itemId);
    db.query("INSERT INTO service_requests(id,tenant_id,service_point_id,request_type,note) VALUES(?,?,?,'cleaning','Existing request')").run(requestId, tenantId, pointId);

    for (const migration of migrations.slice(2)) {
      const sql = readFileSync(join(directory, migration), "utf8");
      try {
        if (sql.replace(/--[^\n]*/g, "").trim()) db.exec(sql);
      } catch (error) {
        throw new Error(`Incremental migration failed at ${migration}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
      db.query("INSERT INTO d1_migrations(name) VALUES(?)").run(migration);
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    }

    expect(db.query("SELECT id,name,kind FROM tenants WHERE id=?").get(tenantId)).toEqual({ id: tenantId, name: "Upgrade rehearsal tenant", kind: "restaurant" });
    expect(db.query("SELECT id,code FROM service_points WHERE id=?").get(pointId)).toEqual({ id: pointId, code: "T-01" });
    expect(db.query("SELECT id,name,price_paise FROM menu_items WHERE id=?").get(itemId)).toEqual({ id: itemId, name: "Test meal", price_paise: 12500 });
    expect(db.query("SELECT id,notes,total_paise FROM orders WHERE id=?").get(orderId)).toMatchObject({ id: orderId, notes: "Existing order", total_paise: 12500 });
    expect(db.query("SELECT id,order_id,menu_item_id,quantity FROM order_items WHERE id=?").get(orderItemId)).toMatchObject({ id: orderItemId, order_id: orderId, menu_item_id: itemId, quantity: 1 });
    const existingRequest = db.query("SELECT id,request_type,note,updated_at,created_at FROM service_requests WHERE id=?").get(requestId) as { id: string; request_type: string; note: string; updated_at: string; created_at: string };
    expect(existingRequest).toMatchObject({ id: requestId, request_type: "cleaning", note: "Existing request", updated_at: existingRequest.created_at });
    expect(db.query("SELECT service_request_id,department,created_at,updated_at FROM department_tasks WHERE service_request_id=?").get(requestId)).toMatchObject({ service_request_id: requestId, department: "housekeeping", created_at: existingRequest.created_at, updated_at: existingRequest.created_at });
    const newRequestId = randomUUID();
    db.query("INSERT INTO service_requests(id,tenant_id,service_point_id,request_type,note) VALUES(?,?,?,'water','New request after upgrade')").run(newRequestId, tenantId, pointId);
    const newRequest = db.query("SELECT updated_at,created_at FROM service_requests WHERE id=?").get(newRequestId) as { updated_at: string; created_at: string };
    expect(newRequest.updated_at).toBe(newRequest.created_at);
    expect(db.query("SELECT COUNT(*) AS count FROM d1_migrations").get()).toEqual({ count: 38 });
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally { db.close(); }
});

test("tenant scope triggers reject cross-tenant service points, menu categories and order lines", () => {
  const db = database();
  try {
    const a=randomUUID(), b=randomUUID(), branchA=randomUUID(), branchB=randomUUID();
    db.query("INSERT INTO tenants(id,slug,name,kind) VALUES(?,?,'A','restaurant'),(?,?,'B','restaurant')").run(a,`a-${a}`,b,`b-${b}`);
    db.query("INSERT INTO branches(id,tenant_id,slug,name) VALUES(?,?,'main','A'),(?,?,'main','B')").run(branchA,a,branchB,b);
    const pointA=randomUUID(), pointB=randomUUID();
    db.query("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type) VALUES(?,?,?,'A1','A1','table'),(?,?,?,'B1','B1','table')").run(pointA,a,branchA,pointB,b,branchB);
    expect(()=>db.query("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type) VALUES(?,?,?,'BAD','Bad','table')").run(randomUUID(),a,branchB)).toThrow(/SERVICE_POINT_BRANCH_TENANT_MISMATCH/);
    const categoryA=randomUUID(), itemA=randomUUID(), itemB=randomUUID();
    db.query("INSERT INTO menu_categories(id,tenant_id,name) VALUES(?,?, 'A')").run(categoryA,a);
    expect(()=>db.query("INSERT INTO menu_items(id,tenant_id,category_id,name,price_paise) VALUES(?,?,?,'Bad',100)").run(randomUUID(),b,categoryA)).toThrow(/MENU_CATEGORY_TENANT_MISMATCH/);
    db.query("INSERT INTO menu_items(id,tenant_id,name,price_paise) VALUES(?,?,'A item',100),(?,?,'B item',100)").run(itemA,a,itemB,b);
    const orderA=randomUUID();
    db.query("INSERT INTO orders(id,tenant_id,service_point_id,order_number) VALUES(?,?,?,1)").run(orderA,a,pointA);
    expect(()=>db.query("INSERT INTO order_items(id,tenant_id,order_id,menu_item_id,item_name,quantity,unit_price_paise) VALUES(?,?,?,?,'Foreign item',1,100)").run(randomUUID(),a,orderA,itemB)).toThrow(/ORDER_ITEM_RELATED_TENANT_MISMATCH/);
    expect(()=>db.query("INSERT INTO orders(id,tenant_id,service_point_id,order_number) VALUES(?,?,?,2)").run(randomUUID(),a,pointB)).toThrow(/ORDER_RELATED_TENANT_MISMATCH/);
  } finally { db.close(); }
});

test("tenant-owned order, menu and service queues use dedicated composite indexes", () => {
  const db = database();
  try {
    for (const [name, table] of [["idx_order_items_tenant_order","order_items"],["idx_menu_categories_tenant_sort","menu_categories"],["idx_orders_tenant_point_status_created","orders"],["idx_service_requests_tenant_point_status","service_requests"]]) {
      const row=db.query("SELECT tbl_name FROM sqlite_master WHERE type='index' AND name=?").get(name) as {tbl_name:string}|null;
      expect(row?.tbl_name).toBe(table);
    }
    const plan=(db.query("EXPLAIN QUERY PLAN SELECT * FROM order_items WHERE tenant_id=? AND order_id=?").all("tenant","order") as Array<{detail:string}>).map((row)=>row.detail).join(" ");
    expect(plan).toContain("idx_order_items_tenant_order");
  } finally { db.close(); }
});

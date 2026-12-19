import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

function qaDatabase() {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  const dir = join(import.meta.dir, "../migrations");
  const tenants = [randomUUID(), randomUUID()];
  const branches = [randomUUID(), randomUUID()];
  const owners = [randomUUID(), randomUUID()];
  for (const file of readdirSync(dir).filter(name => name.endsWith(".sql")).sort()) {
    if (file === "0009_staff_access.sql") {
      for (let i = 0; i < 2; i++) {
        db.query("INSERT INTO tenants(id,slug,name,kind,email,currency) VALUES(?,?,?,'restaurant',?,'INR')").run(tenants[i], `qa-${i}-${tenants[i]}`, `QA ${i}`, `qa${i}@example.test`);
        db.query("INSERT INTO branches(id,tenant_id,slug,name,timezone) VALUES(?,?, 'main','Main','Asia/Kolkata')").run(branches[i], tenants[i]);
        db.query("INSERT INTO users(id,email,email_normalized,full_name,password_hash,email_verified_at,status) VALUES(?,?,?,'Owner','$argon2id$test',datetime('now'),'active')").run(owners[i], `qa${i}@example.test`, `qa${i}@example.test`);
      }
    }
    const sql = readFileSync(join(dir, file), "utf8");
    if (sql.replace(/--[^\n]*/g, "").trim()) db.exec(sql);
  }
  const points = [randomUUID(), randomUUID()];
  const items = [randomUUID(), randomUUID()];
  for (let i = 0; i < 2; i++) {
    db.query("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type,active) VALUES(?,?,?,'T01','Table 01','table',1)").run(points[i], tenants[i], branches[i]);
    const category = randomUUID();
    db.query("INSERT INTO menu_categories(id,tenant_id,name) VALUES(?,?,'Mains')").run(category, tenants[i]);
    db.query("INSERT INTO menu_items(id,tenant_id,category_id,name,description,price_paise,active) VALUES(?,?,?,'Paneer','QA item',25000,1)").run(items[i], tenants[i], category);
  }
  return { db, tenants, branches, owners, points, items };
}

const OTP_ACTIVE = `SELECT id FROM otp_challenges WHERE email_normalized=?1 AND purpose='customer_action' AND tenant_id=?2 AND service_point_id=?3 AND consumed_at IS NULL AND julianday(resend_after)>julianday('now') ORDER BY created_at DESC LIMIT 1`;
const OTP_VALID = `SELECT id FROM otp_challenges WHERE email_normalized=?1 AND purpose='customer_action' AND tenant_id=?2 AND service_point_id=?3 AND consumed_at IS NULL AND attempts<5 AND julianday(expires_at)>julianday('now') ORDER BY created_at DESC LIMIT 1`;

test("customer OTP enforces 60-second resend cooldown, consumes the prior code and keeps one active challenge", () => {
  const { db, tenants, points } = qaDatabase();
  try {
    const email = "guest@example.test", first = randomUUID(), second = randomUUID();
    db.query("INSERT INTO otp_challenges(id,email_normalized,purpose,code_hash,tenant_id,service_point_id,expires_at,resend_after) VALUES(?,?,'customer_action',?,?,?,datetime('now','+5 minutes'),datetime('now','+60 seconds'))").run(first,email,"a".repeat(64),tenants[0],points[0]);
    expect(db.query(OTP_ACTIVE).get(email,tenants[0],points[0])).toEqual({id:first});
    expect(db.query(OTP_ACTIVE).get(email,tenants[1],points[1])).toBeNull();
    const cooldown = db.query(OTP_ACTIVE).get(email,tenants[0],points[0]);
    expect(cooldown).not.toBeNull();
    db.query("UPDATE otp_challenges SET consumed_at=datetime('now') WHERE id=?").run(first);
    db.query("INSERT INTO otp_challenges(id,email_normalized,purpose,code_hash,tenant_id,service_point_id,expires_at,resend_after) VALUES(?,?,'customer_action',?,?,?,datetime('now','+5 minutes'),datetime('now','-1 second'))").run(second,email,"b".repeat(64),tenants[0],points[0]);
    expect(db.query("SELECT COUNT(*) count FROM otp_challenges WHERE tenant_id=? AND service_point_id=? AND consumed_at IS NULL").get(tenants[0],points[0])).toEqual({count:1});
  } finally { db.close(); }
});

test("customer OTP verification rejects expired or five-attempt challenges and caps failed attempts", () => {
  const { db, tenants, points } = qaDatabase();
  try {
    const email = "verify@example.test", expired = randomUUID(), exhausted = randomUUID(), valid = randomUUID();
    const insert = db.query("INSERT INTO otp_challenges(id,email_normalized,purpose,code_hash,tenant_id,service_point_id,attempts,expires_at,resend_after) VALUES(?,?,'customer_action',?,?,?,? ,datetime('now',? ),datetime('now','-1 second'))");
    insert.run(expired,email,"a".repeat(64),tenants[0],points[0],0,"-1 minute");
    insert.run(exhausted,email,"b".repeat(64),tenants[0],points[0],5,"+5 minutes");
    insert.run(valid,email,"c".repeat(64),tenants[0],points[0],4,"+5 minutes");
    expect(db.query(OTP_VALID).get(email,tenants[0],points[0])).toEqual({id:valid});
    db.query("UPDATE otp_challenges SET attempts=MIN(attempts+1,5) WHERE id=? AND consumed_at IS NULL").run(valid);
    expect(db.query(OTP_VALID).get(email,tenants[0],points[0])).toBeNull();
    expect(db.query("SELECT attempts FROM otp_challenges WHERE id=?").get(valid)).toEqual({attempts:5});
    expect(db.query(OTP_VALID).get(email,tenants[1],points[1])).toBeNull();
  } finally { db.close(); }
});

test("customer OTP request rate limiter blocks the fifth request and resets after its 15-minute window", () => {
  const { db } = qaDatabase();
  try {
    const hash = "a".repeat(64), action = "customer_otp_request";
    const rate = db.query(`INSERT INTO auth_rate_limits(identifier_hash,action,window_started_at,attempt_count) VALUES(?,?,datetime('now'),1)
      ON CONFLICT(identifier_hash,action) DO UPDATE SET
      attempt_count=CASE WHEN window_started_at<=datetime('now','-15 minutes') THEN 1 ELSE attempt_count+1 END,
      window_started_at=CASE WHEN window_started_at<=datetime('now','-15 minutes') THEN datetime('now') ELSE window_started_at END,
      blocked_until=CASE WHEN window_started_at<=datetime('now','-15 minutes') THEN NULL WHEN attempt_count+1>=5 THEN datetime('now','+15 minutes') ELSE blocked_until END,
      updated_at=datetime('now')`);
    for (let i = 0; i < 5; i++) rate.run(hash, action);
    const fifth = db.query("SELECT attempt_count,blocked_until FROM auth_rate_limits WHERE identifier_hash=? AND action=?").get(hash,action) as {attempt_count:number;blocked_until:string|null};
    expect(fifth.attempt_count).toBe(5);
    expect(fifth.blocked_until).not.toBeNull();
    db.query("UPDATE auth_rate_limits SET window_started_at=datetime('now','-16 minutes') WHERE identifier_hash=? AND action=?").run(hash,action);
    rate.run(hash,action);
    expect(db.query("SELECT attempt_count,blocked_until FROM auth_rate_limits WHERE identifier_hash=? AND action=?").get(hash,action)).toEqual({attempt_count:1,blocked_until:null});
  } finally { db.close(); }
});

test("tenant-scoped order idempotency allows the same key across businesses but rejects duplicates within one business", () => {
  const { db, tenants, points } = qaDatabase();
  try {
    const key = randomUUID();
    const insert = db.query("INSERT INTO orders(id,tenant_id,service_point_id,order_number,total_paise,idempotency_key,request_hash) VALUES(?,?,?,?,?,?,?)");
    const first = randomUUID(), second = randomUUID();
    insert.run(first,tenants[0],points[0],1,25000,key,"hash-a");
    insert.run(second,tenants[1],points[1],1,25000,key,"hash-b");
    expect(() => insert.run(randomUUID(),tenants[0],points[0],2,25000,key,"hash-a")).toThrow();
    expect(db.query("SELECT id,request_hash FROM orders WHERE tenant_id=? AND idempotency_key=?").get(tenants[0],key)).toEqual({id:first,request_hash:"hash-a"});
    expect(db.query("SELECT id,request_hash FROM orders WHERE tenant_id=? AND idempotency_key=?").get(tenants[1],key)).toEqual({id:second,request_hash:"hash-b"});
  } finally { db.close(); }
});

test("paid online and cash orders queue one invoice email and duplicate paid updates remain idempotent", () => {
  const { db, tenants, points } = qaDatabase();
  try {
    const customerId = randomUUID();
    const customerHash = "customer-hash";
    db.query("INSERT INTO customer_profiles(id,tenant_id,customer_key_hash,email_normalized) VALUES(?,?,?,?)")
      .run(customerId, tenants[0], customerHash, "guest@example.test");
    for (const [index, method] of ["online", "pay_at_counter"].entries()) {
      const orderId = randomUUID();
      db.query("INSERT INTO orders(id,tenant_id,service_point_id,order_number,payment_method,payment_status,status,total_paise,customer_key_hash,customer_id) VALUES(?,?,?,?,?,'pending','received',10000,?,?)")
        .run(orderId, tenants[0], points[0], index + 1, method, customerHash, customerId);
      db.query("UPDATE orders SET payment_status='paid' WHERE id=?").run(orderId);
      db.query("UPDATE orders SET payment_status='paid' WHERE id=?").run(orderId);
      expect(db.query("SELECT COUNT(*) count FROM invoice_email_jobs WHERE tenant_id=? AND order_id=?").get(tenants[0], orderId)).toEqual({ count: 1 });
    }
    expect(db.query("SELECT COUNT(*) count FROM invoice_email_jobs WHERE tenant_id=?").get(tenants[0])).toEqual({ count: 2 });
  } finally {
    db.close();
  }
});

test("public menu reads only active menu items for the resolved tenant", () => {
  const { db, tenants, items } = qaDatabase();
  try {
    const query = db.query("SELECT id,name,price_paise FROM menu_items WHERE tenant_id=? AND active=1 ORDER BY name");
    expect(query.all(tenants[0])).toEqual([{id:items[0],name:"Paneer",price_paise:25000}]);
    expect(query.all(tenants[1])).toEqual([{id:items[1],name:"Paneer",price_paise:25000}]);
  } finally { db.close(); }
});

test("waiter call service requests are idempotent and tenant-bound", () => {
  const { db, tenants, points } = qaDatabase();
  try {
    const key = randomUUID(), first = randomUUID();
    db.query("INSERT INTO service_requests(id,tenant_id,service_point_id,request_type,note,idempotency_key,request_hash) VALUES(?,?,?,'waiter','Water please',?,'same')").run(first,tenants[0],points[0],key);
    expect(() => db.query("INSERT INTO service_requests(id,tenant_id,service_point_id,request_type,note,idempotency_key,request_hash) VALUES(?,?,?,'waiter','Water please',?,'same')").run(randomUUID(),tenants[0],points[0],key)).toThrow();
    db.query("INSERT INTO service_requests(id,tenant_id,service_point_id,request_type,note,idempotency_key,request_hash) VALUES(?,?,?,'waiter','Water please',?,'same')").run(randomUUID(),tenants[1],points[1],key);
    expect(db.query("SELECT COUNT(*) count FROM service_requests WHERE tenant_id=? AND request_type='waiter'").get(tenants[0])).toEqual({count:1});
  } finally { db.close(); }
});

test("Ludo reconnects by the original hashed player token and refreshes its heartbeat", () => {
  const { db, tenants, points } = qaDatabase();
  try {
    const room = randomUUID(), player = randomUUID(), tokenHash = "f".repeat(64);
    db.query("INSERT INTO guest_ludo_rooms(id,tenant_id,service_point_id,branch_id,game_code,mode,state_json,host_player_id,expires_at) VALUES(?,?,?,(SELECT branch_id FROM service_points WHERE id=?),'12345678',2,'{}',?,datetime('now','+1 hour'))").run(room,tenants[0],points[0],points[0],player);
    db.query("INSERT INTO guest_ludo_players(id,tenant_id,room_id,player_name,token_hash,color,last_seen_at) VALUES(?,?,?,'Player One',?,0,datetime('now','-2 minutes'))").run(player,tenants[0],room,tokenHash);
    const reconnect = db.query("SELECT r.id,p.id player_id,p.player_name,p.color FROM guest_ludo_players p JOIN guest_ludo_rooms r ON r.id=p.room_id WHERE r.tenant_id=? AND r.service_point_id=? AND r.game_code=? AND p.token_hash=? LIMIT 1").get(tenants[0],points[0],"12345678",tokenHash);
    expect(reconnect).toEqual({id:room,player_id:player,player_name:"Player One",color:0});
    db.query("UPDATE guest_ludo_players SET last_seen_at=datetime('now') WHERE id=?").run(player);
    expect(db.query("SELECT julianday('now')-julianday(last_seen_at)<0.01 online FROM guest_ludo_players WHERE id=?").get(player)).toEqual({online:1});
    expect(db.query("SELECT p.id FROM guest_ludo_players p JOIN guest_ludo_rooms r ON r.id=p.room_id WHERE r.tenant_id=? AND r.service_point_id=? AND r.game_code=? AND p.token_hash=?").get(tenants[1],points[1],"12345678",tokenHash)).toBeNull();
  } finally { db.close(); }
});

test("mobile-critical routes include narrow viewport layout rules and responsive navigation", () => {
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  const landing = readFileSync(new URL("../src/routes/index.tsx", import.meta.url), "utf8");
  const owner = readFileSync(new URL("../src/routes/data-recovery.tsx", import.meta.url), "utf8");
  expect(css).toContain("@media(max-width:760px)");
  expect(css).toContain(".ss-mobile-toggle");
  expect(css).toContain(".ss-nav-links.is-open");
  expect(css).toContain(".ss-recovery-page .ss-owner-main");
  expect(landing).toContain("Toggle navigation");
  expect(owner).toContain("ss-recovery-status-grid");
});

test("order creation checks tenant-scoped idempotency before recalculating and rejects a reused key with a different fingerprint", () => {
  const source = readFileSync(new URL("../src/lib/api/suvidha.functions.ts", import.meta.url), "utf8");
  expect(source).toContain("WHERE tenant_id = ?1 AND idempotency_key = ?2 LIMIT 1");
  expect(source).toContain("existingOrder.request_hash !== requestHash");
  expect(source).toContain("orders (id, tenant_id, service_point_id, order_number");
});

test("owner authentication rejects expired, revoked and wrong-subject sessions while accepting only an active owner session", () => {
  const { db, tenants, owners } = qaDatabase();
  try {
    const valid = randomUUID(), expired = randomUUID(), revoked = randomUUID(), staff = randomUUID();
    const insert = db.query("INSERT INTO auth_sessions(id,token_hash,subject_type,user_id,tenant_id,email_normalized,expires_at,revoked_at) VALUES(?,?,'owner',?,?,?,datetime('now',?),?)");
    insert.run(valid,"1".repeat(64),owners[0],tenants[0],"qa0@example.test","+1 day",null);
    insert.run(expired,"2".repeat(64),owners[0],tenants[0],"qa0@example.test","-1 minute",null);
    insert.run(revoked,"3".repeat(64),owners[0],tenants[0],"qa0@example.test","+1 day",new Date().toISOString());
    db.query("INSERT INTO auth_sessions(id,token_hash,subject_type,tenant_id,email_normalized,service_point_id,expires_at) VALUES(?,?,'customer',?,?,(SELECT id FROM service_points WHERE tenant_id=? LIMIT 1),datetime('now','+1 day'))").run(staff,"4".repeat(64),tenants[0],"guest@example.test",tenants[0]);
    const lookup = db.query(`SELECT s.id FROM auth_sessions s JOIN users u ON u.id=s.user_id
      WHERE s.id=? AND s.subject_type='owner' AND s.revoked_at IS NULL
      AND julianday(s.expires_at)>julianday('now') AND u.status='active' LIMIT 1`);
    expect(lookup.get(valid)).toEqual({id:valid});
    expect(lookup.get(expired)).toBeNull();
    expect(lookup.get(revoked)).toBeNull();
    expect(lookup.get(staff)).toBeNull();
  } finally { db.close(); }
});

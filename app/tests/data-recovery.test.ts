import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { EXCLUDED_COLUMNS, EXPORT_TABLES } from "../src/lib/data-export-policy";

function migratedDb() {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  for (const file of readdirSync(join(import.meta.dir, "../migrations")).filter(name => name.endsWith(".sql")).sort()) {
    const sql = readFileSync(join(import.meta.dir, "../migrations", file), "utf8");
    if (sql.replace(/--.*$/gm, "").trim()) db.exec(sql);
  }
  return db;
}

test("every exported table exists and is tenant scoped", () => {
  const db = migratedDb();
  try {
    for (const table of EXPORT_TABLES) {
      const exists = db.query("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table) as { name: string } | null;
      expect(exists?.name, table).toBe(table);
      const columns = db.query(`PRAGMA table_info("${table}")`).all() as { name: string }[];
      expect(columns.some(column => column.name === "tenant_id"), table).toBe(true);
      expect(() => db.query(`SELECT * FROM "${table}" WHERE tenant_id=? ORDER BY rowid LIMIT ? OFFSET ?`).all("test-tenant", 250, 0), table).not.toThrow();
    }
  } finally { db.close(); }
});

test("authentication, OTP, gateway credentials and participant bearer tokens are never exported", () => {
  for (const forbidden of ["auth_sessions", "otp_challenges", "payment_gateway_accounts", "group_order_participants", "guest_game_players", "guest_ludo_players", "guest_memory_players", "group_order_join_attempts", "guest_game_join_attempts"]) {
    expect(EXPORT_TABLES).not.toContain(forbidden);
  }
  for (const column of ["token_hash", "qr_token_hash", "customer_key_hash", "credentials_ciphertext", "code_hash", "request_hash", "idempotency_key", "join_code"]) {
    expect(EXCLUDED_COLUMNS.has(column)).toBe(true);
  }
});

test("export endpoints require owner sessions, active export ids and record completion/failure audits", () => {
  const source = readFileSync(join(import.meta.dir, "../src/lib/api/data-recovery.functions.ts"), "utf8");
  expect(source).toContain("getOwnerSession(request, DB)");
  expect(source).toContain("r.role_key='owner'");
  expect(source).toContain("data.export_started");
  expect(source).toContain("data.export_completed");
  expect(source).toContain("data.export_failed");
  expect(source).toContain("This export session is not valid for this business.");
  expect(source).toContain('setResponseHeader("Cache-Control", "private, no-store, max-age=0")');
});

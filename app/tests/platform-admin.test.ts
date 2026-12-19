import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

function platformDatabase() {
  const db = new Database(":memory:"); db.exec("PRAGMA foreign_keys=ON");
  const dir = new URL("../migrations/", import.meta.url).pathname;
  const tenantId = randomUUID(), branchId = randomUUID(), userId = randomUUID();
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".sql")).sort()) {
    if (file === "0009_staff_access.sql") {
      db.query("INSERT INTO tenants(id,slug,name,kind,email,currency) VALUES(?,?,?,'restaurant',?,'INR')").run(tenantId, `platform-${tenantId}`, "Platform Test", "owner@platform.test");
      db.query("INSERT INTO branches(id,tenant_id,slug,name) VALUES(?,?,'main','Main')").run(branchId, tenantId);
      db.query("INSERT INTO users(id,email,email_normalized,full_name,password_hash,email_verified_at,status) VALUES(?,?,?,'Platform Owner','$argon2id$test',datetime('now'),'active')").run(userId, "owner@platform.test", "owner@platform.test");
    }
    const sql = readFileSync(join(dir,file),"utf8"); if(sql.replace(/--[^\n]*/g,"").trim())db.exec(sql);
  }
  return {db,tenantId,branchId,userId};
}

test("platform admin identities and sessions are separate from tenant memberships",()=>{
  const {db,userId}=platformDatabase();
  try{
    expect(db.query("SELECT COUNT(*) count FROM platform_admins").get()).toEqual({count:0});
    const adminId=randomUUID();
    db.query("INSERT INTO platform_admins(id,user_id,reason) VALUES(?,?, 'Provisioned by platform operator')").run(adminId,userId);
    db.query("INSERT INTO platform_admin_sessions(id,token_hash,user_id,expires_at) VALUES(?,?,?,datetime('now','+4 hours'))").run(randomUUID(),"a".repeat(64),userId);
    const session=db.query("SELECT COUNT(*) count FROM platform_admin_sessions s JOIN platform_admins a ON a.user_id=s.user_id AND a.status='active' WHERE s.user_id=? AND s.revoked_at IS NULL").get(userId) as {count:number};
    expect(session.count).toBe(1);
    expect(()=>db.query("INSERT INTO platform_admins(id,user_id) VALUES(?,?)").run(randomUUID(),userId)).toThrow();
    db.query("UPDATE platform_admins SET status='suspended' WHERE user_id=?").run(userId);
    const accessible=db.query("SELECT COUNT(*) count FROM platform_admin_sessions s JOIN platform_admins a ON a.user_id=s.user_id AND a.status='active' WHERE s.user_id=? AND s.revoked_at IS NULL").get(userId) as {count:number};
    expect(accessible.count).toBe(0);
  }finally{db.close();}
});

test("platform overview separates seeded demo tenants and audited status actions are tenant-bound",()=>{
  const {db,tenantId,userId}=platformDatabase();
  try{
    const demos=db.query("SELECT COUNT(*) count FROM tenants WHERE is_demo=1").get() as {count:number};
    expect(demos.count).toBe(2);
    const realCounts=db.query("SELECT COUNT(*) count FROM tenants WHERE is_demo=0").get() as {count:number};
    expect(realCounts.count).toBe(1);
    const adminId=randomUUID();db.query("INSERT INTO platform_admins(id,user_id) VALUES(?,?)").run(adminId,userId);
    const updated=db.query("UPDATE tenants SET status='suspended',updated_at=datetime('now') WHERE id=? AND status='active' AND is_demo=0").run(tenantId);
    expect(updated.changes).toBe(1);
    db.query(`INSERT INTO audit_logs(id,tenant_id,actor_user_id,action,entity_type,entity_id,metadata_json)
      VALUES(?,?,?,'platform.tenant.suspended','tenant',?,'{"reason":"policy review"}')`).run(randomUUID(),tenantId,userId,tenantId);
    const audit=db.query("SELECT action,tenant_id,actor_user_id FROM audit_logs WHERE entity_id=? AND action='platform.tenant.suspended'").get(tenantId) as {action:string;tenant_id:string;actor_user_id:string};
    expect(audit).toEqual({action:"platform.tenant.suspended",tenant_id:tenantId,actor_user_id:userId});
    const demoId=db.query("SELECT id FROM tenants WHERE is_demo=1 LIMIT 1").get() as {id:string};
    expect(db.query("UPDATE tenants SET status='suspended' WHERE id=? AND is_demo=0").run(demoId.id).changes).toBe(0);
    expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
  }finally{db.close();}
});

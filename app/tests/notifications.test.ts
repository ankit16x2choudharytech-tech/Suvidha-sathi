import {expect,test} from "bun:test";
import {Database} from "bun:sqlite";
import {randomUUID} from "node:crypto";
import {readdirSync,readFileSync} from "node:fs";
import {join} from "node:path";

function notificationDb(){
 const db=new Database(":memory:");db.exec("PRAGMA foreign_keys=ON");const dir=new URL("../migrations/",import.meta.url).pathname;const tenant=randomUUID(),branch=randomUUID(),otherBranch=randomUUID(),owner=randomUUID();
 for(const file of readdirSync(dir).filter(x=>x.endsWith(".sql")).sort()){
  if(file==="0009_staff_access.sql"){
   db.query("INSERT INTO tenants(id,slug,name,kind,email,currency) VALUES(?,?,?,'both',?,'INR')").run(tenant,`notify-${tenant}`,"Notifications QA",`owner-${tenant}@test.local`);
   db.query("INSERT INTO branches(id,tenant_id,slug,name) VALUES(?,?,'main','Main'),(?,?,'other','Other')").run(branch,tenant,otherBranch,tenant);
   db.query("INSERT INTO users(id,email,email_normalized,full_name,password_hash,email_verified_at,status) VALUES(?,?,?,'Owner','hash',datetime('now'),'active')").run(owner,`owner-${tenant}@test.local`,`owner-${tenant}@test.local`);
  }
  const sql=readFileSync(join(dir,file),"utf8");if(sql.replace(/--[^\n]*/g,"").trim())db.exec(sql);
 }
 const memberships:Record<string,string>={};
 for(const roleKey of ["owner","kitchen","waiter","housekeeping","maintenance","reception"]){
  let user=owner;
  if(roleKey!=="owner"){user=randomUUID();db.query("INSERT INTO users(id,email,email_normalized,full_name,password_hash,email_verified_at,status) VALUES(?,?,?,?,'hash',datetime('now'),'active')").run(user,`${roleKey}-${tenant}@test.local`,`${roleKey}-${tenant}@test.local`,roleKey);}
  const membership=randomUUID();memberships[roleKey]=membership;
  const role=db.query("SELECT id FROM roles WHERE role_key=? AND (tenant_id IS NULL OR tenant_id=?) ORDER BY tenant_id IS NOT NULL LIMIT 1").get(roleKey,tenant) as {id:string};
  db.query("INSERT INTO tenant_memberships(id,tenant_id,user_id,role_id,branch_id,status,joined_at) VALUES(?,?,?,?,?,'active',datetime('now'))").run(membership,tenant,user,role.id,roleKey==="owner"?null:branch);
 }
 const otherUser=randomUUID(),otherMembership=randomUUID(),waiterRole=db.query("SELECT id FROM roles WHERE role_key='waiter' AND tenant_id IS NULL").get() as {id:string};
 db.query("INSERT INTO users(id,email,email_normalized,full_name,password_hash,email_verified_at,status) VALUES(?,?,?,'Other waiter','hash',datetime('now'),'active')").run(otherUser,`other-${tenant}@test.local`,`other-${tenant}@test.local`);
 db.query("INSERT INTO tenant_memberships(id,tenant_id,user_id,role_id,branch_id,status,joined_at) VALUES(?,?,?,?,?,'active',datetime('now'))").run(otherMembership,tenant,otherUser,waiterRole.id,otherBranch);
 return {db,tenant,branch,otherBranch,memberships,otherMembership};
}

test("notification schema enforces tenant-scoped inbox deduplication and read state",()=>{
 const {db,tenant,branch,memberships}=notificationDb();try{
  const id=randomUUID();db.query("INSERT INTO notifications(id,tenant_id,branch_id,recipient_membership_id,event_key,event_type,title,body) VALUES(?,?,?,?,'order:new:1','new_order','New order','Order arrived')").run(id,tenant,branch,memberships.kitchen);
  db.query("INSERT OR IGNORE INTO notifications(id,tenant_id,branch_id,recipient_membership_id,event_key,event_type,title,body) VALUES(?,?,?,?,'order:new:1','new_order','Duplicate','Duplicate')").run(randomUUID(),tenant,branch,memberships.kitchen);
  expect(db.query("SELECT COUNT(*) AS count FROM notifications WHERE tenant_id=? AND recipient_membership_id=? AND event_key='order:new:1'").get(tenant,memberships.kitchen)).toEqual({count:1});
  db.query("UPDATE notifications SET read_at=datetime('now') WHERE id=? AND tenant_id=? AND recipient_membership_id=?").run(id,tenant,memberships.kitchen);
  expect(db.query("SELECT read_at IS NOT NULL AS isRead FROM notifications WHERE id=?").get(id)).toEqual({isRead:1});
 }finally{db.close();}
});

test("notification fan-out query includes only active same-branch or global owner memberships with matching roles",()=>{
 const {db,tenant,branch,memberships,otherMembership}=notificationDb();try{
  const rows=db.query(`SELECT m.id FROM tenant_memberships m JOIN roles r ON r.id=m.role_id JOIN users u ON u.id=m.user_id JOIN tenants t ON t.id=m.tenant_id
   WHERE m.tenant_id=? AND m.status='active' AND u.status='active' AND t.status='active' AND (m.branch_id=? OR m.branch_id IS NULL)
    AND r.role_key IN ('owner','kitchen','waiter') ORDER BY m.id`).all(tenant,branch) as Array<{id:string}>;
  expect(rows.map(x=>x.id).sort()).toEqual([memberships.owner,memberships.kitchen,memberships.waiter].sort());
  expect(rows.some(x=>x.id===otherMembership)).toBe(false);
 }finally{db.close();}
});

test("email outbox is created only for an opted-in recipient and retains bounded retry state",()=>{
 const {db,tenant,branch,memberships}=notificationDb();try{
  const notificationId=randomUUID();db.query("INSERT INTO notification_preferences(membership_id,tenant_id,email_enabled,browser_enabled) VALUES(?,?,1,1)").run(memberships.kitchen,tenant);
  db.query("INSERT INTO notifications(id,tenant_id,branch_id,recipient_membership_id,event_key,event_type,title,body) VALUES(?,?,?,?,'reservation:new:1','new_reservation','Reservation','New booking')").run(notificationId,tenant,branch,memberships.kitchen);
  db.query(`INSERT INTO notification_email_outbox(id,tenant_id,notification_id,recipient_membership_id) SELECT ?,?,?,? FROM notification_preferences np JOIN notifications n ON n.id=? AND n.tenant_id=? AND n.recipient_membership_id=? WHERE np.membership_id=? AND np.tenant_id=? AND np.email_enabled=1`).run(randomUUID(),tenant,notificationId,memberships.kitchen,notificationId,tenant,memberships.kitchen,memberships.kitchen,tenant);
  expect(db.query("SELECT status,attempts FROM notification_email_outbox WHERE notification_id=?").get(notificationId)).toEqual({status:"queued",attempts:0});
  expect(db.query("SELECT voice_enabled AS voiceEnabled FROM notification_preferences WHERE membership_id=?").get(memberships.kitchen)).toEqual({voiceEnabled:0});
  db.query("UPDATE notification_email_outbox SET status='failed',attempts=1,failure_code='PROVIDER_DELIVERY_FAILED',next_attempt_at=datetime('now','+5 minutes') WHERE notification_id=?").run(notificationId);
  expect(db.query("SELECT status,attempts,failure_code FROM notification_email_outbox WHERE notification_id=?").get(notificationId)).toEqual({status:"failed",attempts:1,failure_code:"PROVIDER_DELIVERY_FAILED"});
  expect(()=>db.query("INSERT INTO notification_email_outbox(id,tenant_id,notification_id,recipient_membership_id,attempts) VALUES(?,?,?,?,4)").run(randomUUID(),tenant,notificationId,memberships.kitchen)).toThrow();
 }finally{db.close();}
});

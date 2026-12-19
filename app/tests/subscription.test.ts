import { expect,test } from "bun:test";
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { readdirSync,readFileSync } from "node:fs";
import { join } from "node:path";

function createSubscriptionDatabase(){
 const db=new Database(":memory:");db.exec("PRAGMA foreign_keys=ON");
 const tenantId=randomUUID(),branchId=randomUUID(),ownerId=randomUUID();
 const dir=new URL("../migrations/",import.meta.url).pathname;
 for(const file of readdirSync(dir).filter(name=>name.endsWith(".sql")).sort()){
  if(file==="0009_staff_access.sql"){
   db.query("INSERT INTO tenants(id,slug,name,kind,email,currency) VALUES(?,?,?,'restaurant',?,'INR')").run(tenantId,`subscription-${tenantId}`,"Subscription QA","owner@subscription.test");
   db.query("INSERT INTO branches(id,tenant_id,slug,name) VALUES(?,?,'main','Main')").run(branchId,tenantId);
   db.query("INSERT INTO users(id,email,email_normalized,full_name,password_hash,email_verified_at,status) VALUES(?,?,?,'Owner','hash',datetime('now'),'active')").run(ownerId,"owner@subscription.test","owner@subscription.test");
  }
  const sql=readFileSync(join(dir,file),"utf8");if(sql.replace(/--[^\n]*/g,"").trim())db.exec(sql);
 }
 return {db,tenantId,branchId,ownerId};
}

test("four commercial plans are configurable, unpriced by default, and existing tenants are grandfathered",()=>{
 const {db,tenantId}=createSubscriptionDatabase();
 try{
  const plans=db.query("SELECT plan_key,price_paise,is_public,is_active FROM subscription_plans ORDER BY sort_order").all() as Array<{plan_key:string;price_paise:number|null;is_public:number;is_active:number}>;
  expect(plans.map(plan=>plan.plan_key)).toEqual(["legacy","starter","growth","professional","enterprise"]);
  expect(plans.filter(plan=>plan.plan_key!=="legacy").every(plan=>plan.price_paise===null)).toBe(true);
  expect(plans.find(plan=>plan.plan_key==="legacy")).toMatchObject({is_public:0,is_active:1});
  const sub=db.query("SELECT s.status,p.plan_key FROM tenant_subscriptions s JOIN subscription_plans p ON p.id=s.plan_id WHERE s.tenant_id=?").get(tenantId) as {status:string;plan_key:string};
  expect(sub).toEqual({status:"grandfathered",plan_key:"legacy"});
  expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
 }finally{db.close();}
});

test("new businesses receive a fourteen-day Starter trial while existing businesses remain grandfathered",()=>{
 const {db}=createSubscriptionDatabase();
 try{
  const tenantId=randomUUID();db.query("INSERT INTO tenants(id,slug,name,kind,email,currency) VALUES(?,?,?,'restaurant',?,'INR')").run(tenantId,`new-${tenantId}`,"New Business",`${tenantId}@subscription.test`);
  db.query(`INSERT INTO tenant_subscriptions(id,tenant_id,plan_id,status,started_at,trial_ends_at,current_period_start,notes)
    SELECT ?1,?2,'plan-starter','trial',datetime('now'),datetime('now','+14 days'),datetime('now'),'Starter trial assigned automatically at business registration.' FROM tenants WHERE id=?2`).run(`sub-${tenantId}`,tenantId);
  const trial=db.query("SELECT status,plan_id,julianday(trial_ends_at)-julianday(started_at) days FROM tenant_subscriptions WHERE tenant_id=?").get(tenantId) as {status:string;plan_id:string;days:number};
  expect(trial.status).toBe("trial");expect(trial.plan_id).toBe("plan-starter");expect(trial.days).toBeGreaterThan(13.99);expect(trial.days).toBeLessThan(14.01);
  db.query("UPDATE tenant_subscriptions SET trial_ends_at=datetime('now','-1 day') WHERE tenant_id=?").run(tenantId);
  const effective=db.query("SELECT CASE WHEN status='trial' AND trial_ends_at IS NOT NULL AND julianday(trial_ends_at)<=julianday('now') THEN 'expired' ELSE status END status FROM tenant_subscriptions WHERE tenant_id=?").get(tenantId) as {status:string};
  expect(effective.status).toBe("expired");
 }finally{db.close();}
});

test("database guards enforce branch, table, room and employee quotas",()=>{
 const {db,tenantId,branchId}=createSubscriptionDatabase();
 try{
  db.query("UPDATE tenant_subscriptions SET plan_id='plan-starter',status='trial' WHERE tenant_id=?").run(tenantId);
  expect(()=>db.query("INSERT INTO branches(id,tenant_id,slug,name) VALUES(?,?,'second','Second')").run(randomUUID(),tenantId)).toThrow(/Subscription branch limit reached/);
  for(let i=0;i<20;i++)db.query("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type) VALUES(?,?,?,?,?,'table')").run(randomUUID(),tenantId,branchId,`T${i}`,`Table ${i}`);
  expect(()=>db.query("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type) VALUES(?,?,?,'T21','Table 21','table')").run(randomUUID(),tenantId,branchId)).toThrow(/Subscription table or room limit reached/);
  const inactivePoint=randomUUID();db.query("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type,active) VALUES(?,?,?,'T0-INACTIVE','Inactive table','table',0)").run(inactivePoint,tenantId,branchId);
  expect(()=>db.query("UPDATE service_points SET active=1 WHERE id=?").run(inactivePoint)).toThrow(/Subscription table or room limit reached/);
  for(let i=0;i<10;i++)db.query("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type) VALUES(?,?,?,?,?,'room')").run(randomUUID(),tenantId,branchId,`R${i}`,`Room ${i}`);
  expect(()=>db.query("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type) VALUES(?,?,?,'R11','Room 11','room')").run(randomUUID(),tenantId,branchId)).toThrow(/Subscription table or room limit reached/);
  for(let i=0;i<5;i++){
   const userId=randomUUID();db.query("INSERT INTO users(id,email,email_normalized,full_name,status) VALUES(?,?,?,'Staff','invited')").run(userId,`staff${i}@subscription.test`,`staff${i}@subscription.test`);
   db.query("INSERT INTO tenant_memberships(id,tenant_id,user_id,role_id,branch_id,status) VALUES(?,?,?,'role.kitchen',?,'invited')").run(randomUUID(),tenantId,userId,branchId);
  }
  const sixth=randomUUID();db.query("INSERT INTO users(id,email,email_normalized,full_name,status) VALUES(?,?,?,'Staff','invited')").run(sixth,"staff6@subscription.test","staff6@subscription.test");
  expect(()=>db.query("INSERT INTO tenant_memberships(id,tenant_id,user_id,role_id,branch_id,status) VALUES(?,?,?,'role.kitchen',?,'invited')").run(randomUUID(),tenantId,sixth,branchId)).toThrow(/Subscription employee limit reached/);
  const former=randomUUID();db.query("INSERT INTO users(id,email,email_normalized,full_name,status) VALUES(?,?,?,'Former staff','invited')").run(former,"former@subscription.test","former@subscription.test");
  const formerMembership=randomUUID();db.query("INSERT INTO tenant_memberships(id,tenant_id,user_id,role_id,branch_id,status) VALUES(?,?,?,'role.kitchen',?,'revoked')").run(formerMembership,tenantId,former,branchId);
  expect(()=>db.query("UPDATE tenant_memberships SET status='invited' WHERE id=?").run(formerMembership)).toThrow(/Subscription employee limit reached/);
 }finally{db.close();}
});

test("subscription history is append-only",()=>{
 const {db,tenantId,ownerId}=createSubscriptionDatabase();
 try{
  const eventId=randomUUID();db.query("INSERT INTO subscription_events(id,tenant_id,actor_user_id,event_type,from_plan_id,to_plan_id,from_status,to_status) VALUES(?,?,?,'plan_change','plan-legacy','plan-growth','grandfathered','active')").run(eventId,tenantId,ownerId);
  expect(()=>db.query("UPDATE subscription_events SET event_type='rewritten' WHERE id=?").run(eventId)).toThrow(/Subscription history is immutable/);
  expect(()=>db.query("DELETE FROM subscription_events WHERE id=?").run(eventId)).toThrow(/Subscription history is immutable/);
 }finally{db.close();}
});

test("upgrade requests are tenant-scoped and only one pending request can exist",()=>{
 const {db,tenantId}=createSubscriptionDatabase();
 try{
  const id=randomUUID();db.query("INSERT INTO subscription_upgrade_requests(id,tenant_id,current_plan_id,requested_plan_id,message) VALUES(?,?,'plan-legacy','plan-growth','Need more branches')").run(id,tenantId);
  expect(()=>db.query("INSERT INTO subscription_upgrade_requests(id,tenant_id,current_plan_id,requested_plan_id) VALUES(?,?,'plan-legacy','plan-professional')").run(randomUUID(),tenantId)).toThrow();
  db.query("UPDATE subscription_upgrade_requests SET status='rejected' WHERE id=?").run(id);
  expect(()=>db.query("INSERT INTO subscription_upgrade_requests(id,tenant_id,current_plan_id,requested_plan_id) VALUES(?,?,'plan-legacy','plan-professional')").run(randomUUID(),tenantId)).not.toThrow();
 }finally{db.close();}
});

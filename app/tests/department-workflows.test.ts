import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

type DepartmentTaskRow = { id: string; department: string; task_type: string; room_id: string | null; status: string; priority: string; due_at: string | null };
type DepartmentTaskEventRow = { event_type: string; to_status: string };
type LaundryTaskRow = { garment_count: number; collection_status: string; delivery_status: string; status: string; laundry_charge_paise: number };
type GuestRequestRow = { status: string; workflow_status: string; garment_count: number; laundry_service_type: string; room_number: string | null };
type GuestProgressRow = { status: string; workflowStatus: string };

function makeDepartmentDb(){
 const db=new Database(":memory:");db.exec("PRAGMA foreign_keys=ON");const dir=new URL("../migrations/",import.meta.url).pathname;const migrations=readdirSync(dir).filter(x=>x.endsWith(".sql")).sort();
 const tenantId=randomUUID(),branchId=randomUUID(),ownerId=randomUUID(),pointId=randomUUID(),roomId=randomUUID(),legacyRequestId=randomUUID(),ownerMembershipId=randomUUID();
 for(const migration of migrations){
  if(migration==="0009_staff_access.sql"){
   db.query("INSERT INTO tenants(id,slug,name,kind,email,currency) VALUES(?,?,?,'hotel',?,'INR')").run(tenantId,`dept-${tenantId}`,"Department Test Hotel","owner@dept.test");
   db.query("INSERT INTO branches(id,tenant_id,slug,name) VALUES(?,?,'main','Main')").run(branchId,tenantId);
   db.query("INSERT INTO users(id,email,email_normalized,full_name,password_hash,email_verified_at,status) VALUES(?,?,?,'Owner','$argon2id$test',datetime('now'),'active')").run(ownerId,"owner@dept.test","owner@dept.test");
   db.query("INSERT INTO tenant_memberships(id,tenant_id,user_id,role_id,branch_id,status,joined_at) VALUES(?,?,?,'role.owner',?,'active',datetime('now'))").run(ownerMembershipId,tenantId,ownerId,branchId);
   db.query("INSERT INTO service_points(id,tenant_id,code,label,point_type,branch_id) VALUES(?,?, '204','Room 204','room',?)").run(pointId,tenantId,branchId);
  }
  if(migration==="0016_department_workflows.sql"){
   db.query("INSERT INTO hotel_rooms(id,tenant_id,branch_id,service_point_id,room_number,room_type) VALUES(?,?,?,?,'204','Deluxe')").run(roomId,tenantId,branchId,pointId);
   db.query("INSERT INTO service_requests(id,tenant_id,service_point_id,request_type,note,status) VALUES(?,?,?,'towels','Fresh towels please','open')").run(legacyRequestId,tenantId,pointId);
  }
  const sql=readFileSync(join(dir,migration),"utf8");if(sql.replace(/--[^\n]*/g,"").trim())db.exec(sql);
 }
 const staff=(role:string,name:string)=>{const userId=randomUUID(),membershipId=randomUUID();const email=`${role}-${userId}@dept.test`;db.query("INSERT INTO users(id,email,email_normalized,full_name,status) VALUES(?,?,?,?,'active')").run(userId,email,email,name);db.query("INSERT INTO tenant_memberships(id,tenant_id,user_id,role_id,branch_id,status,joined_at) VALUES(?,?,?,?,?,'active',datetime('now'))").run(membershipId,tenantId,userId,`role.${role}`,branchId);db.query("INSERT INTO staff_profiles(id,tenant_id,membership_id,department,employment_status) VALUES(?,?,?,?,'active')").run(randomUUID(),tenantId,membershipId,role);return membershipId;};
 return {db,tenantId,branchId,ownerId,ownerMembershipId,pointId,roomId,legacyRequestId,housekeeper:staff("housekeeping","Housekeeper"),laundry:staff("laundry","Laundry Staff"),technician:staff("maintenance","Technician")};
}

test("department workflow migration routes existing QR requests and preserves task history",()=>{
 const x=makeDepartmentDb();try{
  const task=x.db.query("SELECT id,department,task_type,room_id,status,priority,due_at FROM department_tasks WHERE service_request_id=? AND tenant_id=? AND branch_id=?").get(x.legacyRequestId,x.tenantId,x.branchId) as DepartmentTaskRow;
  expect(task).not.toBeNull();expect(task.department).toBe("housekeeping");expect(task.task_type).toBe("towels");expect(task.room_id).toBe(x.roomId);expect(task.status).toBe("pending");
  const event=x.db.query("SELECT event_type,to_status FROM department_task_events WHERE task_id=? AND tenant_id=?").get(task.id,x.tenantId) as DepartmentTaskEventRow;expect(event).toEqual({event_type:"task.created",to_status:"pending"});
  const grants=x.db.query("SELECT p.permission_key FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE rp.role_id='role.housekeeping' AND p.permission_key IN ('service.read','service.manage') ORDER BY p.permission_key").all() as Array<{permission_key:string}>;
  expect(grants.map(g=>g.permission_key)).toEqual(["service.manage","service.read"]);
  expect(x.db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
 }finally{x.db.close();}
});

test("department tasks enforce tenant/branch room scope, one request per task and lifecycle history",()=>{
 const x=makeDepartmentDb();try{
  const laundryId=randomUUID();x.db.query(`INSERT INTO department_tasks(id,tenant_id,branch_id,department,task_type,location_label,room_id,description,priority,status,assigned_to_membership_id,garment_count,laundry_service_type,collection_status,delivery_status,laundry_charge_paise)
   VALUES(?,?,?,'laundry','wash_and_iron','Room 204',?,'Two shirts and one trouser','normal','assigned',?,3,'wash_and_iron','pending','pending',45000)`)
   .run(laundryId,x.tenantId,x.branchId,x.roomId,x.laundry);
  x.db.query("UPDATE department_tasks SET collection_status='collected',status='in_progress',started_at=datetime('now') WHERE id=? AND tenant_id=? AND branch_id=? AND status='assigned'").run(laundryId,x.tenantId,x.branchId);
  x.db.query("UPDATE department_tasks SET collection_status='ready',delivery_status='delivered',status='completed',completed_at=datetime('now') WHERE id=? AND tenant_id=? AND branch_id=? AND status='in_progress'").run(laundryId,x.tenantId,x.branchId);
  const laundry=x.db.query("SELECT garment_count,collection_status,delivery_status,status,laundry_charge_paise FROM department_tasks WHERE id=?").get(laundryId) as LaundryTaskRow;
  expect(laundry).toEqual({garment_count:3,collection_status:"ready",delivery_status:"delivered",status:"completed",laundry_charge_paise:45000});
  const duplicate=x.db.query("INSERT OR IGNORE INTO department_tasks(id,tenant_id,branch_id,department,task_type,service_request_id) VALUES(?,?,?,'housekeeping','clean_room',?)").run(randomUUID(),x.tenantId,x.branchId,x.legacyRequestId);expect(duplicate.changes).toBe(0);
  const otherBranch=randomUUID();x.db.query("INSERT INTO branches(id,tenant_id,slug,name) VALUES(?,?,'other','Other')").run(otherBranch,x.tenantId);
  expect(()=>x.db.query("INSERT INTO department_tasks(id,tenant_id,branch_id,department,task_type,room_id) VALUES(?,?,?,'maintenance','repair',?)").run(randomUUID(),x.tenantId,otherBranch,x.roomId)).toThrow();
  expect(x.db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
 }finally{x.db.close();}
});

test("department staff can only be selected from matching active roles and branch",()=>{
 const x=makeDepartmentDb();try{
  const matching=x.db.query("SELECT 1 FROM tenant_memberships m JOIN roles r ON r.id=m.role_id JOIN users u ON u.id=m.user_id JOIN staff_profiles p ON p.membership_id=m.id AND p.tenant_id=m.tenant_id WHERE m.id=? AND m.tenant_id=? AND m.branch_id=? AND m.status='active' AND u.status='active' AND p.employment_status='active' AND r.role_key='housekeeping'").get(x.housekeeper,x.tenantId,x.branchId);
  const mismatch=x.db.query("SELECT 1 FROM tenant_memberships m JOIN roles r ON r.id=m.role_id JOIN users u ON u.id=m.user_id JOIN staff_profiles p ON p.membership_id=m.id AND p.tenant_id=m.tenant_id WHERE m.id=? AND m.tenant_id=? AND m.branch_id=? AND m.status='active' AND u.status='active' AND p.employment_status='active' AND r.role_key='housekeeping'").get(x.technician,x.tenantId,x.branchId);
  expect(matching).not.toBeNull();expect(mismatch).toBeNull();
  const dueId=randomUUID();x.db.query("INSERT INTO department_tasks(id,tenant_id,branch_id,department,task_type,description,priority,status,due_at) VALUES(?,?,?,'maintenance','repair','Leaking tap','normal','pending',datetime('now','-5 minutes'))").run(dueId,x.tenantId,x.branchId);
  const escalation=x.db.query("UPDATE department_tasks SET status='escalated',priority='high' WHERE id=? AND tenant_id=? AND branch_id=? AND status IN ('pending','assigned','acknowledged') AND due_at<=datetime('now')").run(dueId,x.tenantId,x.branchId);
  expect(escalation.changes).toBe(1);expect(x.db.query("SELECT status,priority FROM department_tasks WHERE id=?").get(dueId)).toEqual({status:"escalated",priority:"high"});
 }finally{x.db.close();}
});

test("new QR laundry requests atomically create a linked department task with guest-visible progress",()=>{
 const x=makeDepartmentDb();try{
  const requestId=randomUUID(),taskId=randomUUID(),key=randomUUID();
  x.db.query("INSERT INTO service_requests(id,tenant_id,service_point_id,request_type,note,idempotency_key,request_hash) VALUES(?,?,?,'laundry','Pickup from wardrobe',?,'request-hash')").run(requestId,x.tenantId,x.pointId,key);
  x.db.query(`INSERT INTO department_tasks(id,tenant_id,branch_id,department,task_type,location_label,service_point_id,room_id,service_request_id,description,priority,status,due_at,garment_count,laundry_service_type)
    SELECT ?,?,?,?,?,?,?,(SELECT id FROM hotel_rooms WHERE service_point_id=? AND tenant_id=? AND branch_id=?),?,?,?,'pending',datetime('now','+90 minutes'),?,?
    WHERE EXISTS(SELECT 1 FROM branches WHERE id=? AND tenant_id=? AND active=1)`)
    .run(taskId,x.tenantId,x.branchId,"laundry","laundry","Room 204",x.pointId,x.pointId,x.tenantId,x.branchId,requestId,"Pickup from wardrobe","normal",4,"dry_clean",x.branchId,x.tenantId);
  const joined=x.db.query(`SELECT sr.status,dt.status AS workflow_status,dt.garment_count,dt.laundry_service_type,hr.room_number
    FROM service_requests sr JOIN department_tasks dt ON dt.service_request_id=sr.id AND dt.tenant_id=sr.tenant_id
    LEFT JOIN hotel_rooms hr ON hr.id=dt.room_id AND hr.tenant_id=dt.tenant_id WHERE sr.id=? AND sr.tenant_id=? AND sr.service_point_id=?`).get(requestId,x.tenantId,x.pointId) as GuestRequestRow;
  expect(joined).toEqual({status:"open",workflow_status:"pending",garment_count:4,laundry_service_type:"dry_clean",room_number:"204"});
  x.db.query("UPDATE department_tasks SET status='acknowledged',acknowledged_at=datetime('now') WHERE id=? AND tenant_id=? AND branch_id=? AND status='pending'").run(taskId,x.tenantId,x.branchId);
  const guestView=x.db.query("SELECT sr.status,dt.status AS workflowStatus FROM service_requests sr LEFT JOIN department_tasks dt ON dt.service_request_id=sr.id AND dt.tenant_id=sr.tenant_id WHERE sr.id=? AND sr.tenant_id=? AND sr.service_point_id=?").get(requestId,x.tenantId,x.pointId) as GuestProgressRow;
  expect(guestView).toEqual({status:"open",workflowStatus:"acknowledged"});
  expect(()=>x.db.query("INSERT INTO service_requests(id,tenant_id,service_point_id,request_type,note,idempotency_key,request_hash) VALUES(?,?,?,'laundry','Pickup from wardrobe',?,'request-hash')").run(randomUUID(),x.tenantId,x.pointId,key)).toThrow();
  expect(x.db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
 }finally{x.db.close();}
});

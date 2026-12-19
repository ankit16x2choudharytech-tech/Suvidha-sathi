import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

function hrDatabase() {
  const db=new Database(":memory:");db.exec("PRAGMA foreign_keys=ON");const dir=new URL("../migrations/",import.meta.url).pathname;
  const tenantId=randomUUID(),branchId=randomUUID(),ownerId=randomUUID();
  for(const file of readdirSync(dir).filter(x=>x.endsWith(".sql")).sort()){
    if(file==="0009_staff_access.sql"){
      db.query("INSERT INTO tenants(id,slug,name,kind,email,currency) VALUES(?,?,?,'restaurant',?,'INR')").run(tenantId,`hr-${tenantId}`,"HR Test","owner@hr.test");
      db.query("INSERT INTO branches(id,tenant_id,slug,name) VALUES(?,?,'main','Main')").run(branchId,tenantId);
      db.query("INSERT INTO users(id,email,email_normalized,full_name,password_hash,email_verified_at,status) VALUES(?,?,?,'Owner','$argon2id$test',datetime('now'),'active')").run(ownerId,"owner@hr.test","owner@hr.test");
    }
    const sql=readFileSync(join(dir,file),"utf8");if(sql.split(/\r?\n/).some(line=>line.trim()&&!line.trim().startsWith("--")))db.exec(sql);
  }
  const ownerMembershipId=randomUUID();db.query("INSERT INTO tenant_memberships(id,tenant_id,user_id,role_id,status) VALUES(?,?,?,'role.owner','active')").run(ownerMembershipId,tenantId,ownerId);
  function addStaff(name:string,role="role.kitchen",branch=branchId){const userId=randomUUID(),membershipId=randomUUID();const email=`${name.toLowerCase().replace(/\s/g,".")}@hr.test`;db.query("INSERT INTO users(id,email,email_normalized,full_name,status) VALUES(?,?,?,?,'active')").run(userId,email,email,name);db.query("INSERT INTO tenant_memberships(id,tenant_id,user_id,role_id,branch_id,status) VALUES(?,?,?,?,?,'active')").run(membershipId,tenantId,userId,role,branch);db.query("INSERT INTO staff_profiles(id,tenant_id,membership_id,department,employment_status) VALUES(?,?,?,'kitchen','active')").run(randomUUID(),tenantId,membershipId);return {userId,membershipId};}
  return {db,tenantId,branchId,ownerId,ownerMembershipId,addStaff};
}

test("HR permissions separate manager roster access from employee self-service",()=>{
 const {db}=hrDatabase();try{
  const grants=(role:string)=>db.query("SELECT p.permission_key AS key FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE rp.role_id=? AND p.permission_key LIKE 'hr.%' ORDER BY p.permission_key").all(role) as Array<{key:string}>;
  expect(grants("role.kitchen").map(x=>x.key)).toEqual(["hr.attendance","hr.handover","hr.leave"]);
  expect(grants("role.branch_manager").map(x=>x.key)).toEqual(["hr.attendance","hr.handover","hr.leave","hr.manage","hr.read"]);
  expect(grants("role.owner").map(x=>x.key)).toHaveLength(5);
  expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
 }finally{db.close();}
});

test("staff schedules, attendance and leave are tenant-and-branch bound",()=>{
 const {db,tenantId,branchId,ownerMembershipId,addStaff}=hrDatabase();try{
  const a=addStaff("Kitchen One"),b=addStaff("Kitchen Two");const shiftId=randomUUID();
  db.query(`INSERT INTO staff_work_shifts(id,tenant_id,branch_id,membership_id,shift_date,starts_at,ends_at,created_by_membership_id)
   VALUES(?,?,?,?,date('now'),datetime('now','+1 hour'),datetime('now','+9 hours'),?)`).run(shiftId,tenantId,branchId,a.membershipId,ownerMembershipId);
  expect(()=>db.query(`INSERT INTO staff_work_shifts(id,tenant_id,branch_id,membership_id,shift_date,starts_at,ends_at,created_by_membership_id)
   VALUES(?,?,?, ?,date('now'),datetime('now','+1 hour'),datetime('now','+9 hours'),?)`).run(randomUUID(),tenantId,branchId,b.membershipId,ownerMembershipId)).not.toThrow();
  expect(()=>db.query(`INSERT INTO staff_work_shifts(id,tenant_id,branch_id,membership_id,shift_date,starts_at,ends_at,created_by_membership_id)
   VALUES(?,?,?, ?,date('now'),datetime('now','+2 hours'),datetime('now','+10 hours'),?)`).run(randomUUID(),tenantId,branchId,a.membershipId,ownerMembershipId)).toThrow();
  const attendanceId=randomUUID();db.query("INSERT INTO staff_attendance(id,tenant_id,branch_id,membership_id,shift_id) VALUES(?,?,?,?,?)").run(attendanceId,tenantId,branchId,a.membershipId,shiftId);
  expect(()=>db.query("INSERT INTO staff_attendance(id,tenant_id,branch_id,membership_id) VALUES(?,?,?,?)").run(randomUUID(),tenantId,branchId,a.membershipId)).toThrow();
  db.query("UPDATE staff_attendance SET clock_out_at=datetime('now','+2 hours'),status='checked_out' WHERE id=?").run(attendanceId);
  db.query("INSERT INTO staff_attendance(id,tenant_id,branch_id,membership_id) VALUES(?,?,?,?)").run(randomUUID(),tenantId,branchId,a.membershipId);
  const leaveId=randomUUID();db.query("INSERT INTO staff_leave_requests(id,tenant_id,branch_id,membership_id,leave_type,start_date,end_date,reason) VALUES(?,?,?,?,'sick',date('now'),date('now','+1 day'),'Medical leave')").run(leaveId,tenantId,branchId,a.membershipId);
  expect(db.query("SELECT status FROM staff_leave_requests WHERE id=?").get(leaveId)).toEqual({status:"pending"});
  expect(()=>db.query("INSERT INTO staff_leave_requests(id,tenant_id,branch_id,membership_id,leave_type,start_date,end_date,reason) VALUES(?,?,?,?,'casual',date('now','+1 day'),date('now','+2 day'),'Overlapping leave')").run(randomUUID(),tenantId,branchId,a.membershipId)).toThrow();
  const otherBranch=randomUUID();db.query("INSERT INTO branches(id,tenant_id,slug,name) VALUES(?,?,'other','Other')").run(otherBranch,tenantId);
  const otherStaff=addStaff("Other Branch", "role.waiter", otherBranch);
  expect(()=>db.query(`INSERT INTO staff_work_shifts(id,tenant_id,branch_id,membership_id,shift_date,starts_at,ends_at,created_by_membership_id)
   VALUES(?,?,?, ?,date('now'),datetime('now'),datetime('now','+8 hours'),?)`).run(randomUUID(),tenantId,branchId,otherStaff.membershipId,ownerMembershipId)).toThrow();
  expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
 }finally{db.close();}
});

test("handover is branch-bound and acknowledgement requires a timestamp",()=>{
 const {db,tenantId,branchId,addStaff}=hrDatabase();try{
  const outgoing=addStaff("Outgoing"),incoming=addStaff("Incoming");const id=randomUUID();
  db.query(`INSERT INTO staff_handovers(id,tenant_id,branch_id,from_membership_id,to_membership_id,pending_orders_count,unresolved_requests_count,open_department_tasks_count,cash_summary_json,notes)
   VALUES(?,?,?,?,?,3,2,1,'{"expectedCashPaise":12000}','One order needs follow-up')`).run(id,tenantId,branchId,outgoing.membershipId,incoming.membershipId);
  expect(()=>db.query("UPDATE staff_handovers SET status='acknowledged' WHERE id=?").run(id)).toThrow();
  expect(()=>db.query(`INSERT INTO staff_handovers(id,tenant_id,branch_id,from_membership_id,notes) VALUES(?,?,?,?, 'Duplicate pending handover')`).run(randomUUID(),tenantId,branchId,outgoing.membershipId)).toThrow();
  db.query("UPDATE staff_handovers SET status='acknowledged',acknowledged_at=datetime('now'),acknowledgement_note='Received' WHERE id=? AND status='pending'").run(id);
  const saved=db.query("SELECT status,acknowledgement_note AS note,pending_orders_count AS orders,json_extract(cash_summary_json,'$.expectedCashPaise') AS cash FROM staff_handovers WHERE id=?").get(id) as {status:string;note:string;orders:number;cash:number};
  expect(saved).toEqual({status:"acknowledged",note:"Received",orders:3,cash:12000});
  const otherBranch=randomUUID();db.query("INSERT INTO branches(id,tenant_id,slug,name) VALUES(?,?,'other','Other')").run(otherBranch,tenantId);const outsider=addStaff("Outsider","role.waiter",otherBranch);
  expect(()=>db.query(`INSERT INTO staff_handovers(id,tenant_id,branch_id,from_membership_id,notes) VALUES(?,?,?,?, 'Wrong branch')`).run(randomUUID(),tenantId,branchId,outsider.membershipId)).toThrow();
  expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
 }finally{db.close();}
});

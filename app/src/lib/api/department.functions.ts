import type { D1Database } from "@cloudflare/workers-types";
import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { bindings } from "../bindings.server";
import { assertSameOriginHeaders, getStaffSession, requireStaffPermission, writeAuditLog } from "../auth.server";
import { notifyTenantSafely } from "../notifications.server";

const departments = ["housekeeping", "laundry", "maintenance"] as const;
type Department = typeof departments[number];
const managerRoles = ["owner", "branch_manager", "hotel_manager", "restaurant_manager"];
async function departmentContext(permission: "service.read" | "service.manage" = "service.read") {
  const { DB } = bindings(); if (!DB) throw new Error("Department operations are not configured.");
  const cookie=getRequestHeader("cookie"); const session=await getStaffSession(new Request("https://departments.invalid/",{headers:cookie?{cookie}:{}}),DB);
  if(!session) throw new Error("Your staff session has expired. Sign in again."); if(!session.branchId) throw new Error("Department work requires an assigned branch.");
  const branchId=session.branchId;
  await requireStaffPermission(DB,session,permission);
  const tenant=await DB.prepare("SELECT business_type FROM tenants WHERE id=?1 AND status='active'").bind(session.tenantId).first<{business_type:string}>();
  if(!tenant) throw new Error("Business account is unavailable.");
  return {DB,session,branchId,businessType:tenant.business_type,manager:managerRoles.includes(session.roleKey)};
}
function roleDepartment(role:string):Department|null { return role==="housekeeping"||role==="laundry"||role==="maintenance"?role:null; }
async function addEvent(DB:D1Database,input:{tenantId:string;branchId:string;taskId:string;actorMembershipId:string|null;eventType:string;fromStatus?:string|null;toStatus?:string|null;note?:string;metadata?:Record<string,unknown>}) {
  await DB.prepare(`INSERT INTO department_task_events(id,tenant_id,branch_id,task_id,actor_membership_id,event_type,from_status,to_status,note,metadata_json)
    VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)`).bind(crypto.randomUUID(),input.tenantId,input.branchId,input.taskId,input.actorMembershipId,input.eventType,input.fromStatus??null,input.toStatus??null,input.note??"",JSON.stringify(input.metadata??{})).run();
}

export const getDepartmentWorkBoard=createServerFn({method:"GET"}).handler(async()=>{
  const {DB,session,branchId,manager}=await departmentContext("service.read"); const ownDepartment=roleDepartment(session.roleKey);
  const overdueCandidates=await DB.prepare(`SELECT id,status,priority FROM department_tasks WHERE tenant_id=?1 AND branch_id=?2
    AND (?3=1 OR department=?4) AND status IN ('pending','assigned','acknowledged') AND due_at IS NOT NULL AND due_at<=datetime('now') LIMIT 100`)
    .bind(session.tenantId,branchId,manager?1:0,ownDepartment??"housekeeping").all<{id:string;status:string;priority:string}>();
  for(const candidate of overdueCandidates.results){
    const escalated=await DB.prepare(`UPDATE department_tasks SET status='escalated',priority=CASE priority WHEN 'low' THEN 'normal' WHEN 'normal' THEN 'high' ELSE 'urgent' END,updated_at=datetime('now')
      WHERE id=?1 AND tenant_id=?2 AND branch_id=?3 AND status=?4 AND due_at<=datetime('now')`).bind(candidate.id,session.tenantId,branchId,candidate.status).run();
    if((escalated.meta?.changes??0)===1)await addEvent(DB,{tenantId:session.tenantId,branchId:branchId,taskId:candidate.id,actorMembershipId:null,eventType:"task.escalated",fromStatus:candidate.status,toStatus:"escalated",note:"Automatically escalated after the due time."});
  }
  const [tasks,staff,rooms]=await Promise.all([
    DB.prepare(`SELECT t.id,t.department,t.task_type AS taskType,t.location_label AS locationLabel,t.service_point_id AS servicePointId,
      t.room_id AS roomId,t.service_request_id AS serviceRequestId,t.description,t.priority,t.status,t.assigned_to_membership_id AS assignedToMembershipId,
      assigned.full_name AS assignedToName,t.due_at AS dueAt,t.acknowledged_at AS acknowledgedAt,t.started_at AS startedAt,t.completed_at AS completedAt,
      t.notes,t.completion_notes AS completionNotes,t.garment_count AS garmentCount,t.laundry_service_type AS laundryServiceType,
      t.collection_status AS collectionStatus,t.delivery_status AS deliveryStatus,t.laundry_charge_paise AS laundryChargePaise,
      t.maintenance_cost_paise AS maintenanceCostPaise,t.created_at AS createdAt,creator.full_name AS createdByName,
      CASE WHEN t.status='escalated' OR (t.due_at IS NOT NULL AND t.due_at < datetime('now') AND t.status NOT IN ('completed','cancelled')) THEN 1 ELSE 0 END AS overdue,
      CASE WHEN t.room_id IS NOT NULL THEN 'Room '||hr.room_number ELSE t.location_label END AS location
      FROM department_tasks t
      LEFT JOIN tenant_memberships am ON am.id=t.assigned_to_membership_id AND am.tenant_id=t.tenant_id
      LEFT JOIN users assigned ON assigned.id=am.user_id
      LEFT JOIN tenant_memberships cm ON cm.id=t.created_by_membership_id AND cm.tenant_id=t.tenant_id
      LEFT JOIN users creator ON creator.id=cm.user_id
      LEFT JOIN hotel_rooms hr ON hr.id=t.room_id AND hr.tenant_id=t.tenant_id AND hr.branch_id=t.branch_id
      WHERE t.tenant_id=?1 AND t.branch_id=?2 AND (?3=1 OR t.department=?4)
        AND (?5=1 OR t.assigned_to_membership_id IS NULL OR t.assigned_to_membership_id=?6)
      ORDER BY CASE t.status WHEN 'escalated' THEN 0 WHEN 'pending' THEN 1 WHEN 'assigned' THEN 2 WHEN 'acknowledged' THEN 3 WHEN 'in_progress' THEN 4 ELSE 5 END,
        CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,t.created_at ASC LIMIT 150`)
      .bind(session.tenantId,branchId,manager?1:0,ownDepartment??"housekeeping",manager?1:0,session.membershipId).all<{
        id:string;department:Department;taskType:string;locationLabel:string;servicePointId:string|null;roomId:string|null;serviceRequestId:string|null;description:string;priority:string;status:string;assignedToMembershipId:string|null;assignedToName:string|null;dueAt:string|null;acknowledgedAt:string|null;startedAt:string|null;completedAt:string|null;notes:string;completionNotes:string;garmentCount:number|null;laundryServiceType:string;collectionStatus:string;deliveryStatus:string;laundryChargePaise:number;maintenanceCostPaise:number;createdAt:string;createdByName:string|null;overdue:number;location:string;
      }>(),
    manager?DB.prepare(`SELECT m.id AS membershipId,u.full_name AS fullName,r.role_key AS roleKey FROM tenant_memberships m
      JOIN users u ON u.id=m.user_id JOIN roles r ON r.id=m.role_id
      JOIN staff_profiles p ON p.membership_id=m.id AND p.tenant_id=m.tenant_id
      WHERE m.tenant_id=?1 AND m.branch_id=?2 AND m.status='active' AND u.status='active' AND p.employment_status='active'
        AND r.role_key IN ('housekeeping','laundry','maintenance') ORDER BY u.full_name`).bind(session.tenantId,branchId).all<{membershipId:string;fullName:string;roleKey:string}>():Promise.resolve({results:[] as Array<{membershipId:string;fullName:string;roleKey:string}>}),
    DB.prepare("SELECT id,room_number AS roomNumber,room_type AS roomType FROM hotel_rooms WHERE tenant_id=?1 AND branch_id=?2 AND active=1 ORDER BY room_number").bind(session.tenantId,branchId).all<{id:string;roomNumber:string;roomType:string}>(),
  ]);
  const visibleDepartments=manager?departments:ownDepartment?[ownDepartment]:[];
  if(!visibleDepartments.length) throw new Error("Your role does not have a department task queue.");
  const summary=visibleDepartments.map(department=>({department,total:tasks.results.filter(t=>t.department===department).length,pending:tasks.results.filter(t=>t.department===department&&["pending","assigned","acknowledged","escalated"].includes(t.status)).length,inProgress:tasks.results.filter(t=>t.department===department&&t.status==="in_progress").length,overdue:tasks.results.filter(t=>t.department===department&&t.overdue===1).length}));
  const history=await DB.prepare(`SELECT e.id,e.task_id AS taskId,e.event_type AS eventType,e.from_status AS fromStatus,e.to_status AS toStatus,e.note,e.created_at AS createdAt,u.full_name AS actorName
    FROM department_task_events e LEFT JOIN tenant_memberships m ON m.id=e.actor_membership_id LEFT JOIN users u ON u.id=m.user_id
    WHERE e.tenant_id=?1 AND e.branch_id=?2 ORDER BY e.created_at DESC LIMIT 100`).bind(session.tenantId,branchId).all<{id:string;taskId:string;eventType:string;fromStatus:string|null;toStatus:string|null;note:string;createdAt:string;actorName:string|null}>();
  return {tasks:tasks.results,staff:staff.results,rooms:rooms.results,summary,history:history.results,visibleDepartments,manager,ownDepartment,membershipId:session.membershipId,staffName:session.fullName};
});

const createTaskInput=z.object({department:z.enum(departments),taskType:z.string().trim().min(2).max(60),roomId:z.string().uuid().nullable(),servicePointId:z.string().uuid().nullable(),locationLabel:z.string().trim().max(120),description:z.string().trim().min(2).max(1000),priority:z.enum(["low","normal","high","urgent"]),assignedToMembershipId:z.string().uuid().nullable(),dueAt:z.string().datetime().nullable(),garmentCount:z.number().int().min(1).max(500).nullable(),laundryServiceType:z.string().max(80),laundryChargePaise:z.number().int().min(0).max(10000000),maintenanceCostPaise:z.number().int().min(0).max(100000000)});
export const createDepartmentTask=createServerFn({method:"POST"}).validator(createTaskInput).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host")); const {DB,session,branchId,manager}=await departmentContext("service.manage");
  if(!manager) throw new Error("Only a manager can create department tasks.");
  if(data.department==="housekeeping"&&!("clean_room,deep_clean,linen_change,towel_replacement,restocking,table_cleaning,other".split(",").includes(data.taskType))) throw new Error("Invalid housekeeping task type.");
  if(data.department==="laundry"&&(!data.garmentCount||!["wash_and_iron","dry_clean","iron_only","express"].includes(data.laundryServiceType))) throw new Error("Laundry tasks require a valid service type and garment count.");
  if(data.department==="maintenance"&&data.description.trim().length<5) throw new Error("Describe the maintenance issue in more detail.");
  if(data.roomId){const room=await DB.prepare("SELECT id,room_number AS roomNumber,room_status AS roomStatus FROM hotel_rooms WHERE id=?1 AND tenant_id=?2 AND branch_id=?3 AND active=1").bind(data.roomId,session.tenantId,branchId).first<{id:string;roomNumber:string;roomStatus:string}>();if(!room)throw new Error("Room is outside your branch or inactive.");if(data.department==="housekeeping"&&["maintenance","out_of_service"].includes(room.roomStatus))throw new Error("A room under maintenance or out of service cannot receive a cleaning task.");}
  if(data.servicePointId){const point=await DB.prepare("SELECT id,label FROM service_points WHERE id=?1 AND tenant_id=?2 AND branch_id=?3 AND active=1").bind(data.servicePointId,session.tenantId,branchId).first<{id:string;label:string}>();if(!point)throw new Error("Service location is outside your branch or inactive.");}
  if(data.assignedToMembershipId){const valid=await DB.prepare(`SELECT 1 FROM tenant_memberships m JOIN roles r ON r.id=m.role_id JOIN users u ON u.id=m.user_id JOIN staff_profiles p ON p.membership_id=m.id AND p.tenant_id=m.tenant_id WHERE m.id=?1 AND m.tenant_id=?2 AND m.branch_id=?3 AND m.status='active' AND u.status='active' AND p.employment_status='active' AND r.role_key=?4`).bind(data.assignedToMembershipId,session.tenantId,branchId,data.department).first();if(!valid)throw new Error("Choose an active employee from the selected department and branch.");}
  const id=crypto.randomUUID();const dueAt=data.dueAt?new Date(data.dueAt).toISOString().replace("T"," ").replace(".000Z",""):null;
  const status=data.assignedToMembershipId?"assigned":"pending";
  await DB.prepare(`INSERT INTO department_tasks(id,tenant_id,branch_id,department,task_type,location_label,service_point_id,room_id,description,priority,status,assigned_to_membership_id,created_by_membership_id,due_at,garment_count,laundry_service_type,laundry_charge_paise,maintenance_cost_paise)
    VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)`)
    .bind(id,session.tenantId,branchId,data.department,data.taskType,data.locationLabel,data.servicePointId,data.roomId,data.description,data.priority,status,data.assignedToMembershipId,session.membershipId,dueAt,data.garmentCount,data.laundryServiceType,data.laundryChargePaise,data.maintenanceCostPaise).run();
  await addEvent(DB,{tenantId:session.tenantId,branchId:branchId,taskId:id,actorMembershipId:session.membershipId,eventType:"task.created",toStatus:status,note:data.description});
  if(data.roomId&&data.department==="maintenance") await DB.prepare("UPDATE hotel_rooms SET room_status=CASE WHEN room_status='occupied' THEN room_status ELSE 'maintenance' END,updated_at=datetime('now') WHERE id=?1 AND tenant_id=?2 AND branch_id=?3").bind(data.roomId,session.tenantId,branchId).run();
  if(data.roomId&&data.department==="housekeeping"&&["clean_room","deep_clean"].includes(data.taskType)) await DB.prepare("UPDATE hotel_rooms SET room_status=CASE WHEN room_status='occupied' THEN room_status ELSE 'dirty' END,housekeeping_status='dirty',updated_at=datetime('now') WHERE id=?1 AND tenant_id=?2 AND branch_id=?3").bind(data.roomId,session.tenantId,branchId).run();
  await writeAuditLog(DB,{tenantId:session.tenantId,branchId:branchId,actorUserId:session.userId,action:`department_task.${data.department}.created`,entityType:"department_task",entityId:id,metadata:{taskType:data.taskType,priority:data.priority}});
  await notifyTenantSafely(DB,{tenantId:session.tenantId,branchId,eventKey:`department-task:new:${id}`,eventType:data.department==="maintenance"?"maintenance_request":"cleaning_request",title:data.department==="maintenance"?"New maintenance task":"New department task",body:`${data.locationLabel}: ${data.description}`,href:"/staff/departments",roleKeys:["owner","branch_manager","hotel_manager",data.department]});return {created:true,id};
});

export const claimDepartmentTask=createServerFn({method:"POST"}).validator(z.object({taskId:z.string().uuid()})).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host"));const {DB,session,branchId}=await departmentContext("service.manage");const department=roleDepartment(session.roleKey);
  const result=await DB.prepare(`UPDATE department_tasks SET assigned_to_membership_id=?1,status='assigned',updated_at=datetime('now') WHERE id=?2 AND tenant_id=?3 AND branch_id=?4 AND status='pending' AND assigned_to_membership_id IS NULL AND (?5 IS NULL OR department=?5)`)
    .bind(session.membershipId,data.taskId,session.tenantId,branchId,department).run();if((result.meta?.changes??0)!==1)throw new Error("Task has already been claimed or is outside your department.");
  await addEvent(DB,{tenantId:session.tenantId,branchId:branchId,taskId:data.taskId,actorMembershipId:session.membershipId,eventType:"task.claimed",fromStatus:"pending",toStatus:"assigned"});
  await writeAuditLog(DB,{tenantId:session.tenantId,branchId:branchId,actorUserId:session.userId,action:"department_task.claimed",entityType:"department_task",entityId:data.taskId});return {updated:true};
});

const updateInput=z.object({taskId:z.string().uuid(),status:z.enum(["pending","assigned","acknowledged","in_progress","completed","cancelled","escalated"]),note:z.string().max(1000).default(""),collectionStatus:z.enum(["not_applicable","pending","collected","processing","ready","delivered"]).optional(),deliveryStatus:z.enum(["not_applicable","pending","ready","delivered"]).optional(),laundryChargePaise:z.number().int().min(0).max(10000000).optional(),maintenanceCostPaise:z.number().int().min(0).max(100000000).optional()});
export const updateDepartmentTask=createServerFn({method:"POST"}).validator(updateInput).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host"));const {DB,session,branchId,manager}=await departmentContext("service.manage");const department=roleDepartment(session.roleKey);
  const task=await DB.prepare("SELECT department,status,assigned_to_membership_id AS assignedTo,room_id AS roomId,service_request_id AS requestId,collection_status AS collectionStatus,delivery_status AS deliveryStatus FROM department_tasks WHERE id=?1 AND tenant_id=?2 AND branch_id=?3").bind(data.taskId,session.tenantId,branchId).first<{department:Department;status:string;assignedTo:string|null;roomId:string|null;requestId:string|null;collectionStatus:string;deliveryStatus:string}>();
  if(!task)throw new Error("Task not found in your branch.");if(!manager&&task.department!==department)throw new Error("Task belongs to another department.");if(!manager&&task.assignedTo!==session.membershipId)throw new Error("Claim or get assigned this task before updating it.");
  const allowed:Record<string,string[]>={pending:["acknowledged","cancelled","escalated"],assigned:["acknowledged","cancelled","escalated"],acknowledged:["in_progress","cancelled","escalated"],in_progress:["completed","cancelled","escalated"],escalated:["assigned","acknowledged","in_progress","cancelled"],completed:[],cancelled:[]};
  if(data.status!==task.status&&!allowed[task.status]?.includes(data.status))throw new Error("Invalid task status transition. Refresh the board.");if(["completed","cancelled"].includes(task.status)&&data.status===task.status)throw new Error("Closed tasks cannot be edited.");if(data.status==="cancelled"&&!manager)throw new Error("Only a manager can cancel a task.");if(data.status==="escalated"&&!manager)throw new Error("Only a manager can escalate a task.");
  if(task.department==="laundry"){
    const collectionOrder=["not_applicable","pending","collected","processing","ready"];
    const deliveryOrder=["not_applicable","pending","ready","delivered"];
    const nextCollectionValue=data.collectionStatus??task.collectionStatus;
    const nextDeliveryValue=data.deliveryStatus??task.deliveryStatus;
    if(data.collectionStatus&&collectionOrder.indexOf(data.collectionStatus)<collectionOrder.indexOf(task.collectionStatus))throw new Error("Laundry collection status cannot move backwards.");
    if(data.deliveryStatus&&deliveryOrder.indexOf(data.deliveryStatus)<deliveryOrder.indexOf(task.deliveryStatus))throw new Error("Laundry delivery status cannot move backwards.");
    if(data.status!==task.status&&data.status==="completed"&&nextDeliveryValue!=="delivered")throw new Error("Mark the laundry delivery as delivered before completing this task.");
    if(nextDeliveryValue==="ready"&&nextCollectionValue!=="ready"&&nextCollectionValue!=="not_applicable")throw new Error("Laundry must be ready before delivery is scheduled.");
    if(nextDeliveryValue==="delivered"&&nextCollectionValue!=="ready")throw new Error("Laundry must be ready before it can be delivered.");
  }
  const nextCollection=data.collectionStatus??null;const nextDelivery=data.deliveryStatus??null;
  const result=await DB.prepare(`UPDATE department_tasks SET status=?1,acknowledged_at=CASE WHEN ?1='acknowledged' THEN datetime('now') ELSE acknowledged_at END,
    started_at=CASE WHEN ?1='in_progress' THEN COALESCE(started_at,datetime('now')) ELSE started_at END,
    completed_at=CASE WHEN ?1='completed' THEN datetime('now') ELSE completed_at END,
    completion_notes=CASE WHEN ?1='completed' THEN ?2 ELSE completion_notes END,
    collection_status=COALESCE(?3,collection_status),delivery_status=COALESCE(?4,delivery_status),
    laundry_charge_paise=COALESCE(?5,laundry_charge_paise),maintenance_cost_paise=COALESCE(?6,maintenance_cost_paise),
    updated_at=datetime('now') WHERE id=?7 AND tenant_id=?8 AND branch_id=?9 AND status=?10`)
    .bind(data.status,data.note,nextCollection,nextDelivery,data.laundryChargePaise??null,data.maintenanceCostPaise??null,data.taskId,session.tenantId,branchId,task.status).run();
  if((result.meta?.changes??0)!==1)throw new Error("Task changed while updating. Refresh and retry.");
  if(task.requestId&&data.status!==task.status){const guestStatus=data.status==="completed"?"completed":data.status==="in_progress"?"in_progress":data.status==="cancelled"?"cancelled":"open";await DB.prepare("UPDATE service_requests SET status=?1,updated_at=datetime('now') WHERE id=?2 AND tenant_id=?3 AND status IN ('open','in_progress')").bind(guestStatus,task.requestId,session.tenantId).run();}
  if(data.status!==task.status&&task.roomId&&task.department==="housekeeping"&&data.status==="in_progress")await DB.prepare("UPDATE hotel_rooms SET housekeeping_status='in_progress',updated_at=datetime('now') WHERE id=?1 AND tenant_id=?2 AND branch_id=?3 AND room_status<>'occupied'").bind(task.roomId,session.tenantId,branchId).run();
  if(data.status!==task.status&&task.roomId&&task.department==="housekeeping"&&data.status==="completed")await DB.prepare("UPDATE hotel_rooms SET housekeeping_status='clean',room_status=CASE WHEN room_status='dirty' THEN 'available' ELSE room_status END,updated_at=datetime('now') WHERE id=?1 AND tenant_id=?2 AND branch_id=?3 AND NOT EXISTS(SELECT 1 FROM guest_stays WHERE room_id=?1 AND tenant_id=?2 AND status='checked_in')").bind(task.roomId,session.tenantId,branchId).run();
  if(data.status!==task.status&&task.roomId&&task.department==="maintenance"&&data.status==="completed")await DB.prepare("UPDATE hotel_rooms SET room_status=CASE WHEN housekeeping_status IN ('clean','inspected') THEN 'available' ELSE 'dirty' END,updated_at=datetime('now') WHERE id=?1 AND tenant_id=?2 AND branch_id=?3 AND room_status='maintenance' AND NOT EXISTS(SELECT 1 FROM guest_stays WHERE room_id=?1 AND tenant_id=?2 AND status='checked_in')").bind(task.roomId,session.tenantId,branchId).run();
  await addEvent(DB,{tenantId:session.tenantId,branchId:branchId,taskId:data.taskId,actorMembershipId:session.membershipId,eventType:data.status===task.status?"task.details_updated":`task.${data.status}`,fromStatus:task.status,toStatus:data.status,note:data.note,metadata:{collectionStatus:nextCollection,deliveryStatus:nextDelivery,laundryChargePaise:data.laundryChargePaise,maintenanceCostPaise:data.maintenanceCostPaise}});
  await writeAuditLog(DB,{tenantId:session.tenantId,branchId:branchId,actorUserId:session.userId,action:`department_task.${data.status}`,entityType:"department_task",entityId:data.taskId});return {updated:true,status:data.status};
});

export const assignDepartmentTask=createServerFn({method:"POST"}).validator(z.object({taskId:z.string().uuid(),membershipId:z.string().uuid()})).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host"));const {DB,session,branchId,manager}=await departmentContext("service.manage");if(!manager)throw new Error("Only a manager can reassign department tasks.");
  const task=await DB.prepare("SELECT department,status,assigned_to_membership_id AS assignedTo FROM department_tasks WHERE id=?1 AND tenant_id=?2 AND branch_id=?3").bind(data.taskId,session.tenantId,branchId).first<{department:Department;status:string;assignedTo:string|null}>();if(!task||["completed","cancelled"].includes(task.status))throw new Error("Task is no longer assignable.");
  const eligible=await DB.prepare(`SELECT 1 FROM tenant_memberships m JOIN roles r ON r.id=m.role_id JOIN users u ON u.id=m.user_id JOIN staff_profiles p ON p.membership_id=m.id AND p.tenant_id=m.tenant_id WHERE m.id=?1 AND m.tenant_id=?2 AND m.branch_id=?3 AND m.status='active' AND u.status='active' AND p.employment_status='active' AND r.role_key=?4`).bind(data.membershipId,session.tenantId,branchId,task.department).first();if(!eligible)throw new Error("Select active staff from the same department and branch.");
  const result=await DB.prepare("UPDATE department_tasks SET assigned_to_membership_id=?1,status=CASE WHEN status IN ('pending','escalated') THEN 'assigned' ELSE status END,updated_at=datetime('now') WHERE id=?2 AND tenant_id=?3 AND branch_id=?4 AND status NOT IN ('completed','cancelled')").bind(data.membershipId,data.taskId,session.tenantId,branchId).run();if((result.meta?.changes??0)!==1)throw new Error("Task assignment changed. Refresh and retry.");
  await addEvent(DB,{tenantId:session.tenantId,branchId:branchId,taskId:data.taskId,actorMembershipId:session.membershipId,eventType:"task.reassigned",fromStatus:task.status,toStatus:task.status==="pending"||task.status==="escalated"?"assigned":task.status,metadata:{fromMembershipId:task.assignedTo,toMembershipId:data.membershipId}});
  await writeAuditLog(DB,{tenantId:session.tenantId,branchId:branchId,actorUserId:session.userId,action:"department_task.assigned",entityType:"department_task",entityId:data.taskId,metadata:{membershipId:data.membershipId}});return {updated:true};
});

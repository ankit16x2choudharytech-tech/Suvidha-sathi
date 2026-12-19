import type { D1Database } from "@cloudflare/workers-types";
import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { bindings } from "../bindings.server";
import { assertSameOriginHeaders, getCustomerSession, getStaffSession, requireStaffPermission, writeAuditLog } from "../auth.server";
import { resolveActiveQrPoint } from "../qr.server";
import { notifyTenantSafely } from "../notifications.server";

const slugSchema=z.string().min(2).max(80).regex(/^[a-z0-9-]+$/);
const categorySchema=z.enum(["wrong_order","missing_item","delayed_service","food_quality","room_issue","billing","other"]);
const departmentSchema=z.enum(["kitchen","service","front_desk","housekeeping","laundry","maintenance","billing","other"]);
type ComplaintRow={id:string;complaintNumber:string;category:string;description:string;department:string;status:string;orderId:string|null;resolution:string;ownerResponse:string;createdAt:string;updatedAt:string;servicePoint:string;pointType:string;assignedToMembershipId:string|null;assignedToName:string|null};
type ComplaintEventRow={complaintId:string;eventType:string;fromStatus:string|null;toStatus:string|null;note:string;createdAt:string;actorName:string|null};
type ComplaintStaffRow={membershipId:string;fullName:string;roleName:string;roleKey:string;department:string};
async function staffContext(permission:"complaints.read"|"complaints.manage"="complaints.read"){
  const {DB}=bindings();if(!DB)throw new Error("Complaint management is not configured.");
  const cookie=getRequestHeader("cookie");const session=await getStaffSession(new Request("https://complaints.invalid/",{headers:cookie?{cookie}:{}}),DB);
  if(!session||!session.branchId)throw new Error("Sign in with an assigned branch to access complaints.");
  await requireStaffPermission(DB,session,permission);return {DB,session};
}
async function hasPermission(DB:D1Database,membershipId:string,key:string){
  const row=await DB.prepare(`SELECT 1 AS ok FROM tenant_memberships m JOIN role_permissions rp ON rp.role_id=m.role_id JOIN permissions p ON p.id=rp.permission_id WHERE m.id=?1 AND m.status='active' AND p.permission_key=?2 LIMIT 1`).bind(membershipId,key).first<{ok:number}>();return Boolean(row);
}

export const createGuestComplaint=createServerFn({method:"POST"}).validator(z.object({slug:slugSchema,qrToken:z.string().regex(/^[a-f0-9]{64}$/),category:categorySchema,description:z.string().trim().min(5).max(2000),department:departmentSchema.default("front_desk"),orderId:z.string().uuid().optional(),idempotencyKey:z.string().uuid()})).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host"));const {DB}=bindings();if(!DB)throw new Error("Complaints are not configured.");
  const resolved=await resolveActiveQrPoint(DB,data.slug,data.qrToken);const point=resolved?{id:resolved.point_id,tenantId:resolved.tenant_id,branchId:resolved.branch_id}:null;
  if(!point?.branchId)throw new Error("This table or room QR is not active.");
  const session=await getCustomerSession(DB,getRequestHeader("cookie"),point.tenantId,point.id);if(!session)throw new Error("EMAIL_VERIFICATION_REQUIRED");
  if(data.orderId){const order=await DB.prepare("SELECT 1 AS ok FROM orders WHERE id=?1 AND tenant_id=?2 AND service_point_id=?3").bind(data.orderId,point.tenantId,point.id).first();if(!order)throw new Error("Selected order does not belong to this table or room.");}
  const fingerprint=JSON.stringify({pointId:point.id,category:data.category,description:data.description.trim(),department:data.department,orderId:data.orderId??null});
  const hashBytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(fingerprint));const requestHash=Array.from(new Uint8Array(hashBytes),b=>b.toString(16).padStart(2,"0")).join("");
  const duplicate=await DB.prepare("SELECT id,complaint_number AS complaintNumber,status,request_hash AS requestHash FROM customer_complaints WHERE tenant_id=?1 AND idempotency_key=?2").bind(point.tenantId,data.idempotencyKey).first<{id:string;complaintNumber:string;status:string;requestHash:string}>();
  if(duplicate){if(duplicate.requestHash!==requestHash)throw new Error("This complaint submission key was already used for different details. Please submit again.");return {id:duplicate.id,complaintNumber:duplicate.complaintNumber,status:duplicate.status};}
  const id=crypto.randomUUID();const complaintNumber=`CMP-${crypto.randomUUID().replaceAll("-","").slice(0,8).toUpperCase()}`;
  try{
    await DB.batch([
      DB.prepare(`INSERT INTO customer_complaints(id,tenant_id,branch_id,service_point_id,order_id,complaint_number,category,description,department,submitted_by_session_id,idempotency_key,request_hash)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)`).bind(id,point.tenantId,point.branchId,point.id,data.orderId??null,complaintNumber,data.category,data.description,data.department,session.sessionId,data.idempotencyKey,requestHash),
      DB.prepare(`INSERT INTO complaint_events(id,tenant_id,branch_id,complaint_id,event_type,to_status,note) VALUES(?1,?2,?3,?4,'complaint.submitted','submitted','Submitted by guest through QR')`).bind(crypto.randomUUID(),point.tenantId,point.branchId,id),
    ]);
  }catch(error){
    const retry=await DB.prepare("SELECT id,complaint_number AS complaintNumber,status,request_hash AS requestHash FROM customer_complaints WHERE tenant_id=?1 AND idempotency_key=?2").bind(point.tenantId,data.idempotencyKey).first<{id:string;complaintNumber:string;status:string;requestHash:string}>();
    if(retry){if(retry.requestHash!==requestHash)throw new Error("This complaint submission key was already used for different details. Please submit again.",{cause:error});return {id:retry.id,complaintNumber:retry.complaintNumber,status:retry.status};}
    throw error;
  }
  await notifyTenantSafely(DB,{tenantId:point.tenantId,branchId:point.branchId,eventKey:`complaint:new:${id}`,eventType:"complaint",title:`New complaint ${complaintNumber}`,body:`${data.category.replaceAll("_"," ")}: ${data.description.slice(0,180)}`,href:"/staff/complaints",roleKeys:["owner","branch_manager","restaurant_manager","hotel_manager","reception"]});
  return {id,complaintNumber,status:"submitted"};
});

export const getGuestComplaintStatus=createServerFn({method:"GET"}).validator(z.object({slug:slugSchema,qrToken:z.string().regex(/^[a-f0-9]{64}$/),complaintId:z.string().uuid()})).handler(async({data})=>{
  const {DB}=bindings();if(!DB)throw new Error("Complaint tracking is not configured.");
  const resolved=await resolveActiveQrPoint(DB,data.slug,data.qrToken);const point=resolved?{id:resolved.point_id,tenantId:resolved.tenant_id}:null;
  if(!point)throw new Error("This QR location is not active.");const session=await getCustomerSession(DB,getRequestHeader("cookie"),point.tenantId,point.id);if(!session)throw new Error("Your guest session has expired. Verify your email again to track this complaint.");
  const row=await DB.prepare(`SELECT id,complaint_number AS complaintNumber,category,status,resolution,owner_response AS ownerResponse,created_at AS createdAt,updated_at AS updatedAt FROM customer_complaints WHERE id=?1 AND tenant_id=?2 AND service_point_id=?3 AND submitted_by_session_id=?4`).bind(data.complaintId,point.tenantId,point.id,session.sessionId).first();
  if(!row)throw new Error("Complaint not found in this guest session.");return row as {id:string;complaintNumber:string;category:string;status:string;resolution:string;ownerResponse:string;createdAt:string;updatedAt:string};
});

export const getComplaintBoard=createServerFn({method:"GET"}).validator(z.object({offset:z.number().int().min(0).max(100000).default(0)}).optional()).handler(async({data})=>{
  setResponseHeader("Cache-Control","private, no-store, max-age=0");
  const {DB,session}=await staffContext();const canManage=await hasPermission(DB,session.membershipId,"complaints.manage");const offset=data?.offset??0;
  const [complaints,staff]=await Promise.all([
    DB.prepare(`SELECT c.id,c.complaint_number AS complaintNumber,c.category,c.description,c.department,c.status,c.order_id AS orderId,c.resolution,c.owner_response AS ownerResponse,c.created_at AS createdAt,c.updated_at AS updatedAt,sp.label AS servicePoint,sp.point_type AS pointType,c.assigned_to_membership_id AS assignedToMembershipId,u.full_name AS assignedToName
      FROM customer_complaints c JOIN service_points sp ON sp.id=c.service_point_id AND sp.tenant_id=c.tenant_id AND sp.branch_id=c.branch_id
      LEFT JOIN tenant_memberships m ON m.id=c.assigned_to_membership_id AND m.tenant_id=c.tenant_id LEFT JOIN users u ON u.id=m.user_id
      WHERE c.tenant_id=?1 AND c.branch_id=?2 AND (?3=1 OR c.assigned_to_membership_id=?4)
      ORDER BY CASE c.status WHEN 'submitted' THEN 0 WHEN 'under_review' THEN 1 WHEN 'assigned' THEN 2 WHEN 'in_progress' THEN 3 ELSE 4 END,c.created_at ASC,c.id ASC LIMIT 50 OFFSET ?5`).bind(session.tenantId,session.branchId,canManage?1:0,session.membershipId,offset).all<ComplaintRow>(),
    canManage?DB.prepare(`SELECT m.id AS membershipId,u.full_name AS fullName,r.name AS roleName,r.role_key AS roleKey,COALESCE(NULLIF(p.department,'general'),r.role_key) AS department FROM tenant_memberships m JOIN users u ON u.id=m.user_id JOIN roles r ON r.id=m.role_id LEFT JOIN staff_profiles p ON p.membership_id=m.id AND p.tenant_id=m.tenant_id
      WHERE m.tenant_id=?1 AND m.branch_id=?2 AND m.status='active' AND u.status='active' ORDER BY u.full_name`).bind(session.tenantId,session.branchId).all<ComplaintStaffRow>():Promise.resolve({results:[] as ComplaintStaffRow[]}),
  ]);
  const complaintIds=complaints.results.map(row=>row.id);
  const events=complaintIds.length?await DB.prepare(`SELECT e.complaint_id AS complaintId,e.event_type AS eventType,e.from_status AS fromStatus,e.to_status AS toStatus,e.note,e.created_at AS createdAt,u.full_name AS actorName FROM complaint_events e LEFT JOIN tenant_memberships m ON m.id=e.actor_membership_id LEFT JOIN users u ON u.id=m.user_id WHERE e.tenant_id=?1 AND e.branch_id=?2 AND e.complaint_id IN (${complaintIds.map((_,i)=>`?${i+3}`).join(",")}) ORDER BY e.created_at DESC LIMIT 500`).bind(session.tenantId,session.branchId,...complaintIds).all<ComplaintEventRow>():{results:[] as ComplaintEventRow[]};
  const eventMap=new Map<string,ComplaintEventRow[]>();for(const event of events.results){const list=eventMap.get(event.complaintId)??[];list.push(event);eventMap.set(event.complaintId,list);}
  return {complaints:complaints.results.map(c=>({...c,events:eventMap.get(c.id)??[]})),staff:staff.results,canManage,staffName:session.fullName,membershipId:session.membershipId,nextOffset:offset+complaints.results.length,hasMore:complaints.results.length===50};
});

export const updateCustomerComplaint=createServerFn({method:"POST"}).validator(z.object({complaintId:z.string().uuid(),status:z.enum(["under_review","assigned","in_progress","resolved","closed"]),assignedToMembershipId:z.string().uuid().nullable().optional(),resolution:z.string().max(2000).default(""),ownerResponse:z.string().max(2000).default(""),note:z.string().max(500).default("")})).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host"));const {DB,session}=await staffContext();const canManage=await hasPermission(DB,session.membershipId,"complaints.manage");
  const current=await DB.prepare("SELECT id,status,department,assigned_to_membership_id AS assignedToMembershipId FROM customer_complaints WHERE id=?1 AND tenant_id=?2 AND branch_id=?3").bind(data.complaintId,session.tenantId,session.branchId).first<{id:string;status:string;department:string;assignedToMembershipId:string|null}>();if(!current)throw new Error("Complaint not found in your branch.");
  const allowedNext:Record<string,string[]>={submitted:["under_review"],under_review:["assigned","in_progress"],assigned:["in_progress"],in_progress:["resolved"],resolved:["closed"],closed:[]};
  if(data.status!==current.status&&!allowedNext[current.status]?.includes(data.status))throw new Error("This complaint status transition is not allowed.");
  if(!canManage&&(current.assignedToMembershipId!==session.membershipId||!(["assigned","in_progress"].includes(current.status)&&["in_progress","resolved"].includes(data.status))))throw new Error("Only a manager or the assigned employee can update this complaint.");
  if(data.status==="resolved"&&data.resolution.trim().length<5)throw new Error("Add a clear resolution before resolving the complaint.");
  if(data.status==="closed"&&current.status!=="resolved")throw new Error("A complaint must be resolved before it can be closed.");
  let assignedTo=current.assignedToMembershipId;
  if(data.assignedToMembershipId!==undefined){if(!canManage)throw new Error("Only managers can assign complaints.");assignedTo=data.assignedToMembershipId;if(assignedTo){const eligible=await DB.prepare(`SELECT r.role_key AS roleKey,COALESCE(NULLIF(p.department,'general'),r.role_key) AS department FROM tenant_memberships m JOIN users u ON u.id=m.user_id JOIN roles r ON r.id=m.role_id LEFT JOIN staff_profiles p ON p.membership_id=m.id AND p.tenant_id=m.tenant_id WHERE m.id=?1 AND m.tenant_id=?2 AND m.branch_id=?3 AND m.status='active' AND u.status='active'`).bind(assignedTo,session.tenantId,session.branchId).first<{roleKey:string;department:string}>();if(!eligible)throw new Error("Choose an active employee from this branch.");const managerRoles=["owner","branch_manager","restaurant_manager","hotel_manager","reception"];const roleTargets:Record<string,string[]>={kitchen:["kitchen"],service:["waiter"],front_desk:["reception"],housekeeping:["housekeeping"],laundry:["laundry"],maintenance:["maintenance"],billing:["cashier"],other:[]};if(!managerRoles.includes(eligible.roleKey)&&!roleTargets[current.department]?.includes(eligible.roleKey)&&eligible.department!==current.department)throw new Error("Choose an employee from the complaint's department.");}}
  if(data.status==="assigned"&&!assignedTo)throw new Error("Assign the complaint to an employee before marking it assigned.");
  const nowStatus=data.status;const resolvedAt=nowStatus==="resolved"?"datetime('now')":"resolved_at";const closedAt=nowStatus==="closed"?"datetime('now')":"closed_at";
  const eventType=data.status===current.status&&assignedTo!==current.assignedToMembershipId?"complaint.assigned":`complaint.${data.status}`;
  const results=await DB.batch([
    DB.prepare(`UPDATE customer_complaints SET status=?1,assigned_to_membership_id=?2,resolution=CASE WHEN ?3<>'' THEN ?3 ELSE resolution END,owner_response=CASE WHEN ?4<>'' THEN ?4 ELSE owner_response END,updated_at=datetime('now'),resolved_at=${resolvedAt},closed_at=${closedAt} WHERE id=?5 AND tenant_id=?6 AND branch_id=?7 AND status=?8`)
      .bind(nowStatus,assignedTo,data.resolution.trim(),data.ownerResponse.trim(),data.complaintId,session.tenantId,session.branchId,current.status),
    DB.prepare(`INSERT INTO complaint_events(id,tenant_id,branch_id,complaint_id,actor_membership_id,event_type,from_status,to_status,note) SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9 WHERE EXISTS(SELECT 1 FROM customer_complaints WHERE id=?4 AND tenant_id=?2 AND branch_id=?3 AND status=?8)`)
      .bind(crypto.randomUUID(),session.tenantId,session.branchId,data.complaintId,session.membershipId,eventType,current.status,nowStatus,data.note||data.resolution||data.ownerResponse||""),
  ]);
  if((results[0].meta?.changes??0)!==1||(results[1].meta?.changes??0)!==1)throw new Error("Complaint changed while you were updating it. Refresh and try again.");
  await writeAuditLog(DB,{tenantId:session.tenantId,branchId:session.branchId,actorUserId:session.userId,action:eventType,entityType:"customer_complaint",entityId:data.complaintId});
  return {updated:true,status:nowStatus,assignedToMembershipId:assignedTo};
});

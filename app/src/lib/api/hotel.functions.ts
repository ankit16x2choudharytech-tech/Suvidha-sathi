import type { D1Database } from "@cloudflare/workers-types";
import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { bindings } from "../bindings.server";
import { assertSameOriginHeaders, getStaffSession, requireStaffPermission, writeAuditLog } from "../auth.server";

type HotelRoomRow = {id:string;servicePointId:string|null;servicePointCode:string|null;servicePointLabel:string|null;roomNumber:string;roomType:string;floorLabel:string;capacityAdults:number;capacityChildren:number;baseRatePaise:number;roomStatus:string;housekeepingStatus:string;stayId:string|null;guestName:string|null;guestPhone:string|null;expectedCheckOutAt:string|null};
type HotelReservationRow = {id:string;guestName:string;guestPhone:string;guestEmail:string;checkInDate:string;checkOutDate:string;status:string;roomNumber:string;adults:number;children:number;ratePaise:number};
type HotelStayRow = {id:string;guestName:string;guestPhone:string;guestEmail:string;checkInAt:string;expectedCheckOutAt:string;checkedOutAt:string|null;status:string;ratePaise:number;roomNumber:string;roomType:string};
function isValidDateOnly(value:string){const date=new Date(`${value}T00:00:00.000Z`);return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;}

async function hotelContext(permission: "hotel.read" | "hotel.manage" = "hotel.read") {
  const { DB } = bindings();
  if (!DB) throw new Error("Hotel management is not configured.");
  const cookie = getRequestHeader("cookie");
  const session = await getStaffSession(new Request("https://hotel.invalid/", { headers: cookie ? { cookie } : {} }), DB);
  if (!session) throw new Error("Your staff session has expired. Sign in again.");
  if (!session.branchId) throw new Error("Hotel PMS access requires an assigned branch.");
  await requireStaffPermission(DB, session, permission);
  const tenant = await DB.prepare("SELECT business_type FROM tenants WHERE id = ?1 AND status = 'active'").bind(session.tenantId).first<{business_type:string}>();
  if (!tenant || !["hotel","resort","both"].includes(tenant.business_type)) throw new Error("Hotel PMS is available only for hotel and resort businesses.");
  return { DB, session };
}

export const getHotelBoard = createServerFn({method:"GET"}).handler(async () => {
  const {DB,session}=await hotelContext("hotel.read");
  const [rooms,reservations,stays,roomPoints]=await Promise.all([
    DB.prepare(`SELECT r.id,r.service_point_id AS servicePointId,sp.code AS servicePointCode,sp.label AS servicePointLabel,r.room_number AS roomNumber,r.room_type AS roomType,r.floor_label AS floorLabel,r.capacity_adults AS capacityAdults,r.capacity_children AS capacityChildren,r.base_rate_paise AS baseRatePaise,r.room_status AS roomStatus,r.housekeeping_status AS housekeepingStatus,
      s.id AS stayId,s.guest_name AS guestName,s.guest_phone AS guestPhone,s.expected_check_out_at AS expectedCheckOutAt
      FROM hotel_rooms r LEFT JOIN guest_stays s ON s.room_id=r.id AND s.tenant_id=r.tenant_id AND s.status='checked_in'
      LEFT JOIN service_points sp ON sp.id=r.service_point_id AND sp.tenant_id=r.tenant_id
      WHERE r.tenant_id=?1 AND r.branch_id=?2 AND r.active=1 ORDER BY r.room_number`).bind(session.tenantId,session.branchId).all<HotelRoomRow>(),
    DB.prepare(`SELECT v.id,v.guest_name AS guestName,v.guest_phone AS guestPhone,v.guest_email AS guestEmail,v.check_in_date AS checkInDate,v.check_out_date AS checkOutDate,v.status,r.room_number AS roomNumber,v.adults,v.children,v.rate_paise AS ratePaise
      FROM hotel_reservations v JOIN hotel_rooms r ON r.id=v.room_id AND r.tenant_id=v.tenant_id AND r.branch_id=v.branch_id
      WHERE v.tenant_id=?1 AND v.branch_id=?2 AND v.status IN ('pending','confirmed','checked_in') ORDER BY v.check_in_date LIMIT 100`).bind(session.tenantId,session.branchId).all<HotelReservationRow>(),
    DB.prepare(`SELECT s.id,s.guest_name AS guestName,s.guest_phone AS guestPhone,s.guest_email AS guestEmail,s.check_in_at AS checkInAt,s.expected_check_out_at AS expectedCheckOutAt,s.checked_out_at AS checkedOutAt,s.status,s.rate_paise AS ratePaise,r.room_number AS roomNumber,r.room_type AS roomType
      FROM guest_stays s JOIN hotel_rooms r ON r.id=s.room_id AND r.tenant_id=s.tenant_id AND r.branch_id=s.branch_id
      WHERE s.tenant_id=?1 AND s.branch_id=?2 ORDER BY s.check_in_at DESC LIMIT 100`).bind(session.tenantId,session.branchId).all<HotelStayRow>(),
    DB.prepare(`SELECT id,code,label FROM service_points WHERE tenant_id=?1 AND branch_id=?2 AND active=1 AND point_type='room' ORDER BY code`).bind(session.tenantId,session.branchId).all<{id:string;code:string;label:string}>()
  ]);
  const branch=await DB.prepare("SELECT name FROM branches WHERE id=?1 AND tenant_id=?2").bind(session.branchId,session.tenantId).first<{name:string}>();
  return {rooms:rooms.results,reservations:reservations.results,stays:stays.results,roomPoints:roomPoints.results,canManage:await canManage(DB,session.membershipId),branchName:branch?.name??"Assigned branch"};
});

async function canManage(db: D1Database, membershipId: string) {
  const row=await db.prepare(`SELECT 1 AS ok FROM tenant_memberships m JOIN role_permissions rp ON rp.role_id=m.role_id JOIN permissions p ON p.id=rp.permission_id WHERE m.id=?1 AND m.status='active' AND p.permission_key='hotel.manage' LIMIT 1`).bind(membershipId).first();
  return Boolean(row);
}

export const createHotelRoom=createServerFn({method:"POST"}).validator(z.object({roomNumber:z.string().trim().min(1).max(30),roomType:z.string().trim().min(1).max(60),floorLabel:z.string().trim().max(30).default(""),capacityAdults:z.number().int().min(1).max(20),capacityChildren:z.number().int().min(0).max(20),baseRatePaise:z.number().int().min(0).max(100000000),servicePointId:z.string().uuid().nullable().default(null)})).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host")); const {DB,session}=await hotelContext("hotel.manage");
  if(data.servicePointId){const point=await DB.prepare("SELECT id FROM service_points WHERE id=?1 AND tenant_id=?2 AND branch_id=?3 AND point_type='room' AND active=1 AND NOT EXISTS(SELECT 1 FROM hotel_rooms WHERE service_point_id=?1 AND tenant_id=?2)").bind(data.servicePointId,session.tenantId,session.branchId).first();if(!point)throw new Error("Choose an unlinked active room QR from this branch.");}
  const id=crypto.randomUUID(); await DB.prepare(`INSERT INTO hotel_rooms(id,tenant_id,branch_id,service_point_id,room_number,room_type,floor_label,capacity_adults,capacity_children,base_rate_paise) SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10 WHERE EXISTS(SELECT 1 FROM branches WHERE id=?3 AND tenant_id=?2 AND active=1)`).bind(id,session.tenantId,session.branchId,data.servicePointId,data.roomNumber,data.roomType,data.floorLabel,data.capacityAdults,data.capacityChildren,data.baseRatePaise).run();
  const room=await DB.prepare("SELECT id FROM hotel_rooms WHERE id=?1 AND tenant_id=?2").bind(id,session.tenantId).first(); if(!room) throw new Error("Room number already exists or branch is unavailable.");
  await writeAuditLog(DB,{tenantId:session.tenantId,branchId:session.branchId,actorUserId:session.userId,action:"hotel.room.created",entityType:"hotel_room",entityId:id,metadata:{roomNumber:data.roomNumber,servicePointId:data.servicePointId}}); return {created:true,id};
});

export const linkHotelRoomQr=createServerFn({method:"POST"}).validator(z.object({roomId:z.string().uuid(),servicePointId:z.string().uuid().nullable()})).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host"));const {DB,session}=await hotelContext("hotel.manage");
  const room=await DB.prepare("SELECT id FROM hotel_rooms WHERE id=?1 AND tenant_id=?2 AND branch_id=?3 AND active=1 AND room_status<>'occupied' AND NOT EXISTS(SELECT 1 FROM guest_stays WHERE room_id=?1 AND tenant_id=?2 AND branch_id=?3 AND status='checked_in')").bind(data.roomId,session.tenantId,session.branchId).first();if(!room)throw new Error("Room is occupied, inactive or outside your branch.");
  if(data.servicePointId){const point=await DB.prepare("SELECT id FROM service_points WHERE id=?1 AND tenant_id=?2 AND branch_id=?3 AND point_type='room' AND active=1 AND NOT EXISTS(SELECT 1 FROM hotel_rooms WHERE service_point_id=?1 AND tenant_id=?2 AND id<>?4)").bind(data.servicePointId,session.tenantId,session.branchId,data.roomId).first();if(!point)throw new Error("QR is already linked, inactive or belongs to another branch.");}
  await DB.prepare("UPDATE hotel_rooms SET service_point_id=?1,updated_at=datetime('now') WHERE id=?2 AND tenant_id=?3 AND branch_id=?4 AND room_status<>'occupied'").bind(data.servicePointId,data.roomId,session.tenantId,session.branchId).run();
  await writeAuditLog(DB,{tenantId:session.tenantId,branchId:session.branchId,actorUserId:session.userId,action:"hotel.room.qr_linked",entityType:"hotel_room",entityId:data.roomId,metadata:{servicePointId:data.servicePointId}});return {updated:true};
});

const reservationInput=z.object({roomId:z.string().uuid(),guestName:z.string().trim().min(2).max(120),guestEmail:z.string().trim().email().max(254).or(z.literal("")),guestPhone:z.string().trim().max(30),adults:z.number().int().min(1).max(20),children:z.number().int().min(0).max(20),checkInDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),checkOutDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),ratePaise:z.number().int().min(0).max(100000000),specialRequests:z.string().max(1000)});
export const createHotelReservation=createServerFn({method:"POST"}).validator(reservationInput).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host")); const {DB,session}=await hotelContext("hotel.manage");
  if(!isValidDateOnly(data.checkInDate)||!isValidDateOnly(data.checkOutDate)) throw new Error("Enter valid check-in and check-out dates.");
  if(data.checkOutDate<=data.checkInDate) throw new Error("Check-out date must be after check-in date.");
  if(data.checkInDate<new Date().toISOString().slice(0,10)) throw new Error("Check-in date cannot be in the past.");
  const room=await DB.prepare("SELECT id,capacity_adults AS adults,capacity_children AS children FROM hotel_rooms WHERE id=?1 AND tenant_id=?2 AND branch_id=?3 AND active=1").bind(data.roomId,session.tenantId,session.branchId).first<{id:string;adults:number;children:number}>();
  if(!room) throw new Error("Room not found in your branch."); if(data.adults>room.adults||data.children>room.children) throw new Error("Guest count exceeds room capacity.");
  const conflict=await DB.prepare(`SELECT 1 AS conflict FROM hotel_reservations WHERE tenant_id=?1 AND branch_id=?2 AND room_id=?3 AND status IN ('pending','confirmed','checked_in') AND check_in_date < ?5 AND check_out_date > ?4 LIMIT 1`).bind(session.tenantId,session.branchId,data.roomId,data.checkInDate,data.checkOutDate).first();
  const occupied=await DB.prepare(`SELECT 1 AS conflict FROM guest_stays WHERE tenant_id=?1 AND branch_id=?2 AND room_id=?3 AND status='checked_in' AND expected_check_out_at > ?4 LIMIT 1`).bind(session.tenantId,session.branchId,data.roomId,data.checkInDate).first();
  if(conflict||occupied) throw new Error("Room is already reserved or occupied for the selected dates.");
  const id=crypto.randomUUID(); const inserted=await DB.prepare(`INSERT INTO hotel_reservations(id,tenant_id,branch_id,room_id,guest_name,guest_email,guest_phone,adults,children,check_in_date,check_out_date,rate_paise,special_requests,created_by_membership_id)
    SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14
    WHERE EXISTS(SELECT 1 FROM hotel_rooms WHERE id=?4 AND tenant_id=?2 AND branch_id=?3 AND active=1 AND room_status NOT IN ('maintenance','out_of_service'))
      AND NOT EXISTS(SELECT 1 FROM hotel_reservations WHERE tenant_id=?2 AND branch_id=?3 AND room_id=?4 AND status IN ('pending','confirmed','checked_in') AND check_in_date < ?11 AND check_out_date > ?10)
      AND NOT EXISTS(SELECT 1 FROM guest_stays WHERE tenant_id=?2 AND branch_id=?3 AND room_id=?4 AND status='checked_in' AND expected_check_out_at > ?10)`)
    .bind(id,session.tenantId,session.branchId,data.roomId,data.guestName,data.guestEmail,data.guestPhone,data.adults,data.children,data.checkInDate,data.checkOutDate,data.ratePaise,data.specialRequests,session.membershipId).run();
  if((inserted.meta?.changes??0)!==1) throw new Error("Room availability changed while saving. Refresh and choose another room or date range.");
  await writeAuditLog(DB,{tenantId:session.tenantId,branchId:session.branchId,actorUserId:session.userId,action:"hotel.reservation.created",entityType:"hotel_reservation",entityId:id}); return {created:true,id};
});

export const checkInHotelGuest=createServerFn({method:"POST"}).validator(z.object({reservationId:z.string().uuid().optional(),roomId:z.string().uuid(),guestName:z.string().trim().min(2).max(120),guestEmail:z.string().trim().email().max(254).or(z.literal("")),guestPhone:z.string().trim().max(30),adults:z.number().int().min(1).max(20),children:z.number().int().min(0).max(20),expectedCheckOutAt:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),ratePaise:z.number().int().min(0).max(100000000)})).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host")); const {DB,session}=await hotelContext("hotel.manage");
  const room=await DB.prepare("SELECT id,capacity_adults AS adults,capacity_children AS children,room_status AS roomStatus,housekeeping_status AS housekeepingStatus FROM hotel_rooms WHERE id=?1 AND tenant_id=?2 AND branch_id=?3 AND active=1").bind(data.roomId,session.tenantId,session.branchId).first<{id:string;adults:number;children:number;roomStatus:string;housekeepingStatus:string}>();
  if(!room) throw new Error("Room not found."); if(data.adults>room.adults||data.children>room.children) throw new Error("Guest count exceeds room capacity."); if(room.roomStatus!=="available"||!["clean","inspected"].includes(room.housekeepingStatus)) throw new Error("Room is not ready for check-in.");
  if(!isValidDateOnly(data.expectedCheckOutAt)||data.expectedCheckOutAt<=new Date().toISOString().slice(0,10)) throw new Error("Expected check-out must be a valid future date.");
  const id=crypto.randomUUID(); const reservationId=data.reservationId??null;
  const statements=[];
  let guest = {guestName:data.guestName,guestEmail:data.guestEmail,guestPhone:data.guestPhone,adults:data.adults,children:data.children,ratePaise:data.ratePaise};
  if(reservationId){ const reservation=await DB.prepare("SELECT id,guest_name AS guestName,guest_email AS guestEmail,guest_phone AS guestPhone,adults,children,rate_paise AS ratePaise,room_id AS roomId,status,check_in_date AS checkInDate,check_out_date AS checkOutDate FROM hotel_reservations WHERE id=?1 AND tenant_id=?2 AND branch_id=?3").bind(reservationId,session.tenantId,session.branchId).first<{id:string;guestName:string;guestEmail:string;guestPhone:string;adults:number;children:number;ratePaise:number;roomId:string;status:string;checkInDate:string;checkOutDate:string}>(); if(!reservation||reservation.roomId!==data.roomId||!["confirmed","pending"].includes(reservation.status)) throw new Error("Reservation is not eligible for check-in."); if(reservation.checkOutDate!==data.expectedCheckOutAt) throw new Error("Expected check-out must match the reservation."); if(reservation.checkInDate>new Date().toISOString().slice(0,10)) throw new Error("Guest cannot check in before the reservation date."); guest={guestName:reservation.guestName,guestEmail:reservation.guestEmail,guestPhone:reservation.guestPhone,adults:reservation.adults,children:reservation.children,ratePaise:reservation.ratePaise}; }
  const insert=DB.prepare(`INSERT INTO guest_stays(id,tenant_id,branch_id,room_id,reservation_id,guest_name,guest_email,guest_phone,adults,children,expected_check_out_at,rate_paise,checked_in_by_membership_id) SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13 WHERE EXISTS(SELECT 1 FROM hotel_rooms WHERE id=?4 AND tenant_id=?2 AND branch_id=?3 AND active=1 AND room_status='available' AND housekeeping_status IN ('clean','inspected'))
      AND NOT EXISTS(SELECT 1 FROM guest_stays WHERE tenant_id=?2 AND branch_id=?3 AND room_id=?4 AND status='checked_in')
      AND (?5 IS NULL OR EXISTS(SELECT 1 FROM hotel_reservations WHERE id=?5 AND tenant_id=?2 AND branch_id=?3 AND room_id=?4 AND status IN ('confirmed','pending')))`).bind(id,session.tenantId,session.branchId,data.roomId,reservationId,guest.guestName,guest.guestEmail,guest.guestPhone,guest.adults,guest.children,data.expectedCheckOutAt,guest.ratePaise,session.membershipId);
  const inserted=await insert.run(); if((inserted.meta?.changes??0)!==1) throw new Error("Room was checked in concurrently or is unavailable. Refresh and try again.");
  if(reservationId) statements.push(DB.prepare("UPDATE hotel_reservations SET status='checked_in',updated_at=datetime('now') WHERE id=?1 AND tenant_id=?2 AND branch_id=?3 AND status IN ('confirmed','pending')").bind(reservationId,session.tenantId,session.branchId));
  statements.push(DB.prepare("UPDATE hotel_rooms SET room_status='occupied',updated_at=datetime('now') WHERE id=?1 AND tenant_id=?2 AND branch_id=?3 AND active=1").bind(data.roomId,session.tenantId,session.branchId));
  await DB.batch(statements);
  await writeAuditLog(DB,{tenantId:session.tenantId,branchId:session.branchId,actorUserId:session.userId,action:"hotel.guest.checked_in",entityType:"guest_stay",entityId:id}); return {checkedIn:true,id};
});

export const checkOutHotelGuest=createServerFn({method:"POST"}).validator(z.object({stayId:z.string().uuid()})).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host")); const {DB,session}=await hotelContext("hotel.manage");
  const stay=await DB.prepare("SELECT s.room_id AS roomId,s.reservation_id AS reservationId,s.rate_paise AS ratePaise,s.check_in_at AS checkInAt,r.room_number AS roomNumber FROM guest_stays s JOIN hotel_rooms r ON r.id=s.room_id AND r.tenant_id=s.tenant_id AND r.branch_id=s.branch_id WHERE s.id=?1 AND s.tenant_id=?2 AND s.branch_id=?3 AND s.status='checked_in'").bind(data.stayId,session.tenantId,session.branchId).first<{roomId:string;reservationId:string|null;ratePaise:number;checkInAt:string;roomNumber:string}>(); if(!stay) throw new Error("Active guest stay not found.");
  const nightsRow=await DB.prepare("SELECT MAX(1,CAST(julianday(date('now'))-julianday(date(?1)) AS INTEGER)) AS nights").bind(stay.checkInAt).first<{nights:number}>();
  const nights=Math.max(1,nightsRow?.nights??1); const roomCharge=stay.ratePaise*nights;
  const statements=[];
  if(roomCharge>0) statements.push(DB.prepare(`INSERT INTO guest_folio_charges(id,tenant_id,branch_id,stay_id,source_type,source_id,description,department,amount_paise,created_by_membership_id)
    SELECT ?1,?2,?3,?4,'room_rate',?5,?6,'front_desk',?7,?8 WHERE EXISTS(SELECT 1 FROM guest_stays WHERE id=?4 AND tenant_id=?2 AND branch_id=?3 AND status='checked_in')
      AND NOT EXISTS(SELECT 1 FROM guest_folio_charges WHERE tenant_id=?2 AND source_type='room_rate' AND source_id=?5)`)
    .bind(crypto.randomUUID(),session.tenantId,session.branchId,data.stayId,data.stayId,`Room tariff · Room ${stay.roomNumber} · ${nights} night${nights===1?"":"s"}`,roomCharge,session.membershipId));
  statements.push(DB.prepare("UPDATE guest_stays SET status='checked_out',checked_out_at=datetime('now'),checked_out_by_membership_id=?1 WHERE id=?2 AND tenant_id=?3 AND branch_id=?4 AND status='checked_in'").bind(session.membershipId,data.stayId,session.tenantId,session.branchId));
  if(stay.reservationId) statements.push(DB.prepare("UPDATE hotel_reservations SET status='completed',updated_at=datetime('now') WHERE id=?1 AND tenant_id=?2 AND branch_id=?3 AND status='checked_in'").bind(stay.reservationId,session.tenantId,session.branchId));
  statements.push(DB.prepare("UPDATE hotel_rooms SET room_status='dirty',housekeeping_status='dirty',updated_at=datetime('now') WHERE id=?1 AND tenant_id=?2 AND branch_id=?3").bind(stay.roomId,session.tenantId,session.branchId));
  const results=await DB.batch(statements); const stayUpdate=results[roomCharge>0?1:0]; if((stayUpdate.meta?.changes??0)!==1) throw new Error("Guest stay changed during checkout. Refresh and try again.");
  await writeAuditLog(DB,{tenantId:session.tenantId,branchId:session.branchId,actorUserId:session.userId,action:"hotel.guest.checked_out",entityType:"guest_stay",entityId:data.stayId}); return {checkedOut:true};
});

export const updateHotelRoomStatus=createServerFn({method:"POST"}).validator(z.object({roomId:z.string().uuid(),roomStatus:z.enum(["available","dirty","maintenance","out_of_service"]),housekeepingStatus:z.enum(["clean","dirty","in_progress","inspected"])})).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host")); const {DB,session}=await hotelContext("hotel.manage");
  if(data.roomStatus==="available"&&!["clean","inspected"].includes(data.housekeepingStatus)) throw new Error("A room must be clean or inspected before being marked available.");
  const result=await DB.prepare(`UPDATE hotel_rooms SET room_status=CASE WHEN room_status='occupied' THEN 'occupied' ELSE ?1 END,housekeeping_status=?2,updated_at=datetime('now') WHERE id=?3 AND tenant_id=?4 AND branch_id=?5 AND active=1 AND NOT EXISTS(SELECT 1 FROM guest_stays WHERE room_id=?3 AND tenant_id=?4 AND status='checked_in')`).bind(data.roomStatus,data.housekeepingStatus,data.roomId,session.tenantId,session.branchId).run();
  if((result.meta?.changes??0)!==1) throw new Error("Room is occupied, unavailable or outside your branch.");
  await writeAuditLog(DB,{tenantId:session.tenantId,branchId:session.branchId,actorUserId:session.userId,action:"hotel.room.status_updated",entityType:"hotel_room",entityId:data.roomId,metadata:{roomStatus:data.roomStatus,housekeepingStatus:data.housekeepingStatus}}); return {updated:true};
});

type FolioChargeRow = {id:string;sourceType:string;sourceId:string|null;description:string;department:string;amountPaise:number;taxPaise:number;status:string;voidReason:string;createdAt:string;employee:string};
type FolioPaymentRow = {id:string;transactionType:string;paymentMethod:string;amountPaise:number;reference:string;note:string;createdAt:string;employee:string};
type FolioOrderCandidate = {id:string;orderNumber:number;amountPaise:number;status:string;createdAt:string;servicePointLabel:string};
type FolioLaundryCandidate = {id:string;taskType:string;description:string;amountPaise:number;completedAt:string;roomNumber:string};
const folioStayInput = z.object({ stayId: z.string().uuid() });
export const getGuestFolio = createServerFn({ method: "GET" }).validator(folioStayInput).handler(async ({ data }) => {
  const { DB, session } = await hotelContext("hotel.read");
  const stay = await DB.prepare(`SELECT s.id,s.guest_name AS guestName,s.guest_email AS guestEmail,s.guest_phone AS guestPhone,s.status,s.check_in_at AS checkInAt,s.expected_check_out_at AS expectedCheckOutAt,s.checked_out_at AS checkedOutAt,s.rate_paise AS ratePaise,r.room_number AS roomNumber,r.room_type AS roomType
    FROM guest_stays s JOIN hotel_rooms r ON r.id=s.room_id AND r.tenant_id=s.tenant_id AND r.branch_id=s.branch_id
    WHERE s.id=?1 AND s.tenant_id=?2 AND s.branch_id=?3`).bind(data.stayId, session.tenantId, session.branchId).first<{
      id:string;guestName:string;guestEmail:string;guestPhone:string;status:string;checkInAt:string;expectedCheckOutAt:string;checkedOutAt:string|null;ratePaise:number;roomNumber:string;roomType:string;
    }>();
  if (!stay) throw new Error("Guest stay not found in your branch.");
  const [charges, payments, roomOrders, laundryTasks] = await Promise.all([
    DB.prepare(`SELECT c.id,c.source_type AS sourceType,c.source_id AS sourceId,c.description,c.department,c.amount_paise AS amountPaise,c.tax_paise AS taxPaise,c.status,c.void_reason AS voidReason,c.created_at AS createdAt,u.full_name AS employee
      FROM guest_folio_charges c JOIN tenant_memberships m ON m.id=c.created_by_membership_id JOIN users u ON u.id=m.user_id
      WHERE c.tenant_id=?1 AND c.branch_id=?2 AND c.stay_id=?3 ORDER BY c.created_at DESC`).bind(session.tenantId,session.branchId,data.stayId).all<FolioChargeRow>(),
    DB.prepare(`SELECT p.id,p.transaction_type AS transactionType,p.payment_method AS paymentMethod,p.amount_paise AS amountPaise,p.reference,p.note,p.created_at AS createdAt,u.full_name AS employee
      FROM guest_folio_payments p JOIN tenant_memberships m ON m.id=p.recorded_by_membership_id JOIN users u ON u.id=m.user_id
      WHERE p.tenant_id=?1 AND p.branch_id=?2 AND p.stay_id=?3 ORDER BY p.created_at DESC`).bind(session.tenantId,session.branchId,data.stayId).all<FolioPaymentRow>(),
    DB.prepare(`SELECT o.id,o.order_number AS orderNumber,MAX(0,o.total_paise-o.discount_paise) AS amountPaise,o.status,o.created_at AS createdAt,sp.label AS servicePointLabel
      FROM orders o JOIN service_points sp ON sp.id=o.service_point_id AND sp.tenant_id=o.tenant_id
      JOIN hotel_rooms hr ON hr.service_point_id=sp.id AND hr.tenant_id=sp.tenant_id AND hr.branch_id=sp.branch_id
      WHERE o.tenant_id=?1 AND sp.branch_id=?2 AND hr.id=(SELECT room_id FROM guest_stays WHERE id=?3 AND tenant_id=?1 AND branch_id=?2)
        AND EXISTS(SELECT 1 FROM guest_stays gs WHERE gs.id=?3 AND gs.tenant_id=?1 AND gs.branch_id=?2 AND gs.status='checked_in')
        AND o.payment_method='room_charge' AND o.payment_status<>'paid' AND o.status<>'cancelled'
        AND NOT EXISTS(SELECT 1 FROM payment_transactions pt WHERE pt.tenant_id=o.tenant_id AND pt.order_id=o.id) AND NOT EXISTS(SELECT 1 FROM manual_payment_transactions pt WHERE pt.tenant_id=o.tenant_id AND pt.order_id=o.id)
        AND NOT EXISTS(SELECT 1 FROM guest_folio_charges fc WHERE fc.tenant_id=o.tenant_id AND fc.source_type='room_order' AND fc.source_id=o.id)
      ORDER BY o.created_at DESC LIMIT 50`).bind(session.tenantId,session.branchId,data.stayId).all<FolioOrderCandidate>(),
    DB.prepare(`SELECT t.id,t.task_type AS taskType,t.description,t.laundry_charge_paise AS amountPaise,t.completed_at AS completedAt,hr.room_number AS roomNumber
      FROM department_tasks t JOIN hotel_rooms hr ON hr.id=t.room_id AND hr.tenant_id=t.tenant_id AND hr.branch_id=t.branch_id
      WHERE t.tenant_id=?1 AND t.branch_id=?2 AND hr.id=(SELECT room_id FROM guest_stays WHERE id=?3 AND tenant_id=?1 AND branch_id=?2)
        AND EXISTS(SELECT 1 FROM guest_stays gs WHERE gs.id=?3 AND gs.tenant_id=?1 AND gs.branch_id=?2 AND gs.status='checked_in')
        AND t.department='laundry' AND t.status='completed' AND t.delivery_status='delivered' AND t.laundry_charge_paise>0
        AND NOT EXISTS(SELECT 1 FROM guest_folio_charges fc WHERE fc.tenant_id=t.tenant_id AND fc.source_type='laundry' AND fc.source_id=t.id)
      ORDER BY t.completed_at DESC LIMIT 50`).bind(session.tenantId,session.branchId,data.stayId).all<FolioLaundryCandidate>(),
  ]);
  const chargeRows = charges.results;
  const paymentRows = payments.results;
  const chargesPaise = chargeRows.filter(x=>x.status==="posted").reduce((sum,x)=>sum+x.amountPaise+x.taxPaise,0);
  const paidPaise = paymentRows.reduce((sum,x)=>sum+(x.transactionType==="payment"?x.amountPaise:-x.amountPaise),0);
  return { stay, charges:charges.results, payments:payments.results, roomOrders:roomOrders.results, laundryTasks:laundryTasks.results, chargesPaise, paidPaise, duePaise:Math.max(0,chargesPaise-paidPaise), overpaidPaise:Math.max(0,paidPaise-chargesPaise), canManage:await canManage(DB,session.membershipId) };
});

export const addGuestFolioCharge = createServerFn({ method: "POST" }).validator(z.object({
  stayId:z.string().uuid(),description:z.string().trim().min(2).max(180),department:z.enum(["front_desk","food_beverage","laundry","housekeeping","amenities","other"]),amountPaise:z.number().int().positive().max(100000000),taxPaise:z.number().int().min(0).max(100000000),idempotencyKey:z.string().uuid(),
})).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host")); const {DB,session}=await hotelContext("hotel.manage");
  const id=crypto.randomUUID();
  const result=await DB.prepare(`INSERT INTO guest_folio_charges(id,tenant_id,branch_id,stay_id,source_type,source_id,description,department,amount_paise,tax_paise,created_by_membership_id)
    SELECT ?1,?2,?3,s.id,'manual',?4,?5,?6,?7,?8,?9 FROM guest_stays s WHERE s.id=?10 AND s.tenant_id=?2 AND s.branch_id=?3 AND s.status='checked_in'
      AND NOT EXISTS(SELECT 1 FROM guest_folio_charges WHERE tenant_id=?2 AND source_type='manual' AND source_id=?4)`)
    .bind(id,session.tenantId,session.branchId,data.idempotencyKey,data.description,data.department,data.amountPaise,data.taxPaise,session.membershipId,data.stayId).run();
  if((result.meta?.changes??0)!==1) throw new Error("Charge could not be posted. Check the stay and retry with a fresh request.");
  await writeAuditLog(DB,{tenantId:session.tenantId,branchId:session.branchId,actorUserId:session.userId,action:"hotel.folio.charge_posted",entityType:"guest_stay",entityId:data.stayId,metadata:{chargeId:id,amountPaise:data.amountPaise,taxPaise:data.taxPaise,department:data.department}});
  return {chargeId:id};
});

export const postRoomOrderToGuestFolio = createServerFn({ method: "POST" }).validator(z.object({orderId:z.string().uuid(),stayId:z.string().uuid()})).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host")); const {DB,session}=await hotelContext("hotel.manage");
  const order=await DB.prepare(`SELECT o.id,o.total_paise AS totalPaise,o.discount_paise AS discountPaise,o.status,o.payment_status AS paymentStatus,sp.id AS pointId,hr.id AS roomId,s.id AS stayId,o.order_number AS orderNumber
    FROM orders o JOIN service_points sp ON sp.id=o.service_point_id AND sp.tenant_id=o.tenant_id
    JOIN hotel_rooms hr ON hr.service_point_id=sp.id AND hr.tenant_id=sp.tenant_id AND hr.branch_id=sp.branch_id
    JOIN guest_stays s ON s.room_id=hr.id AND s.tenant_id=hr.tenant_id AND s.branch_id=hr.branch_id AND s.id=?4 AND s.status='checked_in'
    WHERE o.id=?1 AND o.tenant_id=?2 AND sp.branch_id=?3 AND sp.point_type='room' AND sp.active=1 AND o.status<>'cancelled' AND o.payment_method='room_charge' AND o.payment_status<>'paid' AND NOT EXISTS(SELECT 1 FROM payment_transactions pt WHERE pt.tenant_id=o.tenant_id AND pt.order_id=o.id) AND NOT EXISTS(SELECT 1 FROM manual_payment_transactions pt WHERE pt.tenant_id=o.tenant_id AND pt.order_id=o.id)`).bind(data.orderId,session.tenantId,session.branchId,data.stayId).first<{id:string;totalPaise:number;discountPaise:number;status:string;paymentStatus:string;pointId:string;roomId:string;stayId:string;orderNumber:number}>();
  if(!order) throw new Error("This order is not linked to a currently occupied room in your branch.");
  const amount=Math.max(0,order.totalPaise-order.discountPaise); if(amount<=0) throw new Error("This order has no billable balance.");
  const id=crypto.randomUUID(); const results=await DB.batch([
    DB.prepare(`INSERT INTO guest_folio_charges(id,tenant_id,branch_id,stay_id,source_type,source_id,description,department,amount_paise,created_by_membership_id)
      SELECT ?1,?2,?3,?4,'room_order',?5,?6,'food_beverage',?7,?8 WHERE NOT EXISTS(SELECT 1 FROM guest_folio_charges WHERE tenant_id=?2 AND source_type='room_order' AND source_id=?5)`)
      .bind(id,session.tenantId,session.branchId,order.stayId,order.id,`Room service order #${order.orderNumber}`,amount,session.membershipId),
    DB.prepare(`UPDATE orders SET payment_status='paid' WHERE id=?1 AND tenant_id=?2 AND payment_method='room_charge' AND payment_status<>'paid'
      AND NOT EXISTS(SELECT 1 FROM payment_transactions WHERE tenant_id=?2 AND order_id=?1) AND NOT EXISTS(SELECT 1 FROM manual_payment_transactions WHERE tenant_id=?2 AND order_id=?1)
      AND EXISTS(SELECT 1 FROM guest_folio_charges WHERE tenant_id=?2 AND source_type='room_order' AND source_id=?1)`)
      .bind(order.id,session.tenantId),
  ]);
  if((results[0].meta?.changes??0)!==1) throw new Error("This room order has already been posted to a guest folio.");
  if((results[1].meta?.changes??0)!==1) throw new Error("The order payment state changed. Refresh the folio and verify the room charge.");
  await writeAuditLog(DB,{tenantId:session.tenantId,branchId:session.branchId,actorUserId:session.userId,action:"hotel.folio.room_order_posted",entityType:"guest_stay",entityId:order.stayId,metadata:{orderId:order.id,chargeId:id,amountPaise:amount}});
  return {chargeId:id,stayId:order.stayId};
});

export const postLaundryToGuestFolio = createServerFn({ method: "POST" }).validator(z.object({taskId:z.string().uuid(),stayId:z.string().uuid()})).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host")); const {DB,session}=await hotelContext("hotel.manage");
  const task=await DB.prepare(`SELECT t.id,t.laundry_charge_paise AS amountPaise,t.room_id AS roomId,hr.room_number AS roomNumber,s.id AS stayId
    FROM department_tasks t JOIN hotel_rooms hr ON hr.id=t.room_id AND hr.tenant_id=t.tenant_id AND hr.branch_id=t.branch_id
    JOIN guest_stays s ON s.room_id=hr.id AND s.tenant_id=hr.tenant_id AND s.branch_id=hr.branch_id AND s.id=?4 AND s.status='checked_in'
    WHERE t.id=?1 AND t.tenant_id=?2 AND t.branch_id=?3 AND t.department='laundry' AND t.status='completed' AND t.delivery_status='delivered' AND t.laundry_charge_paise>0`).bind(data.taskId,session.tenantId,session.branchId,data.stayId).first<{id:string;amountPaise:number;roomId:string;roomNumber:string;stayId:string}>();
  if(!task) throw new Error("Only delivered, priced laundry tasks for an active in-house guest can be posted.");
  const id=crypto.randomUUID(); const result=await DB.prepare(`INSERT INTO guest_folio_charges(id,tenant_id,branch_id,stay_id,source_type,source_id,description,department,amount_paise,created_by_membership_id)
    SELECT ?1,?2,?3,?4,'laundry',?5,?6,'laundry',?7,?8 WHERE NOT EXISTS(SELECT 1 FROM guest_folio_charges WHERE tenant_id=?2 AND source_type='laundry' AND source_id=?5)`)
    .bind(id,session.tenantId,session.branchId,task.stayId,task.id,`Laundry service · Room ${task.roomNumber}`,task.amountPaise,session.membershipId).run();
  if((result.meta?.changes??0)!==1) throw new Error("This laundry task has already been posted to a guest folio.");
  await writeAuditLog(DB,{tenantId:session.tenantId,branchId:session.branchId,actorUserId:session.userId,action:"hotel.folio.laundry_posted",entityType:"guest_stay",entityId:task.stayId,metadata:{taskId:task.id,chargeId:id,amountPaise:task.amountPaise}});
  return {chargeId:id,stayId:task.stayId};
});

export const recordGuestFolioPayment = createServerFn({ method: "POST" }).validator(z.object({stayId:z.string().uuid(),amountPaise:z.number().int().positive().max(100000000),paymentMethod:z.enum(["cash","upi","card","other"]),idempotencyKey:z.string().uuid(),reference:z.string().trim().max(100).optional().default(""),note:z.string().trim().max(300).optional().default("")})).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host")); const {DB,session}=await hotelContext("hotel.manage");
  const id=crypto.randomUUID();
  const result=await DB.prepare(`INSERT INTO guest_folio_payments(id,tenant_id,branch_id,stay_id,transaction_type,payment_method,amount_paise,idempotency_key,reference,note,recorded_by_membership_id)
    SELECT ?1,?2,?3,s.id,'payment',?4,?5,?6,?7,?8,?9 FROM guest_stays s
    WHERE s.id=?10 AND s.tenant_id=?2 AND s.branch_id=?3
      AND ?5 <= (SELECT COALESCE(SUM(c.amount_paise+c.tax_paise),0) FROM guest_folio_charges c WHERE c.tenant_id=?2 AND c.branch_id=?3 AND c.stay_id=s.id AND c.status='posted')
        - (SELECT COALESCE(SUM(CASE WHEN p.transaction_type='payment' THEN p.amount_paise ELSE -p.amount_paise END),0) FROM guest_folio_payments p WHERE p.tenant_id=?2 AND p.branch_id=?3 AND p.stay_id=s.id)`)
    .bind(id,session.tenantId,session.branchId,data.paymentMethod,data.amountPaise,data.idempotencyKey,data.reference,data.note,session.membershipId,data.stayId).run();
  if((result.meta?.changes??0)!==1) throw new Error("Payment exceeds the folio balance, duplicates a request, or the stay is outside your branch.");
  await writeAuditLog(DB,{tenantId:session.tenantId,branchId:session.branchId,actorUserId:session.userId,action:"hotel.folio.payment_recorded",entityType:"guest_stay",entityId:data.stayId,metadata:{paymentId:id,amountPaise:data.amountPaise,paymentMethod:data.paymentMethod}});
  return {paymentId:id};
});

export const voidGuestFolioCharge = createServerFn({ method: "POST" }).validator(z.object({chargeId:z.string().uuid(),reason:z.string().trim().min(3).max(300)})).handler(async({data})=>{
  assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host")); const {DB,session}=await hotelContext("hotel.manage");
  const charge=await DB.prepare("SELECT stay_id AS stayId,amount_paise+tax_paise AS totalPaise FROM guest_folio_charges WHERE id=?1 AND tenant_id=?2 AND branch_id=?3 AND status='posted'").bind(data.chargeId,session.tenantId,session.branchId).first<{stayId:string;totalPaise:number}>();
  if(!charge) throw new Error("Posted folio charge not found.");
  const paid=await DB.prepare("SELECT COALESCE(SUM(CASE WHEN transaction_type='payment' THEN amount_paise ELSE -amount_paise END),0) AS paidPaise FROM guest_folio_payments WHERE tenant_id=?1 AND branch_id=?2 AND stay_id=?3").bind(session.tenantId,session.branchId,charge.stayId).first<{paidPaise:number}>();
  const charges=await DB.prepare("SELECT COALESCE(SUM(amount_paise+tax_paise),0) AS chargesPaise FROM guest_folio_charges WHERE tenant_id=?1 AND branch_id=?2 AND stay_id=?3 AND status='posted'").bind(session.tenantId,session.branchId,charge.stayId).first<{chargesPaise:number}>();
  if((paid?.paidPaise??0)>(charges?.chargesPaise??0)-charge.totalPaise) throw new Error("This charge supports already-recorded payments and cannot be voided. Record an approved refund or adjustment first.");
  const result=await DB.prepare("UPDATE guest_folio_charges SET status='void',void_reason=?1,voided_by_membership_id=?2,voided_at=datetime('now') WHERE id=?3 AND tenant_id=?4 AND branch_id=?5 AND status='posted'").bind(data.reason,session.membershipId,data.chargeId,session.tenantId,session.branchId).run();
  if((result.meta?.changes??0)!==1) throw new Error("Charge changed; refresh and retry.");
  await writeAuditLog(DB,{tenantId:session.tenantId,branchId:session.branchId,actorUserId:session.userId,action:"hotel.folio.charge_voided",entityType:"guest_stay",entityId:charge.stayId,metadata:{chargeId:data.chargeId,reason:data.reason}});return {voided:true};
});

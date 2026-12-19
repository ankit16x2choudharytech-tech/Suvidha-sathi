import { expect,test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash,randomBytes,randomUUID } from "node:crypto";
import { readdirSync,readFileSync } from "node:fs";
import { join } from "node:path";

function makeDb(){
 const db=new Database(":memory:");db.exec("PRAGMA foreign_keys=ON");
 const tenantId=randomUUID(),branchId=randomUUID(),ownerId=randomUUID(),slug=`qr-${tenantId}`;
 const dir=new URL("../migrations/",import.meta.url).pathname;
 for(const file of readdirSync(dir).filter(name=>name.endsWith(".sql")).sort()){
  if(file==="0009_staff_access.sql"){
   db.query("INSERT INTO tenants(id,slug,name,kind,email,currency) VALUES(?,?,?,'both',?,'INR')").run(tenantId,slug,"QR Security QA",`${tenantId}@qr.test`);
   db.query("INSERT INTO branches(id,tenant_id,slug,name) VALUES(?,?,'main','Main')").run(branchId,tenantId);
   db.query("INSERT INTO users(id,email,email_normalized,full_name,password_hash,email_verified_at,status) VALUES(?,?,?,'Owner','hash',datetime('now'),'active')").run(ownerId,`${tenantId}@qr.test`,`${tenantId}@qr.test`);
  }
  const sql=readFileSync(join(dir,file),"utf8");if(sql.replace(/--[^\n]*/g,"").trim())db.exec(sql);
 }
 return {db,tenantId,branchId,slug};
}
const hash=(token:string)=>createHash("sha256").update(token).digest("hex");
const token=()=>randomBytes(32).toString("hex");
function resolve(db:Database,slug:string,value:string,type:string|null=null){
 if(!/^[a-f0-9]{64}$/.test(value))return null;
 return db.query(`SELECT p.id pointId,p.tenant_id tenantId,p.branch_id branchId,p.point_type pointType
 FROM service_points p JOIN tenants t ON t.id=p.tenant_id AND t.slug=? AND t.status='active'
 JOIN branches b ON b.id=p.branch_id AND b.tenant_id=p.tenant_id AND b.active=1
 LEFT JOIN hotel_rooms r ON r.service_point_id=p.id AND r.tenant_id=p.tenant_id AND r.branch_id=p.branch_id AND r.active=1
 WHERE p.qr_token_hash=? AND p.active=1 AND p.qr_activated_at IS NOT NULL AND p.qr_revoked_at IS NULL
 AND (p.qr_expires_at IS NULL OR julianday(p.qr_expires_at)>julianday('now'))
 AND (? IS NULL OR p.point_type=?)
 AND ((p.point_type='table' AND t.kind IN ('restaurant','both')) OR (p.point_type='room' AND t.kind IN ('hotel','both') AND r.id IS NOT NULL)) LIMIT 1`).get(slug,hash(value),type,type) as {pointId:string;tenantId:string;branchId:string;pointType:string}|null;
}
function addPoint(db:Database,tenantId:string,branchId:string,id:string,code:string,type:"table"|"room"){
 db.query("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type) VALUES(?,?,?,?,?,?)").run(id,tenantId,branchId,code,`${type} ${code}`,type);
 if(type==="room")db.query("INSERT INTO hotel_rooms(id,tenant_id,branch_id,service_point_id,room_number) VALUES(?,?,?,?,?)").run(randomUUID(),tenantId,branchId,id,code);
}

test("QR tokens are random bearer credentials; sequential service-point codes and malformed values are rejected",()=>{
 const {db,tenantId,branchId,slug}=makeDb();
 try{
  const id=randomUUID(),secret=token();addPoint(db,tenantId,branchId,id,"08","table");
  db.query("UPDATE service_points SET qr_token_hash=?,qr_activated_at=datetime('now') WHERE id=?").run(hash(secret),id);
  expect(resolve(db,slug,secret)).toMatchObject({pointId:id,tenantId,branchId,pointType:"table"});
  expect(resolve(db,slug,"08")).toBeNull();expect(resolve(db,slug,"a".repeat(64))).toBeNull();
  expect(resolve(db,`${slug}-other`,secret)).toBeNull();
  expect(db.query("SELECT qr_token_hash FROM service_points WHERE id=?").get(id)).toEqual({qr_token_hash:hash(secret)});
 }finally{db.close();}
});

test("expired, revoked, inactive and branch-disabled QR codes are rejected",()=>{
 const {db,tenantId,branchId,slug}=makeDb();
 try{
  const expiredId=randomUUID(),revokedId=randomUUID(),inactiveId=randomUUID(),branchOffId=randomUUID();
  const expiredToken=token(),revokedToken=token(),inactiveToken=token(),branchToken=token();
  for(const [id,code,secret] of [[expiredId,"T1",expiredToken],[revokedId,"T2",revokedToken],[inactiveId,"T3",inactiveToken],[branchOffId,"T4",branchToken]] as const)addPoint(db,tenantId,branchId,id,code,"table");
  db.query("UPDATE service_points SET qr_token_hash=?,qr_activated_at=datetime('now'),qr_expires_at=datetime('now','-1 minute') WHERE id=?").run(hash(expiredToken),expiredId);
  db.query("UPDATE service_points SET qr_token_hash=?,qr_activated_at=datetime('now'),qr_revoked_at=datetime('now') WHERE id=?").run(hash(revokedToken),revokedId);
  db.query("UPDATE service_points SET qr_token_hash=?,qr_activated_at=datetime('now'),active=0 WHERE id=?").run(hash(inactiveToken),inactiveId);
  db.query("UPDATE service_points SET qr_token_hash=?,qr_activated_at=datetime('now') WHERE id=?").run(hash(branchToken),branchOffId);
  db.query("UPDATE branches SET active=0 WHERE id=?").run(branchId);
  expect(resolve(db,slug,expiredToken)).toBeNull();expect(resolve(db,slug,revokedToken)).toBeNull();expect(resolve(db,slug,inactiveToken)).toBeNull();expect(resolve(db,slug,branchToken)).toBeNull();
 }finally{db.close();}
});

test("room QR must be linked to an active room in the same tenant and branch",()=>{
 const {db,tenantId,branchId,slug}=makeDb();
 try{
  const roomId=randomUUID(),secret=token();addPoint(db,tenantId,branchId,roomId,"204","room");
  db.query("UPDATE service_points SET qr_token_hash=?,qr_activated_at=datetime('now') WHERE id=?").run(hash(secret),roomId);
  expect(resolve(db,slug,secret)).toMatchObject({pointId:roomId,pointType:"room"});
  expect(resolve(db,slug,secret,"table")).toBeNull();
  db.query("UPDATE hotel_rooms SET active=0 WHERE service_point_id=?").run(roomId);
  expect(resolve(db,slug,secret)).toBeNull();
 }finally{db.close();}
});

test("QR regeneration invalidates the old token and revocation clears the stored hash",()=>{
 const {db,tenantId,branchId,slug}=makeDb();
 try{
  const id=randomUUID(),oldToken=token(),newToken=token();addPoint(db,tenantId,branchId,id,"09","table");
  db.query("UPDATE service_points SET qr_token_hash=?,qr_activated_at=datetime('now') WHERE id=?").run(hash(oldToken),id);
  db.query("UPDATE service_points SET qr_token_hash=?,qr_revoked_at=NULL,qr_rotated_at=datetime('now') WHERE id=?").run(hash(newToken),id);
  expect(resolve(db,slug,oldToken)).toBeNull();expect(resolve(db,slug,newToken)).not.toBeNull();
  db.query("UPDATE service_points SET qr_token_hash=NULL,qr_revoked_at=datetime('now') WHERE id=?").run(id);
  expect(resolve(db,slug,newToken)).toBeNull();
 }finally{db.close();}
});

test("QR issuance and revocation audit entries are guarded by the matching state change",()=>{
 const {db,tenantId,branchId}=makeDb();
 try{
  const id=randomUUID(),secret=token();addPoint(db,tenantId,branchId,id,"T-AUDIT","table");
  db.query("UPDATE service_points SET qr_token_hash=?,qr_activated_at=datetime('now') WHERE id=?").run(hash(secret),id);
  db.query(`INSERT INTO audit_logs(id,tenant_id,branch_id,action,entity_type,entity_id,metadata_json)
    SELECT ?,?,?,'qr.issued_or_regenerated','service_point',?,'{}' WHERE changes()=1`).run(randomUUID(),tenantId,branchId,id);
  expect(db.query("SELECT COUNT(*) count FROM audit_logs WHERE entity_id=? AND action='qr.issued_or_regenerated'").get(id)).toEqual({count:1});
  db.query("UPDATE service_points SET qr_token_hash=NULL,qr_revoked_at=datetime('now') WHERE id=? AND qr_token_hash IS NOT NULL").run(id);
  db.query(`INSERT INTO audit_logs(id,tenant_id,branch_id,action,entity_type,entity_id,metadata_json)
    SELECT ?,?,?,'qr.deactivated','service_point',?,'{}' WHERE changes()=1`).run(randomUUID(),tenantId,branchId,id);
  expect(db.query("SELECT COUNT(*) count FROM audit_logs WHERE entity_id=? AND action='qr.deactivated'").get(id)).toEqual({count:1});
  db.query("UPDATE service_points SET qr_token_hash=NULL,qr_revoked_at=datetime('now') WHERE id=? AND qr_token_hash IS NOT NULL").run(id);
  db.query(`INSERT INTO audit_logs(id,tenant_id,branch_id,action,entity_type,entity_id,metadata_json)
    SELECT ?,?,?,'qr.deactivated','service_point',?,'{}' WHERE changes()=1`).run(randomUUID(),tenantId,branchId,id);
  expect(db.query("SELECT COUNT(*) count FROM audit_logs WHERE entity_id=? AND action='qr.deactivated'").get(id)).toEqual({count:1});
 }finally{db.close();}
});

test("QR type is constrained by the tenant's hospitality business type",()=>{
 const {db,branchId}=makeDb();
 try{
  const tenantId=randomUUID(),slug=`hotel-${tenantId}`;db.query("INSERT INTO tenants(id,slug,name,kind,email,currency) VALUES(?,?,?,'hotel',?,'INR')").run(tenantId,slug,"Hotel only",`${tenantId}@hotel.test`);
  const hotelBranch=randomUUID();db.query("INSERT INTO branches(id,tenant_id,slug,name) VALUES(?,?,'main','Hotel branch')").run(hotelBranch,tenantId);
  const id=randomUUID(),secret=token();addPoint(db,tenantId,hotelBranch,id,"TABLE-ONLY","table");db.query("UPDATE service_points SET qr_token_hash=?,qr_activated_at=datetime('now') WHERE id=?").run(hash(secret),id);
  expect(resolve(db,slug,secret)).toBeNull();
  expect(db.query("SELECT id FROM branches WHERE id=?").get(branchId)).not.toBeNull();
 }finally{db.close();}
});

test("QR issuance activates a branch-linked point and refuses a mismatched business type",()=>{
 const {db,tenantId,branchId,slug}=makeDb();
 try{
  const id=randomUUID(),secret=token();addPoint(db,tenantId,branchId,id,"T-ISSUE","table");
  const result=db.query(`UPDATE service_points SET qr_token_hash=?,qr_expires_at=CASE WHEN ? IS NULL THEN NULL ELSE datetime('now','+'||?||' days') END,
    qr_activated_at=datetime('now'),qr_revoked_at=NULL,qr_rotated_at=datetime('now')
    WHERE id=? AND tenant_id=? AND active=1 AND EXISTS(SELECT 1 FROM branches b WHERE b.id=service_points.branch_id AND b.tenant_id=service_points.tenant_id AND b.active=1)
      AND EXISTS(SELECT 1 FROM tenants t WHERE t.id=service_points.tenant_id AND ((service_points.point_type='table' AND t.kind IN ('restaurant','both')) OR (service_points.point_type='room' AND t.kind IN ('hotel','both'))))
      AND (point_type='table' OR EXISTS(SELECT 1 FROM hotel_rooms r WHERE r.service_point_id=service_points.id AND r.tenant_id=service_points.tenant_id AND r.branch_id=service_points.branch_id AND r.active=1))`).run(hash(secret),null,null,id,tenantId);
  expect(result.changes).toBe(1);expect(resolve(db,slug,secret)).not.toBeNull();
  const hotelId=randomUUID(),hotelSlug=`hotel-${hotelId}`;db.query("INSERT INTO tenants(id,slug,name,kind,email,currency) VALUES(?,?,?,'hotel',?,'INR')").run(hotelId,hotelSlug,"Hotel only",`${hotelId}@hotel.test`);
  const hotelBranch=randomUUID();db.query("INSERT INTO branches(id,tenant_id,slug,name) VALUES(?,?,'main','Hotel branch')").run(hotelBranch,hotelId);
  const tableId=randomUUID();addPoint(db,hotelId,hotelBranch,tableId,"T-INVALID","table");
  const blocked=db.query(`UPDATE service_points SET qr_token_hash=?,qr_activated_at=datetime('now') WHERE id=? AND tenant_id=?
    AND EXISTS(SELECT 1 FROM tenants t WHERE t.id=service_points.tenant_id AND ((service_points.point_type='table' AND t.kind IN ('restaurant','both')) OR (service_points.point_type='room' AND t.kind IN ('hotel','both'))))`).run(hash(token()),tableId,hotelId);
  expect(blocked.changes).toBe(0);
 }finally{db.close();}
});

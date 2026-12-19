import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveMemoryFlip } from "../src/lib/guest-memory.rules";

function memoryDb() {
  const db = new Database(":memory:"); db.exec("PRAGMA foreign_keys=ON");
  const dir = new URL("../migrations/", import.meta.url).pathname;
  const tenantId = randomUUID(), branchId = randomUUID(), ownerId = randomUUID();
  for (const file of readdirSync(dir).filter(name => name.endsWith(".sql")).sort()) {
    if (file === "0009_staff_access.sql") {
      db.query("INSERT INTO tenants(id,slug,name,kind,email,currency) VALUES(?,?,?,'restaurant',?,'INR')").run(tenantId, `memory-${tenantId}`, "Memory Test", "memory@test.local");
      db.query("INSERT INTO branches(id,tenant_id,slug,name,timezone) VALUES(?,?,'main','Main','Asia/Kolkata')").run(branchId, tenantId);
      db.query("INSERT INTO users(id,email,email_normalized,full_name,password_hash,email_verified_at,status) VALUES(?,?,?,'Owner','$argon2id$test',datetime('now'),'active')").run(ownerId, "memory@test.local", "memory@test.local");
    }
    const sql = readFileSync(join(dir, file), "utf8");
    if (sql.split(/\r?\n/).some(line => line.trim() && !line.trim().startsWith("--"))) db.exec(sql);
  }
  const pointId = randomUUID();
  db.query("INSERT INTO service_points(id,tenant_id,branch_id,code,label,point_type,active) VALUES(?,?,?,'T01','Table 01','table',1)").run(pointId, tenantId, branchId);
  return { db, tenantId, pointId };
}
function addMemoryRoom(db: Database, tenantId: string, pointId: string) {
  const roomId = randomUUID(), x = randomUUID(), o = randomUUID();
  const deck = JSON.stringify(["A","A","B","B","C","C","D","D","E","E","F","F","G","G","H","H"]);
  db.query("INSERT INTO guest_memory_rooms(id,tenant_id,service_point_id,branch_id,game_code,cards_json,status,expires_at) VALUES(?,?,?,(SELECT branch_id FROM service_points WHERE id=?),'87654321',?,'waiting',datetime('now','+1 hour'))").run(roomId, tenantId, pointId, pointId, deck);
  db.query("INSERT INTO guest_memory_players(id,tenant_id,room_id,player_name,token_hash,symbol) VALUES(?,?,?,'Player X','hash-x','X'),(?,?,?,'Player O','hash-o','O')").run(x, tenantId, roomId, o, tenantId, roomId);
  db.query("UPDATE guest_memory_rooms SET status='playing' WHERE id=?").run(roomId);
  return { roomId, x, o };
}

test("Memory Match flip rules award a matched pair and let the same player continue", () => {
  const state = { deck: ["A","A",...Array.from({length:14},(_,i)=>String(i))], matched: [], revealed: [0], currentTurn: "X" as const, scoreX: 0, scoreO: 0, status: "playing" as const };
  const next = resolveMemoryFlip(state, 1, 1000);
  expect(next.eventType).toBe("match"); expect(next.matched).toEqual([0,1]); expect(next.revealed).toEqual([]); expect(next.currentTurn).toBe("X"); expect(next.scoreX).toBe(1);
});

test("Memory Match mismatch keeps both cards visible briefly and records the reveal deadline", () => {
  const state = { deck: ["A","B",...Array.from({length:14},(_,i)=>String(i))], matched: [], revealed: [0], currentTurn: "O" as const, scoreX: 0, scoreO: 0, status: "playing" as const };
  const next = resolveMemoryFlip(state, 1, 1000);
  expect(next.eventType).toBe("mismatch"); expect(next.revealed).toEqual([0,1]); expect(next.currentTurn).toBe("O"); expect(next.revealUntil).toBe(new Date(2100).toISOString());
});

test("Memory Match rejects repeated cards, invalid indexes and finished games", () => {
  const state = { deck: Array.from({length:16},(_,i)=>String(i)), matched: [2], revealed: [], currentTurn: "X" as const, scoreX: 0, scoreO: 0, status: "playing" as const };
  expect(() => resolveMemoryFlip(state, 2)).toThrow("already revealed");
  expect(() => resolveMemoryFlip(state, 16)).toThrow("Invalid card");
  expect(() => resolveMemoryFlip({...state,status:"finished"}, 1)).toThrow("not accepting");
});

test("Memory Match migration scopes rooms to table, limits two players and validates immutable event sequence", () => {
  const {db,tenantId,pointId}=memoryDb();
  try {
    const {roomId,x,o}=addMemoryRoom(db,tenantId,pointId);
    expect(db.query("SELECT COUNT(*) count FROM guest_memory_players WHERE room_id=?").get(roomId)).toEqual({count:2});
    expect(()=>db.query("INSERT INTO guest_memory_players(id,tenant_id,room_id,player_name,token_hash,symbol) VALUES(?,?,?,'Third','hash-third','X')").run(randomUUID(),tenantId,roomId)).toThrow();
    db.query("INSERT INTO guest_memory_events(id,tenant_id,room_id,player_id,event_number,event_type,card_index,symbol) VALUES(?,?,?, ?,1,'flip',0,'X')").run(randomUUID(),tenantId,roomId,x);
    expect(()=>db.query("INSERT INTO guest_memory_events(id,tenant_id,room_id,player_id,event_number,event_type,card_index,symbol) VALUES(?,?,?, ?,2,'flip',1,'O')").run(randomUUID(),tenantId,roomId,x)).toThrow();
    db.query("INSERT INTO guest_memory_events(id,tenant_id,room_id,player_id,event_number,event_type,card_index,second_card_index,symbol) VALUES(?,?,?, ?,2,'match',0,1,'X')").run(randomUUID(),tenantId,roomId,x);
    expect(db.query("SELECT COUNT(*) count FROM guest_memory_events WHERE room_id=?").get(roomId)).toEqual({count:2});
    expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
    expect(o).toBeTruthy();
  } finally { db.close(); }
});

test("Memory Match completes after all eight pairs and keeps the final score authoritative", () => {
  let state = { deck: Array.from({length:8},(_,i)=>[String(i),String(i)]).flat(), matched: [] as number[], revealed: [] as number[], currentTurn: "X" as const, scoreX: 0, scoreO: 0, status: "playing" as const };
  for (let pair=0;pair<8;pair++) {
    const first=pair*2, second=first+1;
    state={...state,...resolveMemoryFlip(state,first),status:"playing"};
    const result=resolveMemoryFlip(state,second);
    state={...state,...result};
  }
  expect(state.status).toBe("finished");
  expect(state.matched).toHaveLength(16);
  expect(state.scoreX).toBe(8);
  expect(state.currentTurn).toBe("X");
});

test("Memory Match event history is append-only", () => {
  const {db,tenantId,pointId}=memoryDb();
  try {
    const {roomId,x}=addMemoryRoom(db,tenantId,pointId);
    db.query("INSERT INTO guest_memory_events(id,tenant_id,room_id,player_id,event_number,event_type,card_index,symbol) VALUES(?,?,?, ?,1,'flip',0,'X')").run(randomUUID(),tenantId,roomId,x);
    const eventId=db.query("SELECT id FROM guest_memory_events WHERE room_id=?").get(roomId) as {id:string};
    expect(()=>db.query("UPDATE guest_memory_events SET card_index=1 WHERE id=?").run(eventId.id)).toThrow();
  } finally { db.close(); }
});

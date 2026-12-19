CREATE TABLE guest_memory_rooms (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  service_point_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  game_code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting','playing','finished','closed','expired')),
  cards_json TEXT NOT NULL,
  matched_json TEXT NOT NULL DEFAULT '[]',
  revealed_json TEXT NOT NULL DEFAULT '[]',
  current_turn TEXT NOT NULL DEFAULT 'X' CHECK(current_turn IN ('X','O')),
  score_x INTEGER NOT NULL DEFAULT 0 CHECK(score_x BETWEEN 0 AND 8),
  score_o INTEGER NOT NULL DEFAULT 0 CHECK(score_o BETWEEN 0 AND 8),
  reveal_until TEXT,
  version INTEGER NOT NULL DEFAULT 0 CHECK(version>=0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  FOREIGN KEY(service_point_id,tenant_id,branch_id) REFERENCES service_points(id,tenant_id,branch_id) ON DELETE CASCADE,
  UNIQUE(tenant_id,game_code),
  UNIQUE(id,tenant_id)
);
CREATE TABLE guest_memory_players (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  player_name TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  symbol TEXT NOT NULL CHECK(symbol IN ('X','O')),
  joined_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(room_id,tenant_id) REFERENCES guest_memory_rooms(id,tenant_id) ON DELETE CASCADE,
  UNIQUE(room_id,symbol),
  UNIQUE(room_id,token_hash),
  UNIQUE(id,room_id)
);
CREATE TABLE guest_memory_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  event_number INTEGER NOT NULL CHECK(event_number BETWEEN 1 AND 256),
  event_type TEXT NOT NULL CHECK(event_type IN ('flip','match','mismatch')),
  card_index INTEGER NOT NULL CHECK(card_index BETWEEN 0 AND 15),
  second_card_index INTEGER CHECK(second_card_index BETWEEN 0 AND 15),
  symbol TEXT NOT NULL CHECK(symbol IN ('X','O')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(room_id,tenant_id) REFERENCES guest_memory_rooms(id,tenant_id) ON DELETE CASCADE,
  FOREIGN KEY(player_id,room_id) REFERENCES guest_memory_players(id,room_id) ON DELETE CASCADE,
  UNIQUE(room_id,event_number)
);
CREATE INDEX idx_guest_memory_rooms_point ON guest_memory_rooms(tenant_id,service_point_id,status,expires_at);
CREATE INDEX idx_guest_memory_players_room ON guest_memory_players(room_id,joined_at);
CREATE INDEX idx_guest_memory_events_room ON guest_memory_events(room_id,event_number);
CREATE TRIGGER guest_memory_player_limit BEFORE INSERT ON guest_memory_players
WHEN (SELECT COUNT(*) FROM guest_memory_players WHERE room_id=NEW.room_id)>=2
 OR (SELECT status FROM guest_memory_rooms WHERE id=NEW.room_id AND tenant_id=NEW.tenant_id)<>'waiting'
BEGIN SELECT RAISE(ABORT,'MEMORY_ROOM_FULL_OR_CLOSED'); END;
CREATE TRIGGER guest_memory_event_validate BEFORE INSERT ON guest_memory_events
WHEN (SELECT status FROM guest_memory_rooms WHERE id=NEW.room_id AND tenant_id=NEW.tenant_id)<>'playing'
 OR NEW.event_number<>(SELECT COUNT(*)+1 FROM guest_memory_events WHERE room_id=NEW.room_id)
 OR NOT EXISTS(SELECT 1 FROM guest_memory_players WHERE id=NEW.player_id AND room_id=NEW.room_id AND symbol=NEW.symbol)
 OR (NEW.second_card_index IS NOT NULL AND NEW.second_card_index=NEW.card_index)
BEGIN SELECT RAISE(ABORT,'INVALID_MEMORY_EVENT'); END;

CREATE TRIGGER guest_memory_events_no_update BEFORE UPDATE ON guest_memory_events BEGIN SELECT RAISE(ABORT,'MEMORY_EVENT_IMMUTABLE'); END;

CREATE TABLE guest_ludo_rooms (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  service_point_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  game_code TEXT NOT NULL,
  mode INTEGER NOT NULL CHECK(mode IN (2,3,4)),
  status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting','playing','finished','closed','expired')),
  state_json TEXT NOT NULL,
  host_player_id TEXT NOT NULL,
  turn_timeout_seconds INTEGER NOT NULL DEFAULT 120 CHECK(turn_timeout_seconds BETWEEN 30 AND 600),
  version INTEGER NOT NULL DEFAULT 0 CHECK(version>=0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  FOREIGN KEY(service_point_id,tenant_id,branch_id) REFERENCES service_points(id,tenant_id,branch_id) ON DELETE CASCADE,
  UNIQUE(tenant_id,game_code), UNIQUE(id,tenant_id)
);
CREATE TABLE guest_ludo_players (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  player_name TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  color INTEGER NOT NULL CHECK(color BETWEEN 0 AND 3),
  joined_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(room_id,tenant_id) REFERENCES guest_ludo_rooms(id,tenant_id) ON DELETE CASCADE,
  UNIQUE(room_id,color), UNIQUE(room_id,token_hash), UNIQUE(id,room_id)
);
CREATE TABLE guest_ludo_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  event_number INTEGER NOT NULL CHECK(event_number BETWEEN 1 AND 1000),
  expected_version INTEGER NOT NULL CHECK(expected_version>=0),
  event_type TEXT NOT NULL CHECK(event_type IN ('start','roll','move','skip')),
  dice_value INTEGER CHECK(dice_value BETWEEN 1 AND 6),
  token_index INTEGER CHECK(token_index BETWEEN 0 AND 3),
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(room_id,tenant_id) REFERENCES guest_ludo_rooms(id,tenant_id) ON DELETE CASCADE,
  FOREIGN KEY(player_id,room_id) REFERENCES guest_ludo_players(id,room_id) ON DELETE CASCADE,
  UNIQUE(room_id,event_number)
);
CREATE INDEX idx_guest_ludo_rooms_point ON guest_ludo_rooms(tenant_id,service_point_id,status,expires_at);
CREATE INDEX idx_guest_ludo_players_room ON guest_ludo_players(room_id,color);
CREATE INDEX idx_guest_ludo_events_room ON guest_ludo_events(room_id,event_number);
CREATE TRIGGER guest_ludo_player_limit BEFORE INSERT ON guest_ludo_players
WHEN (SELECT COUNT(*) FROM guest_ludo_players WHERE room_id=NEW.room_id) >= (SELECT mode FROM guest_ludo_rooms WHERE id=NEW.room_id AND tenant_id=NEW.tenant_id)
 OR (SELECT status FROM guest_ludo_rooms WHERE id=NEW.room_id AND tenant_id=NEW.tenant_id)<>'waiting'
BEGIN SELECT RAISE(ABORT,'LUDO_ROOM_FULL_OR_CLOSED'); END;
CREATE TRIGGER guest_ludo_event_sequence BEFORE INSERT ON guest_ludo_events
WHEN NEW.event_number<>(SELECT COUNT(*)+1 FROM guest_ludo_events WHERE room_id=NEW.room_id)
 OR NOT EXISTS(SELECT 1 FROM guest_ludo_players WHERE id=NEW.player_id AND room_id=NEW.room_id)
 OR NEW.expected_version<>(SELECT version FROM guest_ludo_rooms WHERE id=NEW.room_id AND tenant_id=NEW.tenant_id)
 OR (NEW.event_type='skip' AND json_extract(NEW.details_json,'$.reason')='turn_timeout' AND julianday((SELECT last_seen_at FROM guest_ludo_players WHERE id=NEW.player_id)) > julianday('now','-'||(SELECT turn_timeout_seconds FROM guest_ludo_rooms WHERE id=NEW.room_id)||' seconds'))
BEGIN SELECT RAISE(ABORT,'INVALID_LUDO_EVENT'); END;
CREATE TRIGGER guest_ludo_events_no_update BEFORE UPDATE ON guest_ludo_events BEGIN SELECT RAISE(ABORT,'LUDO_EVENT_IMMUTABLE'); END;

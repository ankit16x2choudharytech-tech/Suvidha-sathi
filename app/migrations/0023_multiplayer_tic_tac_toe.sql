CREATE TABLE guest_game_rooms (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  service_point_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  game_code TEXT NOT NULL,
  game_type TEXT NOT NULL DEFAULT 'tic_tac_toe' CHECK(game_type='tic_tac_toe'),
  status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting','playing','finished','closed','expired')),
  board_json TEXT NOT NULL DEFAULT '[null,null,null,null,null,null,null,null,null]',
  current_turn TEXT NOT NULL DEFAULT 'X' CHECK(current_turn IN ('X','O')),
  winner TEXT CHECK(winner IN ('X','O','draw')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  FOREIGN KEY(service_point_id,tenant_id,branch_id) REFERENCES service_points(id,tenant_id,branch_id) ON DELETE CASCADE,
  UNIQUE(tenant_id,game_code),
  UNIQUE(id,tenant_id)
);
CREATE TABLE guest_game_players (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  player_name TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  symbol TEXT NOT NULL CHECK(symbol IN ('X','O')),
  joined_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(room_id,tenant_id) REFERENCES guest_game_rooms(id,tenant_id) ON DELETE CASCADE,
  UNIQUE(room_id,symbol),
  UNIQUE(room_id,token_hash),
  UNIQUE(id,room_id)
);
CREATE TABLE guest_game_moves (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  move_number INTEGER NOT NULL CHECK(move_number BETWEEN 1 AND 9),
  cell_index INTEGER NOT NULL CHECK(cell_index BETWEEN 0 AND 8),
  symbol TEXT NOT NULL CHECK(symbol IN ('X','O')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(room_id,tenant_id) REFERENCES guest_game_rooms(id,tenant_id) ON DELETE CASCADE,
  FOREIGN KEY(player_id,room_id) REFERENCES guest_game_players(id,room_id) ON DELETE CASCADE,
  UNIQUE(room_id,move_number),
  UNIQUE(room_id,cell_index)
);
CREATE TABLE guest_game_join_attempts (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  service_point_id TEXT NOT NULL REFERENCES service_points(id) ON DELETE CASCADE,
  minute_bucket TEXT NOT NULL,
  attempts INTEGER NOT NULL CHECK(attempts>0),
  PRIMARY KEY(tenant_id,service_point_id,minute_bucket)
);
CREATE INDEX idx_guest_game_rooms_point ON guest_game_rooms(tenant_id,service_point_id,status,expires_at);
CREATE INDEX idx_guest_game_players_room ON guest_game_players(room_id,joined_at);
CREATE INDEX idx_guest_game_moves_room ON guest_game_moves(room_id,move_number);
CREATE TRIGGER guest_game_player_limit BEFORE INSERT ON guest_game_players WHEN (SELECT COUNT(*) FROM guest_game_players WHERE room_id=NEW.room_id)>=2 BEGIN SELECT RAISE(ABORT,'GAME_ROOM_FULL'); END;
CREATE TRIGGER guest_game_move_only_playing BEFORE INSERT ON guest_game_moves WHEN (SELECT status FROM guest_game_rooms WHERE id=NEW.room_id AND tenant_id=NEW.tenant_id) <> 'playing' BEGIN SELECT RAISE(ABORT,'GAME_NOT_PLAYING'); END;

CREATE TRIGGER guest_game_move_validate BEFORE INSERT ON guest_game_moves
WHEN (SELECT status FROM guest_game_rooms WHERE id=NEW.room_id AND tenant_id=NEW.tenant_id) <> 'playing'
 OR (SELECT current_turn FROM guest_game_rooms WHERE id=NEW.room_id AND tenant_id=NEW.tenant_id) <> NEW.symbol
 OR (SELECT json_extract(board_json,'$['||NEW.cell_index||']') FROM guest_game_rooms WHERE id=NEW.room_id AND tenant_id=NEW.tenant_id) IS NOT NULL
 OR NEW.move_number <> (SELECT COUNT(*)+1 FROM guest_game_moves WHERE room_id=NEW.room_id)
BEGIN SELECT RAISE(ABORT,'INVALID_GAME_MOVE'); END;

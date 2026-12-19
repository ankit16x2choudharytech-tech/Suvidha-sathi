-- Shared table sessions. This intentionally contains no guest-level billing or payment records.
CREATE TABLE group_order_sessions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT,
  service_point_id TEXT NOT NULL,
  join_code TEXT NOT NULL,
  owner_participant_id TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','submitting','submitted','closed','expired')),
  expires_at TEXT NOT NULL,
  submitted_order_id TEXT REFERENCES orders(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(service_point_id,tenant_id,branch_id) REFERENCES service_points(id,tenant_id,branch_id) ON DELETE RESTRICT,
  UNIQUE(tenant_id,join_code),
  UNIQUE(id,tenant_id)
);
CREATE TABLE group_order_participants (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  is_owner INTEGER NOT NULL DEFAULT 0 CHECK(is_owner IN (0,1)),
  joined_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(session_id,tenant_id) REFERENCES group_order_sessions(id,tenant_id) ON DELETE CASCADE,
  UNIQUE(session_id,token_hash),
  UNIQUE(id,session_id)
);
CREATE TABLE group_order_items (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id),
  item_name TEXT NOT NULL,
  unit_price_paise INTEGER NOT NULL CHECK(unit_price_paise >= 0),
  quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 20),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(session_id,tenant_id) REFERENCES group_order_sessions(id,tenant_id) ON DELETE CASCADE,
  FOREIGN KEY(participant_id,session_id) REFERENCES group_order_participants(id,session_id) ON DELETE CASCADE,
  UNIQUE(session_id,participant_id,menu_item_id)
);
CREATE TABLE group_order_join_attempts (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  service_point_id TEXT NOT NULL REFERENCES service_points(id) ON DELETE CASCADE,
  minute_bucket TEXT NOT NULL,
  attempts INTEGER NOT NULL CHECK(attempts > 0),
  PRIMARY KEY(tenant_id,service_point_id,minute_bucket)
);
CREATE INDEX idx_group_sessions_point ON group_order_sessions(tenant_id,service_point_id,status,expires_at);
CREATE INDEX idx_group_participants_session ON group_order_participants(session_id,joined_at);
CREATE UNIQUE INDEX idx_group_one_owner ON group_order_participants(session_id) WHERE is_owner=1;
CREATE INDEX idx_group_items_session ON group_order_items(session_id,participant_id);
CREATE TRIGGER group_order_participant_limit BEFORE INSERT ON group_order_participants WHEN (SELECT COUNT(*) FROM group_order_participants WHERE session_id=NEW.session_id)>=20 BEGIN SELECT RAISE(ABORT,'GROUP_SESSION_FULL'); END;
CREATE TRIGGER group_order_item_open_insert BEFORE INSERT ON group_order_items
WHEN (SELECT status FROM group_order_sessions WHERE id=NEW.session_id AND tenant_id=NEW.tenant_id) <> 'open'
BEGIN SELECT RAISE(ABORT,'GROUP_SESSION_NOT_OPEN'); END;
CREATE TRIGGER group_order_item_open_update BEFORE UPDATE ON group_order_items
WHEN (SELECT status FROM group_order_sessions WHERE id=NEW.session_id AND tenant_id=NEW.tenant_id) <> 'open'
BEGIN SELECT RAISE(ABORT,'GROUP_SESSION_NOT_OPEN'); END;

ALTER TABLE orders ADD COLUMN group_session_id TEXT REFERENCES group_order_sessions(id);
ALTER TABLE order_items ADD COLUMN contributor_name TEXT;
CREATE UNIQUE INDEX idx_orders_group_session_once ON orders(group_session_id) WHERE group_session_id IS NOT NULL;

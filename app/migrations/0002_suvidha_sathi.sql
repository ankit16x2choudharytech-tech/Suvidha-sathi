-- Multi-tenant hospitality ordering schema. Every business-owned row carries tenant_id.
CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('restaurant','hotel','both')),
  phone TEXT,
  email TEXT,
  currency TEXT NOT NULL DEFAULT 'INR',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS service_points (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  label TEXT NOT NULL,
  point_type TEXT NOT NULL CHECK (point_type IN ('table','room')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, code)
);
CREATE TABLE IF NOT EXISTS menu_categories (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS menu_items (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  category_id TEXT REFERENCES menu_categories(id),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price_paise INTEGER NOT NULL CHECK(price_paise >= 0),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  service_point_id TEXT NOT NULL REFERENCES service_points(id),
  order_number INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'received' CHECK(status IN ('received','preparing','ready','served','cancelled')),
  payment_method TEXT NOT NULL DEFAULT 'pay_at_counter' CHECK(payment_method IN ('pay_at_counter','online','room_charge')),
  payment_status TEXT NOT NULL DEFAULT 'pending' CHECK(payment_status IN ('pending','paid','failed')),
  notes TEXT NOT NULL DEFAULT '',
  total_paise INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, order_number)
);
CREATE TABLE IF NOT EXISTS order_items (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id),
  item_name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK(quantity > 0),
  unit_price_paise INTEGER NOT NULL CHECK(unit_price_paise >= 0)
);
CREATE TABLE IF NOT EXISTS service_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  service_point_id TEXT NOT NULL REFERENCES service_points(id),
  request_type TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','in_progress','completed','cancelled')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_points_tenant ON service_points(tenant_id, point_type, active);
CREATE INDEX IF NOT EXISTS idx_items_tenant ON menu_items(tenant_id, active);
CREATE INDEX IF NOT EXISTS idx_orders_tenant_created ON orders(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_requests_tenant_status ON service_requests(tenant_id, status, created_at DESC);

-- Ready-to-try sample tenants; owners can replace these demo records during onboarding.
INSERT OR IGNORE INTO tenants (id, slug, name, kind, currency) VALUES
  ('demo-restaurant-tenant', 'demo-restaurant', 'The Green Table', 'restaurant', 'INR'),
  ('demo-hotel-tenant', 'demo-hotel', 'The Fern House', 'hotel', 'INR');
INSERT OR IGNORE INTO service_points (id, tenant_id, code, label, point_type) VALUES
  ('demo-table-08', 'demo-restaurant-tenant', '08', 'Table 08', 'table'),
  ('demo-room-204', 'demo-hotel-tenant', '204', 'Room 204', 'room');
INSERT OR IGNORE INTO menu_categories (id, tenant_id, name, sort_order) VALUES
  ('demo-cat-mains', 'demo-restaurant-tenant', 'Main course', 1),
  ('demo-cat-drinks', 'demo-restaurant-tenant', 'Drinks', 2),
  ('demo-hotel-cat', 'demo-hotel-tenant', 'Room service', 1);
INSERT OR IGNORE INTO menu_items (id, tenant_id, category_id, name, description, price_paise) VALUES
  ('demo-item-bowl', 'demo-restaurant-tenant', 'demo-cat-mains', 'Garden grain bowl', 'Seasonal greens, roasted vegetables and lemon dressing.', 28500),
  ('demo-item-paneer', 'demo-restaurant-tenant', 'demo-cat-mains', 'Smoky paneer tikka', 'Charred paneer, peppers and mint chutney.', 32000),
  ('demo-item-lime', 'demo-restaurant-tenant', 'demo-cat-drinks', 'Fresh lime soda', 'Fresh lime, mint and sparkling soda.', 9000),
  ('demo-hotel-tea', 'demo-hotel-tenant', 'demo-hotel-cat', 'Tea & cookies', 'Freshly brewed tea with a small cookie plate.', 18000),
  ('demo-hotel-sandwich', 'demo-hotel-tenant', 'demo-hotel-cat', 'Club sandwich', 'Toasted sandwich with crisp vegetables.', 26000);

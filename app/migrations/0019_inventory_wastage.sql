-- Inventory, purchasing, recipes and append-only stock movement ledger.
CREATE TABLE IF NOT EXISTS inventory_units (
  id TEXT PRIMARY KEY,
  tenant_id TEXT REFERENCES tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  dimension TEXT NOT NULL CHECK(dimension IN ('mass','volume','count')),
  factor_to_base_micros INTEGER NOT NULL CHECK(factor_to_base_micros > 0),
  is_system INTEGER NOT NULL DEFAULT 0 CHECK(is_system IN (0,1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id,code)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_units_global_code ON inventory_units(code) WHERE tenant_id IS NULL;
INSERT OR IGNORE INTO inventory_units(id,tenant_id,code,name,dimension,factor_to_base_micros,is_system) VALUES
 ('unit.g',NULL,'g','Gram','mass',1000000,1),
 ('unit.kg',NULL,'kg','Kilogram','mass',1000000000,1),
 ('unit.mg',NULL,'mg','Milligram','mass',1000,1),
 ('unit.ml',NULL,'ml','Millilitre','volume',1000000,1),
 ('unit.l',NULL,'l','Litre','volume',1000000000,1),
 ('unit.pcs',NULL,'pcs','Piece','count',1000000,1),
 ('unit.each',NULL,'each','Each','count',1000000,1);

CREATE TABLE IF NOT EXISTS inventory_ingredients (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sku TEXT,
  description TEXT NOT NULL DEFAULT '',
  base_unit_id TEXT NOT NULL REFERENCES inventory_units(id) ON DELETE RESTRICT,
  default_low_stock_threshold_micros INTEGER NOT NULL DEFAULT 0 CHECK(default_low_stock_threshold_micros >= 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  created_by_membership_id TEXT REFERENCES tenant_memberships(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id,sku),
  UNIQUE(id,tenant_id)
);
CREATE INDEX IF NOT EXISTS idx_inventory_ingredients_tenant ON inventory_ingredients(tenant_id,active,name);

CREATE TABLE IF NOT EXISTS inventory_suppliers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  contact_name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  gstin TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(id,tenant_id)
);
CREATE INDEX IF NOT EXISTS idx_inventory_suppliers_tenant ON inventory_suppliers(tenant_id,active,name);

CREATE TABLE IF NOT EXISTS inventory_stock_levels (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  ingredient_id TEXT NOT NULL,
  low_stock_threshold_micros INTEGER NOT NULL CHECK(low_stock_threshold_micros >= 0),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(branch_id,tenant_id) REFERENCES branches(id,tenant_id) ON DELETE CASCADE,
  FOREIGN KEY(ingredient_id,tenant_id) REFERENCES inventory_ingredients(id,tenant_id) ON DELETE CASCADE,
  UNIQUE(tenant_id,branch_id,ingredient_id)
);

CREATE TABLE IF NOT EXISTS inventory_purchases (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  supplier_id TEXT,
  invoice_number TEXT NOT NULL DEFAULT '',
  total_cost_paise INTEGER NOT NULL DEFAULT 0 CHECK(total_cost_paise >= 0),
  notes TEXT NOT NULL DEFAULT '',
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  created_by_membership_id TEXT REFERENCES tenant_memberships(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(branch_id,tenant_id) REFERENCES branches(id,tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY(supplier_id,tenant_id) REFERENCES inventory_suppliers(id,tenant_id) ON DELETE RESTRICT,
  UNIQUE(tenant_id,idempotency_key),
  UNIQUE(id,tenant_id,branch_id)
);
CREATE INDEX IF NOT EXISTS idx_inventory_purchases_branch ON inventory_purchases(tenant_id,branch_id,received_at DESC);

CREATE TABLE IF NOT EXISTS inventory_purchase_items (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  purchase_id TEXT NOT NULL,
  ingredient_id TEXT NOT NULL,
  unit_id TEXT NOT NULL REFERENCES inventory_units(id) ON DELETE RESTRICT,
  entered_quantity_micros INTEGER NOT NULL CHECK(entered_quantity_micros > 0),
  base_quantity_micros INTEGER NOT NULL CHECK(base_quantity_micros > 0),
  unit_cost_paise INTEGER NOT NULL DEFAULT 0 CHECK(unit_cost_paise >= 0),
  total_cost_paise INTEGER NOT NULL DEFAULT 0 CHECK(total_cost_paise >= 0),
  FOREIGN KEY(purchase_id,tenant_id,branch_id) REFERENCES inventory_purchases(id,tenant_id,branch_id) ON DELETE CASCADE,
  FOREIGN KEY(ingredient_id,tenant_id) REFERENCES inventory_ingredients(id,tenant_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_inventory_purchase_items_purchase ON inventory_purchase_items(tenant_id,purchase_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_menu_items_composite_scope ON menu_items(id,tenant_id);
CREATE TABLE IF NOT EXISTS menu_item_recipes (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  menu_item_id TEXT NOT NULL,
  ingredient_id TEXT NOT NULL,
  unit_id TEXT NOT NULL REFERENCES inventory_units(id) ON DELETE RESTRICT,
  entered_quantity_micros INTEGER NOT NULL CHECK(entered_quantity_micros > 0),
  quantity_per_item_micros INTEGER NOT NULL CHECK(quantity_per_item_micros > 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(menu_item_id,tenant_id) REFERENCES menu_items(id,tenant_id) ON DELETE CASCADE,
  FOREIGN KEY(ingredient_id,tenant_id) REFERENCES inventory_ingredients(id,tenant_id) ON DELETE RESTRICT,
  UNIQUE(tenant_id,menu_item_id,ingredient_id)
);
CREATE INDEX IF NOT EXISTS idx_menu_recipes_menu ON menu_item_recipes(tenant_id,menu_item_id);
CREATE INDEX IF NOT EXISTS idx_menu_recipes_ingredient ON menu_item_recipes(tenant_id,ingredient_id);

-- Snapshot recipe requirements at order acceptance so later menu edits cannot rewrite an in-flight order's stock usage.
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_composite_scope ON orders(id,tenant_id);
CREATE TABLE IF NOT EXISTS order_inventory_requirements (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  ingredient_id TEXT NOT NULL,
  base_unit_id TEXT NOT NULL REFERENCES inventory_units(id) ON DELETE RESTRICT,
  quantity_micros INTEGER NOT NULL CHECK(quantity_micros > 0),
  deduction_stage TEXT NOT NULL DEFAULT 'accepted' CHECK(deduction_stage IN ('accepted','prepared','completed')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(order_id,tenant_id) REFERENCES orders(id,tenant_id) ON DELETE CASCADE,
  FOREIGN KEY(branch_id,tenant_id) REFERENCES branches(id,tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY(ingredient_id,tenant_id) REFERENCES inventory_ingredients(id,tenant_id) ON DELETE RESTRICT,
  UNIQUE(tenant_id,order_id,ingredient_id)
);
CREATE INDEX IF NOT EXISTS idx_order_inventory_requirements_order ON order_inventory_requirements(tenant_id,order_id);

CREATE TABLE IF NOT EXISTS inventory_stock_movements (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  ingredient_id TEXT NOT NULL,
  movement_type TEXT NOT NULL CHECK(movement_type IN ('opening','purchase','consumption','wastage','adjustment')),
  quantity_delta_micros INTEGER NOT NULL CHECK(quantity_delta_micros <> 0),
  entered_quantity_micros INTEGER NOT NULL CHECK(entered_quantity_micros > 0),
  unit_id TEXT NOT NULL REFERENCES inventory_units(id) ON DELETE RESTRICT,
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_by_membership_id TEXT REFERENCES tenant_memberships(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(branch_id,tenant_id) REFERENCES branches(id,tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY(ingredient_id,tenant_id) REFERENCES inventory_ingredients(id,tenant_id) ON DELETE RESTRICT,
  UNIQUE(tenant_id,idempotency_key),
  UNIQUE(tenant_id,source_type,source_id,ingredient_id,movement_type)
);
CREATE INDEX IF NOT EXISTS idx_inventory_movements_stock ON inventory_stock_movements(tenant_id,branch_id,ingredient_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inventory_movements_source ON inventory_stock_movements(tenant_id,source_type,source_id);

CREATE TABLE IF NOT EXISTS inventory_settings (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  deduction_stage TEXT NOT NULL DEFAULT 'accepted' CHECK(deduction_stage IN ('accepted','prepared','completed')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO inventory_settings(tenant_id,deduction_stage) SELECT id,'accepted' FROM tenants;

INSERT OR IGNORE INTO permissions(id,permission_key,module,description) VALUES
 ('perm.inventory.read','inventory.read','inventory','View branch stock, purchases and recipes'),
 ('perm.inventory.manage','inventory.manage','inventory','Manage ingredients, units, suppliers and recipes'),
 ('perm.inventory.adjust','inventory.adjust','inventory','Record opening stock and stock adjustments'),
 ('perm.inventory.wastage','inventory.wastage','inventory','Record ingredient wastage');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT 'role.owner',id FROM permissions WHERE permission_key IN ('inventory.read','inventory.manage','inventory.adjust','inventory.wastage');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT role_id,p.id FROM (SELECT 'role.branch_manager' AS role_id UNION ALL SELECT 'role.restaurant_manager' UNION ALL SELECT 'role.hotel_manager') r
JOIN permissions p ON p.permission_key IN ('inventory.read','inventory.manage','inventory.adjust','inventory.wastage');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT 'role.kitchen',id FROM permissions WHERE permission_key IN ('inventory.read','inventory.wastage');

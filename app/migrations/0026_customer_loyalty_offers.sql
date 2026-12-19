-- Part 17: tenant-scoped loyalty, rewards, coupons and explicit marketing consent.
ALTER TABLE orders ADD COLUMN customer_key_hash TEXT;
ALTER TABLE orders ADD COLUMN coupon_id TEXT REFERENCES loyalty_coupons(id) ON DELETE RESTRICT;
ALTER TABLE orders ADD COLUMN reward_id TEXT REFERENCES loyalty_rewards(id) ON DELETE RESTRICT;
ALTER TABLE orders ADD COLUMN points_redeemed INTEGER NOT NULL DEFAULT 0 CHECK(points_redeemed>=0);
ALTER TABLE orders ADD COLUMN coupon_discount_paise INTEGER NOT NULL DEFAULT 0 CHECK(coupon_discount_paise>=0);
ALTER TABLE orders ADD COLUMN reward_discount_paise INTEGER NOT NULL DEFAULT 0 CHECK(reward_discount_paise>=0);
ALTER TABLE orders ADD COLUMN loyalty_points_awarded INTEGER NOT NULL DEFAULT 0 CHECK(loyalty_points_awarded>=0);

ALTER TABLE business_settings ADD COLUMN loyalty_enabled INTEGER NOT NULL DEFAULT 1 CHECK(loyalty_enabled IN (0,1));
ALTER TABLE business_settings ADD COLUMN loyalty_rupees_per_point INTEGER NOT NULL DEFAULT 100 CHECK(loyalty_rupees_per_point BETWEEN 1 AND 100000);
ALTER TABLE business_settings ADD COLUMN loyalty_minimum_order_paise INTEGER NOT NULL DEFAULT 10000 CHECK(loyalty_minimum_order_paise BETWEEN 0 AND 100000000);

CREATE TABLE loyalty_accounts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  customer_key_hash TEXT NOT NULL,
  points_balance INTEGER NOT NULL DEFAULT 0,
  total_earned INTEGER NOT NULL DEFAULT 0,
  total_redeemed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id,customer_key_hash),
  CHECK(total_earned>=0 AND total_redeemed>=0)
);
CREATE INDEX idx_loyalty_accounts_tenant_balance ON loyalty_accounts(tenant_id,points_balance DESC);

CREATE TABLE loyalty_rewards (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 2 AND 100),
  description TEXT NOT NULL DEFAULT '' CHECK(length(description)<=300),
  points_cost INTEGER NOT NULL CHECK(points_cost BETWEEN 1 AND 10000000),
  discount_paise INTEGER NOT NULL CHECK(discount_paise BETWEEN 1 AND 100000000),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id,name)
);
CREATE INDEX idx_loyalty_rewards_active ON loyalty_rewards(tenant_id,active);

CREATE TABLE loyalty_coupons (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL CHECK(length(code) BETWEEN 3 AND 32),
  discount_type TEXT NOT NULL CHECK(discount_type IN ('percentage','fixed','item')),
  discount_value INTEGER NOT NULL CHECK(discount_value BETWEEN 1 AND 100000000),
  item_id TEXT REFERENCES menu_items(id) ON DELETE RESTRICT,
  minimum_order_paise INTEGER NOT NULL DEFAULT 0 CHECK(minimum_order_paise>=0),
  starts_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT,
  max_redemptions INTEGER CHECK(max_redemptions IS NULL OR max_redemptions BETWEEN 1 AND 10000000),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id,code),
  CHECK((discount_type='item' AND item_id IS NOT NULL) OR (discount_type<>'item' AND item_id IS NULL)),
  CHECK((discount_type IN ('percentage','item') AND discount_value<=100) OR discount_type NOT IN ('percentage','item'))
);
CREATE INDEX idx_loyalty_coupons_active ON loyalty_coupons(tenant_id,active,expires_at);

CREATE TABLE loyalty_coupon_branches (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  coupon_id TEXT NOT NULL REFERENCES loyalty_coupons(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  PRIMARY KEY(coupon_id,branch_id)
);

CREATE TABLE loyalty_coupon_redemptions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  coupon_id TEXT NOT NULL REFERENCES loyalty_coupons(id) ON DELETE RESTRICT,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  customer_key_hash TEXT NOT NULL,
  branch_id TEXT REFERENCES branches(id) ON DELETE RESTRICT,
  discount_paise INTEGER NOT NULL CHECK(discount_paise>=0),
  status TEXT NOT NULL DEFAULT 'reserved' CHECK(status IN ('reserved','redeemed','released')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  redeemed_at TEXT,
  UNIQUE(tenant_id,order_id)
);
CREATE UNIQUE INDEX idx_coupon_one_active_per_customer ON loyalty_coupon_redemptions(tenant_id,coupon_id,customer_key_hash) WHERE status IN ('reserved','redeemed');
CREATE INDEX idx_coupon_redemptions_usage ON loyalty_coupon_redemptions(tenant_id,coupon_id,status);

CREATE TABLE loyalty_ledger (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES loyalty_accounts(id) ON DELETE RESTRICT,
  order_id TEXT REFERENCES orders(id) ON DELETE RESTRICT,
  entry_type TEXT NOT NULL CHECK(entry_type IN ('earn','redeem','earn_reversal','redeem_reversal','adjustment')),
  points_delta INTEGER NOT NULL CHECK(points_delta<>0),
  description TEXT NOT NULL DEFAULT '' CHECK(length(description)<=240),
  idempotency_key TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id,idempotency_key)
);
CREATE INDEX idx_loyalty_ledger_account_time ON loyalty_ledger(tenant_id,account_id,created_at DESC);
CREATE INDEX idx_loyalty_ledger_order ON loyalty_ledger(tenant_id,order_id);

CREATE TABLE customer_marketing_consents (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  customer_key_hash TEXT NOT NULL,
  opted_in INTEGER NOT NULL CHECK(opted_in IN (0,1)),
  consent_source TEXT NOT NULL DEFAULT 'guest_qr' CHECK(consent_source IN ('guest_qr','owner_import')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id,customer_key_hash)
);

CREATE TRIGGER loyalty_ledger_validate_redemption BEFORE INSERT ON loyalty_ledger
WHEN NEW.entry_type='redeem' AND NEW.points_delta<0
BEGIN
  SELECT CASE WHEN COALESCE((SELECT points_balance FROM loyalty_accounts WHERE id=NEW.account_id AND tenant_id=NEW.tenant_id),0)<-NEW.points_delta THEN RAISE(ABORT,'Insufficient loyalty points') END;
END;

CREATE TRIGGER loyalty_ledger_apply_balance AFTER INSERT ON loyalty_ledger BEGIN
  UPDATE loyalty_accounts SET points_balance=points_balance+NEW.points_delta,
    total_earned=total_earned+CASE WHEN NEW.points_delta>0 AND NEW.entry_type IN ('earn','adjustment') THEN NEW.points_delta ELSE 0 END,
    total_redeemed=total_redeemed+CASE WHEN NEW.entry_type='redeem' THEN -NEW.points_delta WHEN NEW.entry_type='redeem_reversal' THEN -NEW.points_delta ELSE 0 END,
    updated_at=datetime('now') WHERE id=NEW.account_id AND tenant_id=NEW.tenant_id;
END;
CREATE TRIGGER loyalty_ledger_immutable_update BEFORE UPDATE ON loyalty_ledger BEGIN SELECT RAISE(ABORT,'Loyalty ledger is append-only'); END;
CREATE TRIGGER loyalty_ledger_immutable_delete BEFORE DELETE ON loyalty_ledger BEGIN SELECT RAISE(ABORT,'Loyalty ledger is append-only'); END;

CREATE TRIGGER loyalty_coupon_redemption_limit BEFORE INSERT ON loyalty_coupon_redemptions
WHEN NEW.status IN ('reserved','redeemed')
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM loyalty_coupons c WHERE c.id=NEW.coupon_id AND c.tenant_id=NEW.tenant_id AND c.active=1 AND (c.max_redemptions IS NULL OR (SELECT COUNT(*) FROM loyalty_coupon_redemptions r WHERE r.coupon_id=c.id AND r.tenant_id=c.tenant_id AND r.status IN ('reserved','redeemed'))<c.max_redemptions)) THEN RAISE(ABORT,'Coupon usage limit reached or coupon inactive') END;
END;

CREATE TRIGGER loyalty_order_award_points AFTER UPDATE OF payment_status ON orders
WHEN NEW.payment_status='paid' AND OLD.payment_status<>'paid' AND NEW.customer_key_hash IS NOT NULL
 AND NEW.payment_method<>'room_charge' AND NEW.status<>'cancelled' AND NEW.loyalty_points_awarded=0
BEGIN
  INSERT OR IGNORE INTO loyalty_accounts(id,tenant_id,customer_key_hash) VALUES(lower(hex(randomblob(16))),NEW.tenant_id,NEW.customer_key_hash);
  INSERT INTO loyalty_ledger(id,tenant_id,account_id,order_id,entry_type,points_delta,description,idempotency_key)
  SELECT lower(hex(randomblob(16))),NEW.tenant_id,a.id,NEW.id,'earn',CAST((NEW.total_paise-NEW.discount_paise)/(s.loyalty_rupees_per_point*100) AS INTEGER),'Points earned for paid order','earn:'||NEW.id||':'||(SELECT COUNT(*) FROM loyalty_ledger l WHERE l.order_id=NEW.id AND l.entry_type='earn')
    FROM loyalty_accounts a JOIN business_settings s ON s.tenant_id=NEW.tenant_id
   WHERE a.tenant_id=NEW.tenant_id AND a.customer_key_hash=NEW.customer_key_hash AND s.loyalty_enabled=1
     AND NEW.total_paise-NEW.discount_paise>=s.loyalty_minimum_order_paise
     AND CAST((NEW.total_paise-NEW.discount_paise)/(s.loyalty_rupees_per_point*100) AS INTEGER)>0;
  UPDATE orders SET loyalty_points_awarded=COALESCE((SELECT points_delta FROM loyalty_ledger WHERE order_id=NEW.id AND entry_type='earn' ORDER BY created_at DESC LIMIT 1),0) WHERE id=NEW.id AND tenant_id=NEW.tenant_id;
END;

CREATE TRIGGER loyalty_order_reverse_points AFTER UPDATE OF payment_status ON orders
WHEN OLD.payment_status='paid' AND NEW.payment_status<>'paid' AND NEW.customer_key_hash IS NOT NULL AND OLD.loyalty_points_awarded>0
BEGIN
  INSERT INTO loyalty_ledger(id,tenant_id,account_id,order_id,entry_type,points_delta,description,idempotency_key)
  SELECT lower(hex(randomblob(16))),NEW.tenant_id,a.id,NEW.id,'earn_reversal',-OLD.loyalty_points_awarded,'Earned points reversed after refund or payment reversal','earn-reversal:'||NEW.id||':'||(SELECT COUNT(*) FROM loyalty_ledger l WHERE l.order_id=NEW.id AND l.entry_type='earn_reversal')
    FROM loyalty_accounts a WHERE a.tenant_id=NEW.tenant_id AND a.customer_key_hash=NEW.customer_key_hash;
  UPDATE orders SET loyalty_points_awarded=0 WHERE id=NEW.id AND tenant_id=NEW.tenant_id;
END;

CREATE TRIGGER loyalty_coupon_order_paid AFTER UPDATE OF payment_status ON orders
WHEN NEW.payment_status='paid' AND OLD.payment_status<>'paid' AND NEW.coupon_id IS NOT NULL
BEGIN
  UPDATE loyalty_coupon_redemptions SET status='redeemed',redeemed_at=datetime('now') WHERE tenant_id=NEW.tenant_id AND order_id=NEW.id AND status='reserved';
END;
CREATE TRIGGER loyalty_coupon_order_cancelled AFTER UPDATE OF status ON orders
WHEN NEW.status='cancelled' AND OLD.status<>'cancelled'
BEGIN
  UPDATE loyalty_coupon_redemptions SET status='released' WHERE tenant_id=NEW.tenant_id AND order_id=NEW.id AND status IN ('reserved','redeemed');
  INSERT INTO loyalty_ledger(id,tenant_id,account_id,order_id,entry_type,points_delta,description,idempotency_key)
  SELECT lower(hex(randomblob(16))),NEW.tenant_id,a.id,NEW.id,'earn_reversal',-NEW.loyalty_points_awarded,'Earned points reversed for cancelled order','cancel-earn-reversal:'||NEW.id
    FROM loyalty_accounts a WHERE NEW.loyalty_points_awarded>0 AND a.tenant_id=NEW.tenant_id AND a.customer_key_hash=NEW.customer_key_hash
      AND NOT EXISTS(SELECT 1 FROM loyalty_ledger l WHERE l.order_id=NEW.id AND l.entry_type='earn_reversal');
  UPDATE orders SET loyalty_points_awarded=0 WHERE id=NEW.id AND tenant_id=NEW.tenant_id;
  INSERT INTO loyalty_ledger(id,tenant_id,account_id,order_id,entry_type,points_delta,description,idempotency_key)
  SELECT lower(hex(randomblob(16))),NEW.tenant_id,a.id,NEW.id,'redeem_reversal',NEW.points_redeemed,'Reward points returned for cancelled order','redeem-reversal:'||NEW.id
    FROM loyalty_accounts a WHERE NEW.points_redeemed>0 AND a.tenant_id=NEW.tenant_id AND a.customer_key_hash=NEW.customer_key_hash
      AND NOT EXISTS(SELECT 1 FROM loyalty_ledger l WHERE l.order_id=NEW.id AND l.entry_type='redeem_reversal');
END;

INSERT OR IGNORE INTO permissions(id,permission_key,module,description) VALUES('perm.loyalty.manage','loyalty.manage','loyalty','Manage loyalty rules, rewards and coupons');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id) SELECT 'role.owner',id FROM permissions WHERE permission_key='loyalty.manage';

-- Enforce tenant/customer ownership even if a future API path bypasses current validators.
CREATE TRIGGER loyalty_order_validate_discount BEFORE INSERT ON orders
WHEN NEW.discount_paise>NEW.total_paise OR NEW.coupon_discount_paise+NEW.reward_discount_paise>NEW.discount_paise
 OR (NEW.coupon_id IS NOT NULL AND (NEW.customer_key_hash IS NULL OR NOT EXISTS(SELECT 1 FROM loyalty_coupons c WHERE c.id=NEW.coupon_id AND c.tenant_id=NEW.tenant_id)))
 OR (NEW.reward_id IS NOT NULL AND (NEW.customer_key_hash IS NULL OR NOT EXISTS(SELECT 1 FROM loyalty_rewards r WHERE r.id=NEW.reward_id AND r.tenant_id=NEW.tenant_id)))
BEGIN SELECT RAISE(ABORT,'Invalid loyalty discount or tenant ownership'); END;

CREATE TRIGGER loyalty_coupon_branch_tenant_guard BEFORE INSERT ON loyalty_coupon_branches
WHEN NOT EXISTS(SELECT 1 FROM loyalty_coupons c WHERE c.id=NEW.coupon_id AND c.tenant_id=NEW.tenant_id)
 OR NOT EXISTS(SELECT 1 FROM branches b WHERE b.id=NEW.branch_id AND b.tenant_id=NEW.tenant_id)
BEGIN SELECT RAISE(ABORT,'Coupon branch must belong to the same tenant'); END;

CREATE TRIGGER loyalty_coupon_redemption_owner_guard BEFORE INSERT ON loyalty_coupon_redemptions
WHEN NOT EXISTS(SELECT 1 FROM loyalty_coupons c WHERE c.id=NEW.coupon_id AND c.tenant_id=NEW.tenant_id)
 OR NOT EXISTS(SELECT 1 FROM orders o WHERE o.id=NEW.order_id AND o.tenant_id=NEW.tenant_id AND o.coupon_id=NEW.coupon_id AND o.customer_key_hash=NEW.customer_key_hash AND o.coupon_discount_paise=NEW.discount_paise)
 OR (NEW.branch_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM branches b WHERE b.id=NEW.branch_id AND b.tenant_id=NEW.tenant_id))
BEGIN SELECT RAISE(ABORT,'Coupon redemption does not match its tenant, order or customer'); END;

CREATE TRIGGER loyalty_ledger_owner_guard BEFORE INSERT ON loyalty_ledger
WHEN NOT EXISTS(SELECT 1 FROM loyalty_accounts a WHERE a.id=NEW.account_id AND a.tenant_id=NEW.tenant_id)
 OR (NEW.order_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM orders o JOIN loyalty_accounts a ON a.id=NEW.account_id AND a.tenant_id=o.tenant_id AND a.customer_key_hash=o.customer_key_hash WHERE o.id=NEW.order_id AND o.tenant_id=NEW.tenant_id))
BEGIN SELECT RAISE(ABORT,'Loyalty ledger entry does not match its customer or tenant'); END;

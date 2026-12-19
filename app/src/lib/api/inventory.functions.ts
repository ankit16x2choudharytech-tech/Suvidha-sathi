import type { D1Database } from "@cloudflare/workers-types";
import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { bindings } from "../bindings.server";
import { assertSameOriginHeaders, getOwnerSession, getStaffSession, requireStaffPermission, requireTenantPermission, writeAuditLog } from "../auth.server";
import { requireSubscriptionFeature } from "../subscription.server";

const branchSchema = z.string().uuid().optional();
const unitSchema = z.string().min(1).max(100);
const quantitySchema = z.number().positive().max(1_000_000);
const dimensionSchema = z.enum(["mass", "volume", "count"]);
type UnitRow = { id: string; tenantId: string | null; code: string; name: string; dimension: string; factorToBaseMicros: number };
type IngredientStockRow = { id: string; name: string; sku: string | null; description: string; baseUnitId: string; baseUnit: string; dimension: string; onHandMicros: number; lowStockThresholdMicros: number; movementCount: number };
type SupplierRow = { id: string; name: string; contactName: string; phone: string; email: string; gstin: string; address: string };
type MenuItemRow = { id: string; name: string; pricePaise: number };
type RecipeRow = { id: string; menuItemId: string; menuItemName: string; ingredientId: string; ingredientName: string; quantity: number; unitId: string; unitCode: string };
type MovementRow = { id: string; movementType: string; quantityDeltaMicros: number; note: string; sourceType: string; createdAt: string; ingredientName: string; unitCode: string };
type PurchaseRow = { id: string; invoiceNumber: string; totalCostPaise: number; receivedAt: string; notes: string; supplierName: string | null; itemCount: number };
type InventoryContext = { DB: D1Database; tenantId: string; branchId: string; userId: string; membershipId: string; isOwner: boolean };

async function inventoryContext(branchId?: string, permission: "inventory.read" | "inventory.manage" | "inventory.adjust" | "inventory.wastage" = "inventory.read"): Promise<InventoryContext> {
  const { DB } = bindings();
  if (!DB) throw new Error("Inventory is not configured.");
  const cookie = getRequestHeader("cookie");
  const request = new Request("https://inventory.invalid/", { headers: cookie ? { cookie } : {} });
  const owner = await getOwnerSession(request, DB);
  if (owner) {
    const membership = await DB.prepare(`SELECT m.id FROM tenant_memberships m JOIN roles r ON r.id=m.role_id WHERE m.user_id=?1 AND m.tenant_id=?2 AND m.status='active' AND r.role_key='owner' LIMIT 1`)
      .bind(owner.userId, owner.tenantId).first<{ id: string }>();
    if (!membership) throw new Error("Owner access is no longer active.");
    const selectedBranch = branchId ?? (await DB.prepare("SELECT id FROM branches WHERE tenant_id=?1 AND active=1 ORDER BY name LIMIT 1").bind(owner.tenantId).first<{ id: string }>())?.id;
    if (!selectedBranch) throw new Error("Create an active branch before setting up inventory.");
    await requireSubscriptionFeature(DB, owner.tenantId, "inventory_enabled");
    await requireTenantPermission(DB, owner, owner.tenantId, permission, selectedBranch);
    const branch = await DB.prepare("SELECT id FROM branches WHERE id=?1 AND tenant_id=?2 AND active=1").bind(selectedBranch, owner.tenantId).first();
    if (!branch) throw new Error("Select an active branch in this business.");
    return { DB, tenantId: owner.tenantId, branchId: selectedBranch, userId: owner.userId, membershipId: membership.id, isOwner: true };
  }
  const staff = await getStaffSession(request, DB);
  if (!staff || !staff.branchId) throw new Error("Sign in with an assigned branch to access inventory.");
  if (branchId && branchId !== staff.branchId) throw new Error("Inventory access is limited to your assigned branch.");
  await requireSubscriptionFeature(DB, staff.tenantId, "inventory_enabled");
  await requireStaffPermission(DB, staff, permission);
  return { DB, tenantId: staff.tenantId, branchId: staff.branchId, userId: staff.userId, membershipId: staff.membershipId, isOwner: false };
}

async function ownerInventoryContext(branchId?: string): Promise<InventoryContext> {
  const context = await inventoryContext(branchId, "inventory.manage");
  if (!context.isOwner) throw new Error("Only the business owner can change the stock deduction stage.");
  return context;
}

async function getUnit(DB: D1Database, tenantId: string, unitId: string): Promise<UnitRow> {
  const unit = await DB.prepare(`SELECT id,tenant_id AS tenantId,code,name,dimension,factor_to_base_micros AS factorToBaseMicros FROM inventory_units WHERE id=?1 AND active=1 AND (tenant_id IS NULL OR tenant_id=?2) LIMIT 1`)
    .bind(unitId, tenantId).first<UnitRow>();
  if (!unit) throw new Error("Choose an active unit available to this business.");
  return unit;
}

function toBaseMicros(quantity: number, unit: UnitRow): number {
  const enteredMicros = BigInt(Math.round(quantity * 1_000_000));
  const base = enteredMicros * BigInt(unit.factorToBaseMicros) / 1_000_000n;
  if (base <= 0n || base > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Quantity is outside the supported stock precision.");
  return Number(base);
}

async function getIngredient(DB: D1Database, tenantId: string, ingredientId: string) {
  const ingredient = await DB.prepare(`SELECT i.id,i.name,i.base_unit_id AS baseUnitId,u.dimension FROM inventory_ingredients i JOIN inventory_units u ON u.id=i.base_unit_id WHERE i.id=?1 AND i.tenant_id=?2 AND i.active=1 LIMIT 1`)
    .bind(ingredientId, tenantId).first<{ id: string; name: string; baseUnitId: string; dimension: string }>();
  if (!ingredient) throw new Error("Ingredient not found or inactive.");
  return ingredient;
}

async function getCurrentStock(DB: D1Database, tenantId: string, branchId: string, ingredientId: string): Promise<number> {
  const row = await DB.prepare("SELECT COALESCE(SUM(quantity_delta_micros),0) AS onHand FROM inventory_stock_movements WHERE tenant_id=?1 AND branch_id=?2 AND ingredient_id=?3")
    .bind(tenantId, branchId, ingredientId).first<{ onHand: number }>();
  return row?.onHand ?? 0;
}

export const getInventoryWorkspace = createServerFn({ method: "GET" })
  .validator(z.object({ branchId: branchSchema }))
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store, max-age=0");
    const { DB, tenantId, branchId, isOwner, membershipId } = await inventoryContext(data.branchId, "inventory.read");
    const [branch, ingredients, suppliers, units, menuItems, recipes, movements, purchases, settings, branches] = await Promise.all([
      DB.prepare("SELECT id,name,currency FROM branches WHERE id=?1 AND tenant_id=?2").bind(branchId, tenantId).first<{ id: string; name: string; currency: string }>(),
      DB.prepare(`SELECT i.id,i.name,i.sku,i.description,i.base_unit_id AS baseUnitId,u.code AS baseUnit,u.dimension,
        COALESCE(SUM(m.quantity_delta_micros),0) AS onHandMicros,COUNT(m.id) AS movementCount,
        COALESCE(level.low_stock_threshold_micros,i.default_low_stock_threshold_micros) AS lowStockThresholdMicros
        FROM inventory_ingredients i JOIN inventory_units u ON u.id=i.base_unit_id
        LEFT JOIN inventory_stock_levels level ON level.tenant_id=i.tenant_id AND level.branch_id=?2 AND level.ingredient_id=i.id
        LEFT JOIN inventory_stock_movements m ON m.tenant_id=i.tenant_id AND m.branch_id=?2 AND m.ingredient_id=i.id
        WHERE i.tenant_id=?1 AND i.active=1 GROUP BY i.id ORDER BY i.name COLLATE NOCASE`).bind(tenantId, branchId).all<IngredientStockRow>(),
      DB.prepare("SELECT id,name,contact_name AS contactName,phone,email,gstin,address FROM inventory_suppliers WHERE tenant_id=?1 AND active=1 ORDER BY name").bind(tenantId).all<SupplierRow>(),
      DB.prepare("SELECT id,code,name,dimension,factor_to_base_micros AS factorToBaseMicros,tenant_id AS tenantId FROM inventory_units WHERE active=1 AND (tenant_id IS NULL OR tenant_id=?1) ORDER BY dimension,code").bind(tenantId).all<UnitRow>(),
      DB.prepare("SELECT id,name,price_paise AS pricePaise FROM menu_items WHERE tenant_id=?1 AND active=1 ORDER BY name").bind(tenantId).all<MenuItemRow>(),
      DB.prepare(`SELECT r.id,r.menu_item_id AS menuItemId,mi.name AS menuItemName,r.ingredient_id AS ingredientId,i.name AS ingredientName,
        r.entered_quantity_micros/1000000.0 AS quantity,r.unit_id AS unitId,u.code AS unitCode
        FROM menu_item_recipes r JOIN menu_items mi ON mi.id=r.menu_item_id AND mi.tenant_id=r.tenant_id
        JOIN inventory_ingredients i ON i.id=r.ingredient_id AND i.tenant_id=r.tenant_id JOIN inventory_units u ON u.id=r.unit_id
        WHERE r.tenant_id=?1 ORDER BY mi.name,i.name`).bind(tenantId).all<RecipeRow>(),
      DB.prepare(`SELECT m.id,m.movement_type AS movementType,m.quantity_delta_micros AS quantityDeltaMicros,m.note,m.source_type AS sourceType,
        m.created_at AS createdAt,i.name AS ingredientName,base_unit.code AS unitCode FROM inventory_stock_movements m
        JOIN inventory_ingredients i ON i.id=m.ingredient_id AND i.tenant_id=m.tenant_id JOIN inventory_units u ON u.id=m.unit_id
        JOIN inventory_units base_unit ON base_unit.id=i.base_unit_id
        WHERE m.tenant_id=?1 AND m.branch_id=?2 ORDER BY m.created_at DESC LIMIT 100`).bind(tenantId, branchId).all<MovementRow>(),
      DB.prepare(`SELECT p.id,p.invoice_number AS invoiceNumber,p.total_cost_paise AS totalCostPaise,p.received_at AS receivedAt,p.notes,s.name AS supplierName,
        (SELECT COUNT(*) FROM inventory_purchase_items pi WHERE pi.purchase_id=p.id AND pi.tenant_id=p.tenant_id) AS itemCount
        FROM inventory_purchases p LEFT JOIN inventory_suppliers s ON s.id=p.supplier_id AND s.tenant_id=p.tenant_id
        WHERE p.tenant_id=?1 AND p.branch_id=?2 ORDER BY p.received_at DESC LIMIT 30`).bind(tenantId, branchId).all<PurchaseRow>(),
      DB.prepare("SELECT COALESCE((SELECT deduction_stage FROM inventory_settings WHERE tenant_id=?1),'accepted') AS deductionStage").bind(tenantId).first<{ deductionStage: string }>(),
      isOwner ? DB.prepare("SELECT id,name FROM branches WHERE tenant_id=?1 AND active=1 ORDER BY name").bind(tenantId).all<{ id: string; name: string }>() : Promise.resolve({ results: [] as Array<{ id: string; name: string }> }),
    ]);
    if (!branch) throw new Error("Branch is not available.");
    const canManage = isOwner || await hasInventoryPermission(DB, membershipId, "inventory.manage");
    const canAdjust = isOwner || await hasInventoryPermission(DB, membershipId, "inventory.adjust");
    const canWastage = isOwner || await hasInventoryPermission(DB, membershipId, "inventory.wastage");
    const stock = ingredients.results.map((item) => ({
      ...item,
      onHand: Number(item.onHandMicros) / 1_000_000,
      lowStockThreshold: Number(item.lowStockThresholdMicros) / 1_000_000,
      isLowStock: Number(item.lowStockThresholdMicros) > 0 && Number(item.onHandMicros) <= Number(item.lowStockThresholdMicros),
    }));
    return { branch, branches: branches.results, isOwner, canManage, canAdjust, canWastage, deductionStage: settings?.deductionStage ?? "accepted",
      ingredients: stock, lowStockCount: stock.filter((item) => item.isLowStock).length,
      suppliers: suppliers.results, units: units.results, menuItems: menuItems.results, recipes: recipes.results,
      movements: movements.results, purchases: purchases.results };
  });

async function hasInventoryPermission(DB: D1Database, membershipId: string, key: string) {
  const row = await DB.prepare("SELECT 1 AS ok FROM tenant_memberships m JOIN role_permissions rp ON rp.role_id=m.role_id JOIN permissions p ON p.id=rp.permission_id WHERE m.id=?1 AND m.status='active' AND p.permission_key=?2 LIMIT 1")
    .bind(membershipId, key).first();
  return Boolean(row);
}

export const createInventoryIngredient = createServerFn({ method: "POST" })
  .validator(z.object({ name: z.string().trim().min(2).max(100), sku: z.string().trim().max(40).optional().default(""), description: z.string().trim().max(500).optional().default(""), baseUnitId: z.enum(["unit.g", "unit.ml", "unit.pcs"]), lowStockThreshold: z.number().min(0).max(1_000_000).default(0) }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, tenantId, userId, membershipId, branchId } = await inventoryContext(undefined, "inventory.manage");
    const id = crypto.randomUUID();
    const unit = await getUnit(DB, tenantId, data.baseUnitId);
    const result = await DB.prepare(`INSERT INTO inventory_ingredients(id,tenant_id,name,sku,description,base_unit_id,default_low_stock_threshold_micros,created_by_membership_id)
      VALUES(?1,?2,?3,?4,?5,?6,?7,?8)`).bind(id, tenantId, data.name, data.sku || null, data.description, unit.id, Math.round(data.lowStockThreshold * 1_000_000), membershipId).run();
    if ((result.meta?.changes ?? 0) !== 1) throw new Error("Ingredient could not be saved.");
    await writeAuditLog(DB, { tenantId, branchId, actorUserId: userId, action: "inventory.ingredient_created", entityType: "inventory_ingredient", entityId: id });
    return { id };
  });

export const createInventoryUnit = createServerFn({ method: "POST" })
  .validator(z.object({ code: z.string().trim().min(2).max(16).regex(/^[a-z0-9_-]+$/), name: z.string().trim().min(2).max(60), dimension: dimensionSchema, conversionFactor: z.number().positive().max(1_000_000) }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, tenantId, userId, branchId } = await inventoryContext(undefined, "inventory.manage");
    const existingCode = await DB.prepare("SELECT 1 FROM inventory_units WHERE code=?1 AND (tenant_id IS NULL OR tenant_id=?2) LIMIT 1").bind(data.code, tenantId).first();
    if (existingCode) throw new Error("That unit code already exists in this business or the system unit catalog.");
    const id = crypto.randomUUID();
    const factor = Math.round(data.conversionFactor * 1_000_000);
    if (!Number.isSafeInteger(factor) || factor <= 0) throw new Error("Conversion factor is outside the supported range.");
    await DB.prepare("INSERT INTO inventory_units(id,tenant_id,code,name,dimension,factor_to_base_micros,is_system) VALUES(?,?,?,?,?,?,0)")
      .bind(id, tenantId, data.code, data.name, data.dimension, factor).run();
    await writeAuditLog(DB, { tenantId, branchId, actorUserId: userId, action: "inventory.unit_created", entityType: "inventory_unit", entityId: id });
    return { id };
  });

export const createInventorySupplier = createServerFn({ method: "POST" })
  .validator(z.object({ name: z.string().trim().min(2).max(120), contactName: z.string().trim().max(100).optional().default(""), phone: z.string().trim().max(24).optional().default(""), email: z.string().trim().email().max(254).or(z.literal("")).optional().default(""), gstin: z.string().trim().max(20).optional().default(""), address: z.string().trim().max(500).optional().default(""), notes: z.string().trim().max(500).optional().default("") }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, tenantId, userId, branchId } = await inventoryContext(undefined, "inventory.manage");
    const id = crypto.randomUUID();
    await DB.prepare("INSERT INTO inventory_suppliers(id,tenant_id,name,contact_name,phone,email,gstin,address,notes) VALUES(?,?,?,?,?,?,?,?,?)")
      .bind(id, tenantId, data.name, data.contactName, data.phone, data.email, data.gstin, data.address, data.notes).run();
    await writeAuditLog(DB, { tenantId, branchId, actorUserId: userId, action: "inventory.supplier_created", entityType: "inventory_supplier", entityId: id });
    return { id };
  });

export const setInventoryThreshold = createServerFn({ method: "POST" })
  .validator(z.object({ branchId: branchSchema, ingredientId: z.string().uuid(), threshold: z.number().min(0).max(1_000_000) }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, tenantId, branchId, userId } = await inventoryContext(data.branchId, "inventory.manage");
    const ingredient = await getIngredient(DB, tenantId, data.ingredientId);
    await DB.prepare(`INSERT INTO inventory_stock_levels(id,tenant_id,branch_id,ingredient_id,low_stock_threshold_micros)
      VALUES(?1,?2,?3,?4,?5) ON CONFLICT(tenant_id,branch_id,ingredient_id) DO UPDATE SET low_stock_threshold_micros=excluded.low_stock_threshold_micros,updated_at=datetime('now')`)
      .bind(crypto.randomUUID(), tenantId, branchId, ingredient.id, Math.round(data.threshold * 1_000_000)).run();
    await writeAuditLog(DB, { tenantId, branchId, actorUserId: userId, action: "inventory.low_stock_threshold_updated", entityType: "inventory_ingredient", entityId: ingredient.id });
    return { updated: true };
  });

export const setInventoryDeductionStage = createServerFn({ method: "POST" })
  .validator(z.object({ branchId: branchSchema, stage: z.enum(["accepted", "prepared", "completed"]) }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, tenantId, userId, branchId } = await ownerInventoryContext(data.branchId);
    await DB.prepare(`INSERT INTO inventory_settings(tenant_id,deduction_stage) VALUES(?1,?2)
      ON CONFLICT(tenant_id) DO UPDATE SET deduction_stage=excluded.deduction_stage,updated_at=datetime('now')`).bind(tenantId, data.stage).run();
    await writeAuditLog(DB, { tenantId, branchId, actorUserId: userId, action: "inventory.deduction_stage_changed", entityType: "inventory_settings", entityId: tenantId, metadata: { stage: data.stage } });
    return { updated: true, stage: data.stage };
  });

export const saveInventoryRecipe = createServerFn({ method: "POST" })
  .validator(z.object({ menuItemId: z.string().min(1).max(100), ingredientId: z.string().uuid(), unitId: unitSchema, quantity: quantitySchema }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, tenantId, userId, branchId } = await inventoryContext(undefined, "inventory.manage");
    const [ingredient, unit, menu] = await Promise.all([
      getIngredient(DB, tenantId, data.ingredientId), getUnit(DB, tenantId, data.unitId),
      DB.prepare("SELECT id FROM menu_items WHERE id=?1 AND tenant_id=?2 AND active=1").bind(data.menuItemId, tenantId).first(),
    ]);
    if (!menu) throw new Error("Menu item not found or inactive.");
    if (ingredient.dimension !== unit.dimension) throw new Error("Recipe unit must match the ingredient's base dimension.");
    const entered = Math.round(data.quantity * 1_000_000); const base = toBaseMicros(data.quantity, unit);
    await DB.prepare(`INSERT INTO menu_item_recipes(id,tenant_id,menu_item_id,ingredient_id,unit_id,entered_quantity_micros,quantity_per_item_micros)
      VALUES(?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(tenant_id,menu_item_id,ingredient_id) DO UPDATE SET unit_id=excluded.unit_id,entered_quantity_micros=excluded.entered_quantity_micros,quantity_per_item_micros=excluded.quantity_per_item_micros,updated_at=datetime('now')`)
      .bind(crypto.randomUUID(), tenantId, data.menuItemId, data.ingredientId, unit.id, entered, base).run();
    await writeAuditLog(DB, { tenantId, branchId, actorUserId: userId, action: "inventory.recipe_saved", entityType: "menu_item", entityId: data.menuItemId, metadata: { ingredientId: data.ingredientId, quantityMicros: base } });
    return { saved: true };
  });

export const deleteInventoryRecipe = createServerFn({ method: "POST" })
  .validator(z.object({ recipeId: z.string().uuid() }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, tenantId, userId, branchId } = await inventoryContext(undefined, "inventory.manage");
    const recipe = await DB.prepare("SELECT menu_item_id AS menuItemId FROM menu_item_recipes WHERE id=?1 AND tenant_id=?2").bind(data.recipeId, tenantId).first<{ menuItemId: string }>();
    if (!recipe) throw new Error("Recipe mapping not found.");
    await DB.prepare("DELETE FROM menu_item_recipes WHERE id=?1 AND tenant_id=?2").bind(data.recipeId, tenantId).run();
    await writeAuditLog(DB, { tenantId, branchId, actorUserId: userId, action: "inventory.recipe_removed", entityType: "menu_item", entityId: recipe.menuItemId });
    return { deleted: true };
  });

async function insertStockMovement(input: { DB: D1Database; tenantId: string; branchId: string; userId: string; membershipId: string; ingredientId: string; unit: UnitRow; quantity: number; deltaSign: 1 | -1; movementType: "opening" | "wastage" | "adjustment"; sourceType: string; sourceId: string; idempotencyKey: string; note: string; requireStock?: boolean }) {
  const base = toBaseMicros(input.quantity, input.unit);
  const delta = base * input.deltaSign;
  const fingerprint = JSON.stringify({ branchId: input.branchId, ingredientId: input.ingredientId, movementType: input.movementType, delta, unitId: input.unit.id, note: input.note });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fingerprint));
  const requestHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const prior = await input.DB.prepare("SELECT id,request_hash AS requestHash FROM inventory_stock_movements WHERE tenant_id=?1 AND idempotency_key=?2").bind(input.tenantId, input.idempotencyKey).first<{ id: string; requestHash: string }>();
  if (prior) { if (prior.requestHash !== requestHash) throw new Error("This stock movement key was already used for different details."); return { id: prior.id, duplicate: true }; }
  const stockGuard = input.requireStock ? `AND ?8 <= (SELECT COALESCE(SUM(quantity_delta_micros),0) FROM inventory_stock_movements WHERE tenant_id=?2 AND branch_id=?3 AND ingredient_id=?4)` : "";
  const openingGuard = input.movementType === "opening" ? "AND NOT EXISTS(SELECT 1 FROM inventory_stock_movements WHERE tenant_id=?2 AND branch_id=?3 AND ingredient_id=?4)" : "";
  const movementId = crypto.randomUUID();
  const result = await input.DB.prepare(`INSERT INTO inventory_stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta_micros,entered_quantity_micros,unit_id,source_type,source_id,idempotency_key,request_hash,note,created_by_membership_id)
    SELECT ?1,?2,?3,?4,?5,?6,?7,?9,?10,?11,?12,?13,?14,?15 WHERE 1=1 ${stockGuard} ${openingGuard}`)
    .bind(movementId, input.tenantId, input.branchId, input.ingredientId, input.movementType, delta, Math.round(input.quantity * 1_000_000), input.requireStock ? base : null, input.unit.id, input.sourceType, input.sourceId, input.idempotencyKey, requestHash, input.note, input.membershipId).run();
  if ((result.meta?.changes ?? 0) !== 1) throw new Error(input.movementType === "opening" ? "Opening stock has already been recorded for this ingredient and branch." : input.requireStock ? "There is not enough stock for this wastage or adjustment." : "Stock movement could not be recorded.");
  await writeAuditLog(input.DB, { tenantId: input.tenantId, branchId: input.branchId, actorUserId: input.userId, action: `inventory.${input.movementType}_recorded`, entityType: "inventory_ingredient", entityId: input.ingredientId, metadata: { quantityDeltaMicros: delta, note: input.note } });
  return { id: movementId, duplicate: false };
}

const stockMovementSchema = z.object({ branchId: branchSchema, ingredientId: z.string().uuid(), unitId: unitSchema, quantity: quantitySchema, idempotencyKey: z.string().uuid(), note: z.string().trim().max(300).optional().default("") });

export const recordInventoryOpeningStock = createServerFn({ method: "POST" })
  .validator(stockMovementSchema)
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const context = await inventoryContext(data.branchId, "inventory.adjust");
    const ingredient = await getIngredient(context.DB, context.tenantId, data.ingredientId); const unit = await getUnit(context.DB, context.tenantId, data.unitId);
    if (ingredient.dimension !== unit.dimension) throw new Error("Opening stock unit must match the ingredient dimension.");
    return insertStockMovement({ ...context, ingredientId: ingredient.id, unit, quantity: data.quantity, deltaSign: 1, movementType: "opening", sourceType: "opening", sourceId: data.idempotencyKey, idempotencyKey: data.idempotencyKey, note: data.note });
  });

export const recordInventoryWastage = createServerFn({ method: "POST" })
  .validator(stockMovementSchema.extend({ reason: z.string().trim().min(3).max(300) }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const context = await inventoryContext(data.branchId, "inventory.wastage");
    const ingredient = await getIngredient(context.DB, context.tenantId, data.ingredientId); const unit = await getUnit(context.DB, context.tenantId, data.unitId);
    if (ingredient.dimension !== unit.dimension) throw new Error("Wastage unit must match the ingredient dimension.");
    return insertStockMovement({ ...context, ingredientId: ingredient.id, unit, quantity: data.quantity, deltaSign: -1, movementType: "wastage", sourceType: "wastage", sourceId: data.idempotencyKey, idempotencyKey: data.idempotencyKey, note: data.reason, requireStock: true });
  });

export const adjustInventoryStock = createServerFn({ method: "POST" })
  .validator(stockMovementSchema.extend({ direction: z.enum(["add", "remove"]), reason: z.string().trim().min(3).max(300) }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const context = await inventoryContext(data.branchId, "inventory.adjust");
    const ingredient = await getIngredient(context.DB, context.tenantId, data.ingredientId); const unit = await getUnit(context.DB, context.tenantId, data.unitId);
    if (ingredient.dimension !== unit.dimension) throw new Error("Adjustment unit must match the ingredient dimension.");
    return insertStockMovement({ ...context, ingredientId: ingredient.id, unit, quantity: data.quantity, deltaSign: data.direction === "add" ? 1 : -1, movementType: "adjustment", sourceType: "adjustment", sourceId: data.idempotencyKey, idempotencyKey: data.idempotencyKey, note: data.reason, requireStock: data.direction === "remove" });
  });

export const createInventoryPurchase = createServerFn({ method: "POST" })
  .validator(z.object({ branchId: branchSchema, supplierId: z.string().uuid().nullable().optional(), invoiceNumber: z.string().trim().max(80).optional().default(""), notes: z.string().trim().max(500).optional().default(""), idempotencyKey: z.string().uuid(), items: z.array(z.object({ ingredientId: z.string().uuid(), unitId: unitSchema, quantity: quantitySchema, unitCostPaise: z.number().int().min(0).max(100_000_000) })).min(1).max(50) }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const context = await inventoryContext(data.branchId, "inventory.manage");
    const fingerprint = JSON.stringify({ branchId: context.branchId, supplierId: data.supplierId ?? null, invoiceNumber: data.invoiceNumber, notes: data.notes, items: data.items });
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fingerprint));
    const requestHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const duplicate = await context.DB.prepare("SELECT id,request_hash AS requestHash FROM inventory_purchases WHERE tenant_id=?1 AND idempotency_key=?2").bind(context.tenantId, data.idempotencyKey).first<{ id: string; requestHash: string }>();
    if (duplicate) { if (duplicate.requestHash !== requestHash) throw new Error("This purchase key was already used for different details."); return { id: duplicate.id, duplicate: true }; }
    if (data.supplierId) { const supplier = await context.DB.prepare("SELECT 1 FROM inventory_suppliers WHERE id=?1 AND tenant_id=?2 AND active=1").bind(data.supplierId, context.tenantId).first(); if (!supplier) throw new Error("Supplier not found."); }
    const purchaseId = crypto.randomUUID(); let totalCost = 0;
    const prepared: Array<{ ingredientId: string; unit: UnitRow; quantity: number; base: number; unitCost: number; total: number }> = [];
    for (const item of data.items) {
      const [ingredient, unit] = await Promise.all([getIngredient(context.DB, context.tenantId, item.ingredientId), getUnit(context.DB, context.tenantId, item.unitId)]);
      if (ingredient.dimension !== unit.dimension) throw new Error(`Purchase unit does not match ${ingredient.name}.`);
      const base = toBaseMicros(item.quantity, unit); const lineTotal = Math.round(item.quantity * item.unitCostPaise);
      if (!Number.isSafeInteger(lineTotal) || lineTotal < 0) throw new Error("Purchase cost is outside the supported range.");
      totalCost += lineTotal; prepared.push({ ingredientId: ingredient.id, unit, quantity: item.quantity, base, unitCost: item.unitCostPaise, total: lineTotal });
    }
    if (!Number.isSafeInteger(totalCost)) throw new Error("Purchase total is outside the supported range.");
    const statements = [context.DB.prepare(`INSERT INTO inventory_purchases(id,tenant_id,branch_id,supplier_id,invoice_number,total_cost_paise,notes,idempotency_key,request_hash,created_by_membership_id)
      VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)`).bind(purchaseId, context.tenantId, context.branchId, data.supplierId ?? null, data.invoiceNumber, totalCost, data.notes, data.idempotencyKey, requestHash, context.membershipId)];
    for (const [index, item] of prepared.entries()) {
      const purchaseLineId = crypto.randomUUID();
      statements.push(context.DB.prepare(`INSERT INTO inventory_purchase_items(id,tenant_id,branch_id,purchase_id,ingredient_id,unit_id,entered_quantity_micros,base_quantity_micros,unit_cost_paise,total_cost_paise)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).bind(crypto.randomUUID(), context.tenantId, context.branchId, purchaseId, item.ingredientId, item.unit.id, Math.round(item.quantity * 1_000_000), item.base, item.unitCost, item.total));
      statements.push(context.DB.prepare(`INSERT INTO inventory_stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta_micros,entered_quantity_micros,unit_id,source_type,source_id,idempotency_key,note,created_by_membership_id)
        VALUES(?,?,?,?,'purchase',?,?,?,?,?,?,?,?)`).bind(crypto.randomUUID(), context.tenantId, context.branchId, item.ingredientId, item.base, Math.round(item.quantity * 1_000_000), item.unit.id, "purchase", `${purchaseId}:${purchaseLineId}`, `purchase:${purchaseId}:${index}`, `Purchase ${data.invoiceNumber || purchaseId}`, context.membershipId));
    }
    try { await context.DB.batch(statements); }
    catch (error) {
      const retry = await context.DB.prepare("SELECT id,request_hash AS requestHash FROM inventory_purchases WHERE tenant_id=?1 AND idempotency_key=?2").bind(context.tenantId, data.idempotencyKey).first<{ id: string; requestHash: string }>();
      if (retry?.requestHash === requestHash) return { id: retry.id, duplicate: true };
      throw error;
    }
    await writeAuditLog(context.DB, { tenantId: context.tenantId, branchId: context.branchId, actorUserId: context.userId, action: "inventory.purchase_received", entityType: "inventory_purchase", entityId: purchaseId, metadata: { totalCostPaise: totalCost, itemCount: prepared.length } });
    return { id: purchaseId, duplicate: false };
  });

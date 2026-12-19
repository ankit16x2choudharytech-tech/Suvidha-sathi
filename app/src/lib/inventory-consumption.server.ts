import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";

type OrderLine = { menuItemId: string; quantity: number };
type Requirement = { ingredientId: string; quantityMicros: number; baseUnitId: string };

async function getDeductionStage(DB: D1Database, tenantId: string) {
  const setting = await DB.prepare("SELECT COALESCE((SELECT deduction_stage FROM inventory_settings WHERE tenant_id=?1),'accepted') AS stage")
    .bind(tenantId).first<{ stage: string }>();
  return setting?.stage ?? "accepted";
}

function consumptionStatements(DB: D1Database, input: { tenantId: string; branchId: string; orderId: string; targetStatus: string }, requirements: Requirement[]): D1PreparedStatement[] {
  return requirements.map((item) => DB.prepare(`INSERT OR IGNORE INTO inventory_stock_movements
    (id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta_micros,entered_quantity_micros,unit_id,source_type,source_id,idempotency_key,note)
    SELECT ?1,?2,?3,?4,'consumption',?5,?6,?7,'order',?8,?9,'Recipe consumption for order'
    WHERE EXISTS(SELECT 1 FROM orders o JOIN service_points sp ON sp.id=o.service_point_id AND sp.tenant_id=o.tenant_id
      WHERE o.id=?8 AND o.tenant_id=?2 AND o.status=?10 AND sp.branch_id=?3)`)
    .bind(crypto.randomUUID(), input.tenantId, input.branchId, item.ingredientId, -item.quantityMicros, item.quantityMicros,
      item.baseUnitId, input.orderId, `order:${input.orderId}:${item.ingredientId}:consumption`, input.targetStatus));
}

export async function buildOrderInventorySnapshot(
  DB: D1Database,
  input: { tenantId: string; branchId: string; orderId: string; items: OrderLine[] },
): Promise<{ snapshotStatements: D1PreparedStatement[]; acceptedConsumptionStatements: D1PreparedStatement[] }> {
  if (!input.items.length) return { snapshotStatements: [], acceptedConsumptionStatements: [] };
  const stage = await getDeductionStage(DB, input.tenantId);
  const menuIds = [...new Set(input.items.map((line) => line.menuItemId))];
  const placeholders = menuIds.map((_, index) => `?${index + 2}`).join(",");
  const recipes = await DB.prepare(`SELECT r.menu_item_id AS menuItemId,r.ingredient_id AS ingredientId,r.quantity_per_item_micros AS quantityMicros,
      i.base_unit_id AS baseUnitId FROM menu_item_recipes r JOIN inventory_ingredients i ON i.id=r.ingredient_id AND i.tenant_id=r.tenant_id
      WHERE r.tenant_id=?1 AND r.menu_item_id IN (${placeholders}) AND i.active=1`)
    .bind(input.tenantId, ...menuIds).all<{ menuItemId: string; ingredientId: string; quantityMicros: number; baseUnitId: string }>();
  const lineQuantity = new Map(input.items.map((line) => [line.menuItemId, line.quantity]));
  const required = new Map<string, Requirement>();
  for (const recipe of recipes.results) {
    const amount = recipe.quantityMicros * (lineQuantity.get(recipe.menuItemId) ?? 0);
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error("Recipe quantity exceeds the supported stock precision.");
    const current = required.get(recipe.ingredientId);
    const total = (current?.quantityMicros ?? 0) + amount;
    if (!Number.isSafeInteger(total)) throw new Error("Combined recipe quantity exceeds the supported stock precision.");
    required.set(recipe.ingredientId, { ingredientId: recipe.ingredientId, baseUnitId: recipe.baseUnitId, quantityMicros: total });
  }
  const requirements = [...required.values()];
  const snapshotStatements = requirements.map((item) => DB.prepare(`INSERT OR IGNORE INTO order_inventory_requirements
    (id,tenant_id,branch_id,order_id,ingredient_id,base_unit_id,quantity_micros,deduction_stage)
    SELECT ?1,?2,?3,?4,?5,?6,?7,?8 WHERE EXISTS(SELECT 1 FROM orders o JOIN service_points sp ON sp.id=o.service_point_id AND sp.tenant_id=o.tenant_id
      WHERE o.id=?4 AND o.tenant_id=?2 AND o.status='received' AND sp.branch_id=?3)`)
    .bind(crypto.randomUUID(), input.tenantId, input.branchId, input.orderId, item.ingredientId, item.baseUnitId, item.quantityMicros, stage));
  const acceptedConsumptionStatements = stage === "accepted"
    ? consumptionStatements(DB, { tenantId: input.tenantId, branchId: input.branchId, orderId: input.orderId, targetStatus: "received" }, requirements)
    : [];
  return { snapshotStatements, acceptedConsumptionStatements };
}

export async function buildOrderInventoryConsumption(
  DB: D1Database,
  input: { tenantId: string; branchId: string; orderId: string; targetStatus: "ready" | "served" },
): Promise<D1PreparedStatement[]> {
  const snapshot = await DB.prepare(`SELECT DISTINCT deduction_stage AS stage FROM order_inventory_requirements
    WHERE tenant_id=?1 AND branch_id=?2 AND order_id=?3 LIMIT 1`)
    .bind(input.tenantId, input.branchId, input.orderId).first<{ stage: string }>();
  const stageForStatus: Record<string, string> = { ready: "prepared", served: "completed" };
  if (!snapshot || snapshot.stage !== stageForStatus[input.targetStatus]) return [];
  const requirements = await DB.prepare(`SELECT ingredient_id AS ingredientId,quantity_micros AS quantityMicros,base_unit_id AS baseUnitId
    FROM order_inventory_requirements WHERE tenant_id=?1 AND branch_id=?2 AND order_id=?3`)
    .bind(input.tenantId, input.branchId, input.orderId).all<Requirement>();
  return consumptionStatements(DB, input, requirements.results);
}

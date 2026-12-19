import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { bindings } from "../bindings.server";
import {
  assertSameOriginHeaders,
  getOwnerSession,
  getStaffSession,
  requireStaffPermission,
  requireTenantPermission,
  writeAuditLog,
} from "../auth.server";

const itemNameSchema = z.string().trim().min(2).max(120);
const descriptionSchema = z.string().trim().max(500).default("");
const priceSchema = z.number().int().min(0).max(100_000_000);
const categorySchema = z.string().trim().min(1).max(100).nullable().optional();

async function menuContext() {
  const { DB } = bindings();
  if (!DB) throw new Error("Menu management is not configured.");
  const cookie = getRequestHeader("cookie");
  const request = new Request("https://menu-admin.invalid/", { headers: cookie ? { cookie } : {} });
  const owner = await getOwnerSession(request, DB);
  if (owner) {
    const tenant = await DB.prepare(
      "SELECT id, name, currency, status FROM tenants WHERE id = ?1 AND status = 'active' LIMIT 1",
    ).bind(owner.tenantId).first<{ id: string; name: string; currency: string; status: string }>();
    if (!tenant) throw new Error("Business account is unavailable.");
    await requireTenantPermission(DB, owner, tenant.id, "menu.manage");
    return {
      DB,
      tenant,
      actor: { userId: owner.userId, fullName: owner.fullName },
      isOwner: true,
      branchId: null as string | null,
      branchName: null as string | null,
    };
  }

  const staff = await getStaffSession(request, DB);
  if (!staff || !staff.branchId) throw new Error("Please sign in with a menu-management account.");
  const tenant = await DB.prepare(
    "SELECT id, name, currency, status FROM tenants WHERE id = ?1 AND status = 'active' LIMIT 1",
  ).bind(staff.tenantId).first<{ id: string; name: string; currency: string; status: string }>();
  if (!tenant) throw new Error("Business account is unavailable.");
  await requireStaffPermission(DB, staff, "menu.manage");
  const branch = await DB.prepare(
    "SELECT name FROM branches WHERE id = ?1 AND tenant_id = ?2 AND active = 1 LIMIT 1",
  ).bind(staff.branchId, tenant.id).first<{ name: string }>();
  if (!branch) throw new Error("Your assigned branch is no longer active.");
  return {
    DB,
    tenant,
    actor: { userId: staff.userId, fullName: staff.fullName },
    isOwner: false,
    branchId: staff.branchId,
    branchName: branch.name,
  };
}

async function assertCategory(DB: Awaited<ReturnType<typeof bindings>>["DB"], tenantId: string, categoryId: string | null) {
  if (!categoryId) return;
  const category = await DB?.prepare(
    "SELECT id FROM menu_categories WHERE id = ?1 AND tenant_id = ?2 LIMIT 1",
  ).bind(categoryId, tenantId).first<{ id: string }>();
  if (!category) throw new Error("The selected menu category does not belong to this business.");
}

export const getMenuWorkspace = createServerFn({ method: "GET" })
  .handler(async () => {
    setResponseHeader("Cache-Control", "private, no-store, max-age=0");
    const { DB, tenant, isOwner, branchName } = await menuContext();
    const [categories, items] = await Promise.all([
      DB.prepare(
        "SELECT id, name FROM menu_categories WHERE tenant_id = ?1 ORDER BY sort_order, name COLLATE NOCASE",
      ).bind(tenant.id).all<{ id: string; name: string }>(),
      DB.prepare(
        `SELECT mi.id, mi.category_id AS categoryId, mc.name AS categoryName,
                mi.name, mi.description, mi.price_paise AS pricePaise, mi.active
           FROM menu_items mi
           LEFT JOIN menu_categories mc ON mc.id = mi.category_id AND mc.tenant_id = mi.tenant_id
          WHERE mi.tenant_id = ?1
          ORDER BY mi.active DESC, mi.name COLLATE NOCASE`,
      ).bind(tenant.id).all<{
        id: string; categoryId: string | null; categoryName: string | null;
        name: string; description: string; pricePaise: number; active: number;
      }>(),
    ]);
    return {
      business: { id: tenant.id, name: tenant.name, currency: tenant.currency },
      branchName,
      isOwner,
      categories: categories.results,
      items: items.results,
    };
  });

export const createMenuItem = createServerFn({ method: "POST" })
  .validator(z.object({
    name: itemNameSchema,
    description: descriptionSchema,
    pricePaise: priceSchema,
    categoryId: categorySchema,
  }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, tenant, actor, branchId } = await menuContext();
    const categoryId = data.categoryId ?? null;
    await assertCategory(DB, tenant.id, categoryId);
    const id = crypto.randomUUID();
    await DB.prepare(
      `INSERT INTO menu_items (id, tenant_id, category_id, name, description, price_paise, active)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1)`,
    ).bind(id, tenant.id, categoryId, data.name, data.description, data.pricePaise).run();
    await writeAuditLog(DB, {
      tenantId: tenant.id,
      branchId,
      actorUserId: actor.userId,
      action: "menu.item_created",
      entityType: "menu_item",
      entityId: id,
      metadata: { name: data.name, categoryId, pricePaise: data.pricePaise },
    });
    return { id, created: true };
  });

export const updateMenuItem = createServerFn({ method: "POST" })
  .validator(z.object({
    itemId: z.string().trim().min(1).max(100),
    name: itemNameSchema,
    description: descriptionSchema,
    pricePaise: priceSchema,
    categoryId: categorySchema,
    active: z.boolean(),
  }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, tenant, actor, branchId } = await menuContext();
    const categoryId = data.categoryId ?? null;
    await assertCategory(DB, tenant.id, categoryId);
    const result = await DB.prepare(
      `UPDATE menu_items
          SET category_id = ?1, name = ?2, description = ?3, price_paise = ?4, active = ?5
        WHERE id = ?6 AND tenant_id = ?7`,
    ).bind(categoryId, data.name, data.description, data.pricePaise, data.active ? 1 : 0, data.itemId, tenant.id).run();
    if ((result.meta?.changes ?? 0) !== 1) throw new Error("Menu item not found in this business.");
    await writeAuditLog(DB, {
      tenantId: tenant.id,
      branchId,
      actorUserId: actor.userId,
      action: "menu.item_updated",
      entityType: "menu_item",
      entityId: data.itemId,
      metadata: {
        name: data.name,
        categoryId,
        pricePaise: data.pricePaise,
        active: data.active,
      },
    });
    return { updated: true };
  });

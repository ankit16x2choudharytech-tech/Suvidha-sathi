import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { assertSameOriginHeaders, getOwnerSession, writeAuditLog } from "../auth.server";
import { bindings } from "../bindings.server";

import { EXCLUDED_COLUMNS, EXPORT_TABLES } from "../data-export-policy";

async function ownerContext() {
  const { DB } = bindings();
  if (!DB) throw new Error("Database access is not configured.");
  const cookie = getRequestHeader("cookie");
  const request = new Request("https://data-recovery.invalid/", { headers: cookie ? { cookie } : {} });
  const session = await getOwnerSession(request, DB);
  if (!session) throw new Error("Please sign in to continue.");
  const owner = await DB.prepare(`SELECT 1 AS allowed FROM tenant_memberships m JOIN roles r ON r.id=m.role_id
    WHERE m.tenant_id=?1 AND m.user_id=?2 AND m.status='active' AND r.role_key='owner' LIMIT 1`)
    .bind(session.tenantId, session.userId).first<{ allowed: number }>();
  if (!owner) throw new Error("Only an active business owner can export business data.");
  const tenant = await DB.prepare("SELECT id,name,slug,kind,currency FROM tenants WHERE id=?1 AND status='active' LIMIT 1")
    .bind(session.tenantId).first<{ id: string; name: string; slug: string; kind: string; currency: string }>();
  if (!tenant) throw new Error("Business account is unavailable.");
  return { DB, session, tenant };
}

function noStore() { setResponseHeader("Cache-Control", "private, no-store, max-age=0"); }

export const getDataRecoveryStatus = createServerFn({ method: "GET" }).handler(async () => {
  noStore();
  const { DB, session, tenant } = await ownerContext();
  const [history, tableCounts] = await Promise.all([
    DB.prepare(`SELECT id,action,metadata_json AS metadata,created_at AS createdAt FROM audit_logs
      WHERE tenant_id=?1 AND action IN ('data.export_started','data.export_completed','data.export_failed')
      ORDER BY created_at DESC LIMIT 30`).bind(tenant.id).all<{id:string;action:string;metadata:string;createdAt:string}>(),
    DB.batch(EXPORT_TABLES.map(table => DB.prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE tenant_id=?1`).bind(tenant.id))),
  ]);
  return {
    tenant: { name: tenant.name, slug: tenant.slug, kind: tenant.kind, currency: tenant.currency },
    manualExportAvailable: true,
    scheduledBackupConfigured: false,
    offsiteBackupConfigured: false,
    scheduledBackupReason: "No separate R2 backup bucket or scheduled backup Worker is configured for this deployment.",
    tableCounts: tableCounts.map((result, index) => ({ table: EXPORT_TABLES[index], total: Number((result.results[0] as { total?: number } | undefined)?.total ?? 0) })),
    totalRows: tableCounts.reduce((sum, result) => sum + Number((result.results[0] as { total?: number } | undefined)?.total ?? 0), 0),
    history: history.results,
  };
});

export const startTenantDataExport = createServerFn({ method: "POST" }).validator(z.object({ exportId: z.string().uuid() })).handler(async ({ data }) => {
  noStore();
  assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
  const { DB, session, tenant } = await ownerContext();
  await writeAuditLog(DB, { tenantId: tenant.id, actorUserId: session.userId, action: "data.export_started", entityType: "tenant_data_export", entityId: data.exportId, metadata: { format: "json", tables: EXPORT_TABLES.length } });
  return { exportId: data.exportId, startedAt: new Date().toISOString(), tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug, kind: tenant.kind, currency: tenant.currency }, tables: EXPORT_TABLES };
});

export const getTenantDataExportPage = createServerFn({ method: "GET" }).validator(z.object({
  exportId: z.string().uuid(), table: z.enum(EXPORT_TABLES), offset: z.number().int().min(0).max(10_000_000), limit: z.number().int().min(1).max(250).default(250),
})).handler(async ({ data }) => {
  noStore();
  const { DB, tenant } = await ownerContext();
  const started = await DB.prepare(`SELECT 1 AS allowed FROM audit_logs WHERE tenant_id=?1 AND entity_type='tenant_data_export' AND entity_id=?2 AND action='data.export_started' LIMIT 1`).bind(tenant.id, data.exportId).first<{ allowed: number }>();
  if (!started) throw new Error("This export session is not valid for this business.");
  const table = data.table;
  const rows = await DB.prepare(`SELECT * FROM ${table} WHERE tenant_id=?1 ORDER BY rowid LIMIT ?2 OFFSET ?3`)
    .bind(tenant.id, data.limit, data.offset).all<Record<string, unknown>>();
  const sanitized = rows.results.map(row => Object.fromEntries(Object.entries(row)
    .filter(([key]) => !EXCLUDED_COLUMNS.has(key))
    .map(([key, value]) => [key, value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? value : JSON.stringify(value)])) as Record<string, string | number | boolean | null>);
  return { exportId: data.exportId, table, offset: data.offset, rows: sanitized, hasMore: rows.results.length === data.limit };
});

export const finishTenantDataExport = createServerFn({ method: "POST" }).validator(z.object({
  exportId: z.string().uuid(), status: z.enum(["completed", "failed"]), rowCount: z.number().int().min(0).max(100_000_000), tableCount: z.number().int().min(0).max(EXPORT_TABLES.length), reason: z.string().trim().max(240).optional(),
})).handler(async ({ data }) => {
  noStore();
  assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
  const { DB, session, tenant } = await ownerContext();
  await writeAuditLog(DB, { tenantId: tenant.id, actorUserId: session.userId, action: data.status === "completed" ? "data.export_completed" : "data.export_failed", entityType: "tenant_data_export", entityId: data.exportId, metadata: { format: "json", rowCount: data.rowCount, tableCount: data.tableCount, reason: data.reason ?? null } });
  return { recorded: true };
});

import { useCallback, useEffect, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Archive, CheckCircle2, Clock3, Download, FileJson, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import { finishTenantDataExport, getDataRecoveryStatus, getTenantDataExportPage, startTenantDataExport } from "../lib/api/data-recovery.functions";

export const Route = createFileRoute("/data-recovery")({ component: DataRecoveryPage });
type Recovery = Awaited<ReturnType<typeof getDataRecoveryStatus>>;
type ExportStart = Awaited<ReturnType<typeof startTenantDataExport>>;

function DataRecoveryPage() {
  const navigate = useNavigate();
  const [status, setStatus] = useState<Recovery | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [progress, setProgress] = useState({ table: "", done: 0, total: 0, rows: 0 });

  const refresh = useCallback(async () => {
    setLoading(true); setError("");
    try { setStatus(await getDataRecoveryStatus()); }
    catch (cause) {
      const message = cause instanceof Error ? cause.message : "Could not load backup status.";
      setError(message);
      if (message.toLowerCase().includes("sign in")) await navigate({ to: "/login" });
    } finally { setLoading(false); }
  }, [navigate]);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void refresh(); }, [refresh]);

  async function exportData() {
    if (busy) return;
    const exportId = crypto.randomUUID();
    setBusy(true); setError(""); setNotice(""); setProgress({ table: "Preparing export", done: 0, total: status?.tableCounts.length ?? 0, rows: 0 });
    let rowsExported = 0;
    let tablesExported = 0;
    let started: ExportStart | null = null;
    try {
      started = await startTenantDataExport({ data: { exportId } });
      const data: Record<string, Record<string, unknown>[]> = {};
      const tableNames = started.tables as readonly string[];
      for (let index = 0; index < tableNames.length; index++) {
        const table = tableNames[index];
        setProgress(current => ({ ...current, table, done: index }));
        const rows: Record<string, unknown>[] = [];
        let offset = 0;
        while (true) {
          const page = await getTenantDataExportPage({ data: { exportId, table: table as never, offset, limit: 250 } });
          rows.push(...page.rows);
          offset += page.rows.length;
          rowsExported += page.rows.length;
          setProgress({ table, done: index, total: tableNames.length, rows: rowsExported });
          if (!page.hasMore) break;
        }
        data[table] = rows;
        tablesExported++;
        setProgress({ table, done: index + 1, total: tableNames.length, rows: rowsExported });
      }
      await finishTenantDataExport({ data: { exportId, status: "completed", rowCount: rowsExported, tableCount: tablesExported } });
      const archive = {
        format: "suvidha-sathi-tenant-export",
        formatVersion: 1,
        exportedAt: new Date().toISOString(),
        tenant: started.tenant,
        completeness: "All tenant-scoped tables in the export catalog; security credentials, session tokens, QR token hashes and payment gateway secrets are intentionally excluded.",
        tables: data,
      };
      const blob = new Blob([JSON.stringify(archive, null, 2)], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `suvidha-sathi-${started.tenant.slug}-export-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(anchor); anchor.click(); anchor.remove(); URL.revokeObjectURL(url);
      setNotice(`Export created: ${tablesExported} tables and ${rowsExported.toLocaleString("en-IN")} records. Store the file securely outside this device.`);
      await refresh();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Export could not be completed.";
      setError(message);
      if (started) {
        try { await finishTenantDataExport({ data: { exportId, status: "failed", rowCount: rowsExported, tableCount: tablesExported, reason: message.slice(0, 240) } }); } catch { /* preserve original export failure */ }
      }
      await refresh();
    } finally { setBusy(false); }
  }

  const dateLabel = (value: string) => new Date(value.replace(" ", "T") + (value.endsWith("Z") ? "" : "Z")).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
  const statusLabel = (action: string) => action === "data.export_completed" ? "Completed" : action === "data.export_failed" ? "Failed" : "Started";
  const statusIcon = (action: string) => action === "data.export_completed" ? <CheckCircle2 size={15}/> : action === "data.export_failed" ? <ShieldAlert size={15}/> : <Clock3 size={15}/>;

  return <main className="ss-owner-page ss-recovery-page">
    <header className="ss-owner-header"><div><Link to="/dashboard" className="ss-owner-back"><ArrowLeft size={16}/> Dashboard</Link><span className="ss-owner-eyebrow">BUSINESS DATA PROTECTION</span><h1>Backup & data recovery</h1><p>Export your business records and review recent export activity.</p></div><button type="button" onClick={() => void refresh()} disabled={loading || busy}><RefreshCw size={15}/> Refresh</button></header>
    <section className="ss-owner-main">
      {error && <div className="ss-auth-alert" role="alert">{error}</div>}
      {notice && <div className="ss-recovery-notice" role="status"><CheckCircle2 size={17}/>{notice}</div>}
      {loading && !status ? <div className="ss-owner-loading"><RefreshCw size={18}/> Checking backup availability…</div> : status && <>
        <div className="ss-recovery-status-grid">
          <article className="ss-recovery-status-card"><span><FileJson size={17}/> MANUAL DATA EXPORT</span><b className="ss-recovery-available">Available</b><p>Owner-only JSON export of tenant-scoped business records. Sensitive authentication credentials and token hashes are excluded.</p></article>
          <article className="ss-recovery-status-card"><span><Clock3 size={17}/> SCHEDULED BACKUP</span><b className="ss-recovery-unavailable">Not configured</b><p>{status.scheduledBackupReason}</p></article>
          <article className="ss-recovery-status-card"><span><Archive size={17}/> SEPARATE OFF-SITE COPY</span><b className="ss-recovery-unavailable">Not configured</b><p>A downloaded export is not an automatic off-site backup. Store copies in a separate secure location.</p></article>
        </div>
        <section className="ss-recovery-panel"><div><span className="ss-owner-eyebrow">MANUAL OWNER EXPORT</span><h2>Download business data</h2><p>{status.tenant.name} · {status.totalRows.toLocaleString("en-IN")} records across {status.tableCounts.length} tenant-scoped tables.</p></div><div className="ss-recovery-actions"><button type="button" className="ss-recovery-primary" onClick={() => void exportData()} disabled={busy}><Download size={16}/>{busy ? "Preparing export…" : "Export all business data"}</button><small>JSON · paginated in batches of 250 records · no live database changes</small></div>
          {busy && <div className="ss-recovery-progress"><div><span>{progress.table}</span><b>{progress.done}/{progress.total} tables · {progress.rows.toLocaleString("en-IN")} records</b></div><div className="ss-recovery-progress-track"><i style={{ width: `${progress.total ? progress.done / progress.total * 100 : 0}%` }}/></div></div>}
          <div className="ss-recovery-table-counts">{status.tableCounts.filter(item => item.total > 0).map(item => <span key={item.table}>{item.table.replaceAll("_", " ")} <b>{item.total.toLocaleString("en-IN")}</b></span>)}</div>
        </section>
        <section className="ss-recovery-panel"><div><span className="ss-owner-eyebrow">EXPORT AUDIT</span><h2>Recent export history</h2><p>Last 30 export events recorded against this business.</p></div>{status.history.length ? <div className="ss-recovery-history">{status.history.map(entry => <article key={entry.id}><span className="ss-recovery-history-icon">{statusIcon(entry.action)}</span><div><b>{statusLabel(entry.action)}</b><small>{dateLabel(entry.createdAt)}</small><small>{entry.metadata}</small></div></article>)}</div> : <p className="ss-recovery-empty">No export activity recorded yet.</p>}</section>
        <section className="ss-recovery-panel"><div><span className="ss-owner-eyebrow">RESTORE & RECOVERY</span><h2>Safe restore procedure</h2></div><ol className="ss-recovery-steps"><li><b>Keep multiple copies.</b> Download the JSON export and store it in a separate trusted location. Restrict access because it may contain customer and financial records.</li><li><b>Preserve the original.</b> Never edit the only backup copy. Record its export date, business name and file size.</li><li><b>Verify before recovery.</b> Confirm the JSON file parses, contains the expected tenant identity and expected tables/record counts.</li><li><b>Restore only to a controlled environment.</b> Restore requires the matching schema/migration version and a reviewed import procedure. Do not paste export data into production SQL or overwrite live records directly.</li><li><b>Reconcile critical records.</b> Verify orders, invoices, payments, refunds, stock movements, guest folios and audit history against trusted provider statements and source documents before reopening operations.</li></ol><p className="ss-recovery-warning"><ShieldCheck size={16}/> This export is a tenant data portability file, not a byte-for-byte D1 snapshot. It excludes credentials, OTPs, session tokens, QR token hashes and gateway secrets; restoring access credentials or payment integrations requires secure reconfiguration.</p></section>
      </>}
    </section>
  </main>;
}

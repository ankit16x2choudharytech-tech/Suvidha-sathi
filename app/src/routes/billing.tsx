import { useCallback, useEffect, useState, type FormEvent } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, FileText, Percent, RefreshCw, Save, ShieldCheck } from "lucide-react";
import { getOwnerBillingWorkspace, updateBillingSettings, updateMenuItemTax, updateRazorpaySettings, createRazorpayRefund, syncRazorpaySettlementRecon } from "../lib/api/billing.functions";

export const Route = createFileRoute("/billing")({ component: BillingWorkspace });
type Workspace = Awaited<ReturnType<typeof getOwnerBillingWorkspace>>;
type Settings = { enabled: boolean; defaultRateBasisPoints: string; pricesIncludeTax: boolean; tableServiceChargeEnabled:boolean; tableServiceChargeMode:"fixed"|"percentage"; tableServiceChargeValue:string; roomServiceChargeEnabled:boolean; roomServiceChargeMode:"fixed"|"percentage"; roomServiceChargeValue:string; invoicePrefix: string; legalName: string; gstin: string; address: string; stateCode: string };
type ItemDraft = { taxCategory: string; rate: string };

function BillingWorkspace() {
  const navigate = useNavigate();
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [settings, setSettings] = useState<Settings>({ enabled: false, defaultRateBasisPoints: "0", pricesIncludeTax: false, tableServiceChargeEnabled:false,tableServiceChargeMode:"fixed",tableServiceChargeValue:"0",roomServiceChargeEnabled:false,roomServiceChargeMode:"fixed",roomServiceChargeValue:"0",invoicePrefix: "INV", legalName: "", gstin: "", address: "", stateCode: "" });
  const [itemDrafts, setItemDrafts] = useState<Record<string, ItemDraft>>({});
  const [gatewayDraft, setGatewayDraft] = useState({ keyId: "", keySecret: "", webhookSecret: "", enabled: false });
  const [refundDraft, setRefundDraft] = useState({ paymentTransactionId: "", amountRupees: "", reason: "" });
  const [refundIdempotencyKey, setRefundIdempotencyKey] = useState("");
  const [settlementDate, setSettlementDate] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const data = await getOwnerBillingWorkspace();
      setWorkspace(data);
      setGatewayDraft({ keyId: data.gateway.keyId, keySecret: "", webhookSecret: "", enabled: data.gateway.enabled });
      setSettings({ enabled: data.settings.enabled, defaultRateBasisPoints: String(data.settings.defaultRateBasisPoints), pricesIncludeTax: data.settings.pricesIncludeTax, tableServiceChargeEnabled:data.settings.tableServiceCharge?.enabled??false,tableServiceChargeMode:data.settings.tableServiceCharge?.mode??"fixed",tableServiceChargeValue:String(data.settings.tableServiceCharge?.value??0),roomServiceChargeEnabled:data.settings.roomServiceCharge?.enabled??false,roomServiceChargeMode:data.settings.roomServiceCharge?.mode??"fixed",roomServiceChargeValue:String(data.settings.roomServiceCharge?.value??0), invoicePrefix: data.settings.invoicePrefix, legalName: data.settings.legalName, gstin: data.settings.gstin, address: data.settings.address, stateCode: data.settings.stateCode });
      setItemDrafts(Object.fromEntries(data.items.map(item => [item.id, { taxCategory: item.taxCategory, rate: item.taxRateBasisPoints === null ? "default" : String(item.taxRateBasisPoints) }])));
    } catch (e) {
      const message = e instanceof Error ? e.message : "Could not load billing settings.";
      if (message.toLowerCase().includes("sign in")) await navigate({ to: "/login" });
      else setError(message);
    } finally { setLoading(false); }
  }, [navigate]);

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void refresh(); }, [refresh]);

  async function run(key: string, action: () => Promise<unknown>, success: string) {
    setBusy(key); setError(""); setNotice("");
    try { await action(); setNotice(success); await refresh(); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not save billing settings."); }
    finally { setBusy(""); }
  }

  async function saveSettings(event: FormEvent) {
    event.preventDefault();
    await run("settings", () => updateBillingSettings({ data: { enabled:settings.enabled,defaultRateBasisPoints:Number(settings.defaultRateBasisPoints),pricesIncludeTax:settings.pricesIncludeTax,tableServiceCharge:{enabled:settings.tableServiceChargeEnabled,mode:settings.tableServiceChargeMode,value:settings.tableServiceChargeMode==="fixed"?Math.round(Number(settings.tableServiceChargeValue)*100):Math.round(Number(settings.tableServiceChargeValue)*100)},roomServiceCharge:{enabled:settings.roomServiceChargeEnabled,mode:settings.roomServiceChargeMode,value:Math.round(Number(settings.roomServiceChargeValue)*100)},invoicePrefix:settings.invoicePrefix,legalName:settings.legalName,gstin:settings.gstin,address:settings.address,stateCode:settings.stateCode } }), "Tax, service charges and invoice settings saved for new orders.");
  }
  async function saveGateway(event: FormEvent) {
    event.preventDefault();
    await run("gateway", () => updateRazorpaySettings({ data: gatewayDraft }), "Razorpay settings saved. Secret values are not shown again.");
  }
  async function syncSettlement(event: FormEvent) {
    event.preventDefault();
    const [year,month,day] = settlementDate.split("-").map(Number);
    await run("settlement", () => syncRazorpaySettlementRecon({ data: { year,month,day } }), "Razorpay settlement report imported and reconciled.");
  }
  async function submitRefund(event: FormEvent) {
    event.preventDefault();
    const amountPaise = Math.round(Number(refundDraft.amountRupees) * 100);
    if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) { setError("Enter a valid refund amount."); return; }
    const idempotencyKey = refundIdempotencyKey || crypto.randomUUID();
    setRefundIdempotencyKey(idempotencyKey);
    await run("refund", async () => {
      await createRazorpayRefund({ data: { paymentTransactionId: refundDraft.paymentTransactionId, amountPaise, reason: refundDraft.reason, idempotencyKey } });
      setRefundDraft({ paymentTransactionId: "", amountRupees: "", reason: "" });
      setRefundIdempotencyKey("");
    }, "Refund request sent to Razorpay. The status will update after provider confirmation.");
  }

  const money = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

  return <main className="ss-owner-page">
    <header className="ss-owner-header"><Link to="/dashboard" className="ss-auth-brand"><span className="ss-brand-mark"><FileText size={19}/></span><span>suvidha<span className="ss-brand-light">sathi</span><small>BILLING & TAX</small></span></Link><div><span className="ss-owner-secure"><ShieldCheck size={14}/> Owner-only controls</span><button type="button" onClick={() => void refresh()} disabled={loading}><RefreshCw size={15}/> Refresh</button></div></header>
    <section className="ss-owner-main ss-loyalty-main">
      <div className="ss-owner-section-head"><div><span className="ss-auth-kicker">FINANCE CONFIGURATION</span><h1>Billing & tax</h1><p>Configure tax, table service and room-service charges, invoice identity and item-level tax overrides.</p></div><Link to="/dashboard" className="ss-staff-back"><ArrowLeft size={14}/> Workspace</Link></div>
      {error && <div className="ss-auth-alert" role="alert">{error}</div>}{notice && <div className="ss-auth-notice" role="status">{notice}</div>}
      {workspace && <>
        <div className="ss-hotel-metrics ss-loyalty-metrics"><article><FileText/><span>Invoices issued</span><b>{workspace.invoiceStats.count}</b></article><article><Percent/><span>Invoice value</span><b>{money(workspace.invoiceStats.totalPaise)}</b></article><article><ShieldCheck/><span>Tax calculation</span><b>{settings.enabled ? "ON" : "OFF"}</b></article></div>
        <section className="ss-staff-invite-panel">
          <div className="ss-staff-panel-heading"><span className="ss-staff-icon"><Percent size={19}/></span><div><span className="ss-auth-kicker">BUSINESS TAX POLICY</span><h2>Tax calculation</h2><p>Rates are configurable per business and menu item. No GST rate is enabled by default. Confirm the correct classification and rate with your tax professional before issuing tax invoices.</p></div></div>
          <form className="ss-staff-invite-form ss-loyalty-form" onSubmit={saveSettings}>
            <label className="ss-loyalty-switch">Enable tax calculation<input type="checkbox" checked={settings.enabled} onChange={e => setSettings({ ...settings, enabled: e.target.checked })}/><small>{settings.enabled ? "Enabled for new orders" : "Tax is disabled for new orders"}</small></label>
            <label>Default tax rate (%)<input type="number" min="0" max="28" step="0.01" value={(Number(settings.defaultRateBasisPoints) / 100).toString()} onChange={e => setSettings({ ...settings, defaultRateBasisPoints: String(Math.round(Number(e.target.value) * 100)) })}/></label>
            <label className="ss-loyalty-switch">Menu prices include tax<input type="checkbox" checked={settings.pricesIncludeTax} onChange={e => setSettings({ ...settings, pricesIncludeTax: e.target.checked })}/><small>{settings.pricesIncludeTax ? "Tax will be extracted from listed prices" : "Tax will be added to listed prices"}</small></label>
            <div className="ss-loyalty-policy-note"><b>Table service charge</b><small>Optional charge for table QR orders. Percentage is calculated on the discounted item subtotal.</small></div>
            <label className="ss-loyalty-switch">Enable table service charge<input type="checkbox" checked={settings.tableServiceChargeEnabled} onChange={e=>setSettings({...settings,tableServiceChargeEnabled:e.target.checked})}/></label>
            <label>Charge type<select value={settings.tableServiceChargeMode} onChange={e=>setSettings({...settings,tableServiceChargeMode:e.target.value as "fixed"|"percentage",tableServiceChargeValue:"0"})}><option value="fixed">Fixed amount (₹)</option><option value="percentage">Percentage (%)</option></select></label>
            <label>Table service charge value<input type="number" min="0" max={settings.tableServiceChargeMode==="fixed"?1000000:28} step={settings.tableServiceChargeMode==="fixed"?0.01:0.01} value={settings.tableServiceChargeMode==="fixed"?(Number(settings.tableServiceChargeValue)/100).toString():(Number(settings.tableServiceChargeValue)/100).toString()} onChange={e=>setSettings({...settings,tableServiceChargeValue:String(Math.round(Number(e.target.value)*100))})}/></label>
            <div className="ss-loyalty-policy-note"><b>Room service / delivery charge</b><small>Optional charge for hotel room QR orders. It is stored separately from menu items.</small></div>
            <label className="ss-loyalty-switch">Enable room service / delivery charge<input type="checkbox" checked={settings.roomServiceChargeEnabled} onChange={e=>setSettings({...settings,roomServiceChargeEnabled:e.target.checked})}/></label>
            <label>Charge type<select value={settings.roomServiceChargeMode} onChange={e=>setSettings({...settings,roomServiceChargeMode:e.target.value as "fixed"|"percentage",roomServiceChargeValue:"0"})}><option value="fixed">Fixed amount (₹)</option><option value="percentage">Percentage (%)</option></select></label>
            <label>Room service / delivery value<input type="number" min="0" max={settings.roomServiceChargeMode==="fixed"?1000000:28} step="0.01" value={(Number(settings.roomServiceChargeValue)/100).toString()} onChange={e=>setSettings({...settings,roomServiceChargeValue:String(Math.round(Number(e.target.value)*100))})}/></label>
            <label>Invoice prefix<input required maxLength={10} pattern="[A-Za-z0-9]{1,10}" value={settings.invoicePrefix} onChange={e => setSettings({ ...settings, invoicePrefix: e.target.value.toUpperCase() })}/></label>
            <label>Legal business name<input maxLength={160} value={settings.legalName} onChange={e => setSettings({ ...settings, legalName: e.target.value })} placeholder="As registered for tax"/></label>
            <label>GSTIN<input maxLength={15} value={settings.gstin} onChange={e => setSettings({ ...settings, gstin: e.target.value.toUpperCase() })} placeholder="15-character GSTIN"/></label>
            <label>State code<input maxLength={2} pattern="[0-9]{2}" value={settings.stateCode} onChange={e => setSettings({ ...settings, stateCode: e.target.value })} placeholder="Two-digit code"/></label>
            <label>Business address<textarea rows={3} maxLength={500} value={settings.address} onChange={e => setSettings({ ...settings, address: e.target.value })} placeholder="Address printed on invoices"/></label>
            <button className="ss-auth-submit" disabled={busy === "settings"}>{busy === "settings" ? "Saving…" : "Save billing settings"}<Save size={15}/></button>
          </form>
          <p className="ss-loyalty-policy-note">Changing tax settings affects new orders only. Existing invoice snapshots are immutable and are not recalculated.</p>
        </section>
        <section className="ss-staff-invite-panel" style={{ marginTop: 22 }}>
          <div className="ss-staff-panel-heading"><span className="ss-staff-icon"><ShieldCheck size={19}/></span><div><span className="ss-auth-kicker">ONLINE PAYMENT GATEWAY</span><h2>Razorpay</h2><p>Each business connects its own Razorpay merchant account. Credentials are encrypted server-side and are never returned to the browser after saving.</p></div></div>
          <div className="ss-loyalty-policy-note">{workspace.gateway.configured ? `Configured · ${workspace.gateway.keyId.startsWith("rzp_live_") ? "Live mode" : "Test mode"} · ${workspace.gateway.enabled ? "Checkout enabled" : "Disabled"}` : "Not configured · Online checkout remains unavailable"}</div>
          <form className="ss-staff-invite-form ss-loyalty-form" onSubmit={saveGateway}>
            <label>Razorpay Key ID<input autoComplete="off" maxLength={80} value={gatewayDraft.keyId} onChange={e=>setGatewayDraft({...gatewayDraft,keyId:e.target.value.trim()})} placeholder="rzp_test_… or rzp_live_…"/></label>
            <label>Razorpay Key Secret<input type="password" autoComplete="new-password" maxLength={200} value={gatewayDraft.keySecret} onChange={e=>setGatewayDraft({...gatewayDraft,keySecret:e.target.value})} placeholder={workspace.gateway.configured ? "Leave blank to keep existing secret" : "Enter Key Secret"}/></label>
            <label>Webhook Secret<input type="password" autoComplete="new-password" maxLength={200} value={gatewayDraft.webhookSecret} onChange={e=>setGatewayDraft({...gatewayDraft,webhookSecret:e.target.value})} placeholder={workspace.gateway.configured ? "Leave blank to keep existing secret" : "Enter Webhook Secret"}/></label>
            <label className="ss-loyalty-switch">Enable online checkout<input type="checkbox" checked={gatewayDraft.enabled} onChange={e=>setGatewayDraft({...gatewayDraft,enabled:e.target.checked})}/><small>{gatewayDraft.enabled ? "Customers can select online payment" : "Online checkout is disabled"}</small></label>
            <div className="ss-loyalty-policy-note"><b>Webhook URL</b><br/>{typeof window === "undefined" ? workspace.gateway.webhookPath : `${window.location.origin}${workspace.gateway.webhookPath}`}<br/><small>In Razorpay Dashboard, configure this endpoint for <code>payment.captured</code> and <code>payment.failed</code>. Enable payment.captured, payment.failed, refund.created, refund.processed and refund.failed. Use the same Webhook Secret entered above.</small></div>
            <button className="ss-auth-submit" disabled={busy === "gateway"}>{busy === "gateway" ? "Saving…" : "Save Razorpay settings"}<Save size={15}/></button>
          </form>
          <p className="ss-loyalty-policy-note">Payment is marked paid only after a valid checkout signature and Razorpay's captured-payment API response, or a valid signed webhook. Frontend redirects alone never settle an order. Complete pending checkouts before rotating merchant keys. Never enter card details or UPI PINs here.</p>
        </section>
        <section className="ss-staff-invite-panel" style={{ marginTop: 22 }}>
          <div className="ss-staff-panel-heading"><span className="ss-staff-icon"><RefreshCw size={19}/></span><div><span className="ss-auth-kicker">PROVIDER REFUNDS</span><h2>Razorpay refunds</h2><p>Refunds are submitted to the original Razorpay payment. Pending requests reserve the refundable balance; the order ledger and loyalty reversal update only after Razorpay confirms processing.</p></div></div>
          <form className="ss-staff-invite-form ss-loyalty-form" onSubmit={submitRefund}>
            <label>Captured online payment<select required disabled={Boolean(refundIdempotencyKey) || busy === "refund"} value={refundDraft.paymentTransactionId} onChange={e => setRefundDraft({ ...refundDraft, paymentTransactionId: e.target.value })}><option value="">Select original payment</option>{workspace.gatewayPayments.filter(payment => payment.refundablePaise > 0).map(payment => <option key={payment.id} value={payment.id}>Order #{payment.orderNumber}{payment.invoiceNumber ? ` · ${payment.invoiceNumber}` : ""} · {payment.providerPaymentId} · Refundable {money(payment.refundablePaise)}</option>)}</select></label>
            <label>Refund amount (₹)<input required disabled={Boolean(refundIdempotencyKey) || busy === "refund"} inputMode="decimal" type="number" min="1.00" step="0.01" value={refundDraft.amountRupees} onChange={e => setRefundDraft({ ...refundDraft, amountRupees: e.target.value })} placeholder="Enter full or partial amount"/></label>
            <label>Reason<input required disabled={Boolean(refundIdempotencyKey) || busy === "refund"} minLength={3} maxLength={300} value={refundDraft.reason} onChange={e => setRefundDraft({ ...refundDraft, reason: e.target.value })} placeholder="Reason for refund"/></label>
            <button className="ss-auth-submit" disabled={busy === "refund" || !refundDraft.paymentTransactionId || !refundDraft.reason.trim()}>{busy === "refund" ? "Submitting…" : refundIdempotencyKey ? "Retry same provider request" : "Submit provider refund"}<RefreshCw size={15}/></button>
          </form>
          <div className="ss-hotel-list ss-loyalty-list">{workspace.gatewayRefunds.map(refund => <article key={refund.id}><div className="ss-reservation-content"><b>Order #{refund.orderNumber} · {money(refund.amountPaise)}</b><small>{refund.reason} · {refund.providerRefundId ?? "Provider reference pending"} · {new Date(refund.createdAt).toLocaleString("en-IN")}</small></div><strong>{refund.status.toUpperCase()}</strong></article>)}{workspace.gatewayRefunds.length === 0 && <div className="ss-staff-empty"><RefreshCw size={25}/><b>No gateway refunds yet</b><span>Verified Razorpay refunds will appear here.</span></div>}</div>
          <p className="ss-loyalty-policy-note">If a request times out, its amount remains reserved to prevent duplicate refunds. Check the Razorpay Dashboard before attempting another refund. Failed provider refunds release the reserved amount.</p>
        </section>
        <section className="ss-staff-invite-panel" style={{ marginTop: 22 }}>
          <div className="ss-staff-panel-heading"><span className="ss-staff-icon"><RefreshCw size={19}/></span><div><span className="ss-auth-kicker">SETTLEMENT RECONCILIATION</span><h2>Razorpay settlement reports</h2><p>Import the provider's daily settlement reconciliation report. Payments and refunds are matched against verified local ledger records; fees, tax, net credits, settlement IDs and UTRs are retained.</p></div></div>
          <form className="ss-staff-invite-form ss-loyalty-form" onSubmit={syncSettlement}>
            <label>Settlement report date<input required type="date" value={settlementDate} onChange={e=>setSettlementDate(e.target.value)}/></label>
            <button className="ss-auth-submit" disabled={busy === "settlement" || !settlementDate}>{busy === "settlement" ? "Importing report…" : "Import & reconcile report"}<RefreshCw size={15}/></button>
          </form>
          <div className="ss-hotel-list ss-loyalty-list">{workspace.settlementRuns.map(runRow=><article key={runRow.id}><div className="ss-reservation-content"><b>{runRow.reportDate} · {runRow.itemCount} transactions</b><small>{runRow.matchedCount} matched · {runRow.unmatchedCount} require review · Credits {money(runRow.creditPaise)} · Fees {money(runRow.feePaise)} · Tax {money(runRow.taxPaise)}{runRow.possiblyMore ? " · Report may be truncated (1,000-row API limit)" : ""}</small></div><strong>{runRow.status.toUpperCase()}</strong></article>)}{workspace.settlementRuns.length===0&&<div className="ss-staff-empty"><RefreshCw size={25}/><b>No settlement reports imported</b><span>Choose a report date after your merchant credentials are configured.</span></div>}</div>
          <div className="ss-hotel-list ss-loyalty-list">{workspace.settlementRows.map((row,index)=><article key={`${row.entityId}-${row.settlementId}-${index}`}><div className="ss-reservation-content"><b>{row.transactionType.toUpperCase()} · {row.orderNumber ? `Order #${row.orderNumber}` : row.entityId}</b><small>{row.settlementId ?? "No settlement ID"} · UTR {row.settlementUtr ?? "Pending"} · Fee {money(row.feePaise)} · Tax {money(row.taxPaise)}{row.onHold ? " · ON HOLD" : ""}</small></div><strong>{row.matchStatus.replaceAll("_"," ").toUpperCase()} · {money(row.creditPaise-row.debitPaise)}</strong></article>)}{workspace.settlementRows.length===0&&workspace.settlementRuns.length>0&&<div className="ss-staff-empty"><b>No rows in latest report</b><span>The selected date returned no settlement transactions.</span></div>}</div>
          <p className="ss-loyalty-policy-note">A provider report marked settled and its UTR are not independent proof of bank-statement credit. Match the UTR and net amount against the merchant's bank statement before marking bank reconciliation complete. Reports are imported per day; a report with 1,000 rows is flagged as potentially truncated.</p>
        </section>
        <section className="ss-staff-invite-panel" style={{ marginTop: 22 }}>
          <div className="ss-staff-panel-heading"><span className="ss-staff-icon"><FileText size={19}/></span><div><span className="ss-auth-kicker">TAX REPORTING</span><h2>Monthly invoice summary</h2><p>Totals are based only on immutable invoices issued by this business. This is an operational summary, not a GST return filing.</p></div></div>
          <div className="ss-hotel-list ss-loyalty-list">{workspace.taxReport.map(row => <article key={row.month}><div className="ss-reservation-content"><b>{new Date(`${row.month}-01T00:00:00`).toLocaleDateString("en-IN", { month: "long", year: "numeric" })}</b><small>{row.invoiceCount} invoices · Items {money(row.subtotalPaise)} · Discounts {money(row.discountPaise)} · Service/delivery charges {money(row.chargesPaise)} · Taxable base {money(row.taxablePaise)}</small></div><strong>Tax {money(row.taxPaise)} · Total {money(row.totalPaise)}</strong></article>)}{workspace.taxReport.length === 0 && <div className="ss-staff-empty"><FileText size={25}/><b>No tax invoices yet</b><span>Monthly tax summaries appear after new orders generate invoices.</span></div>}</div>
        </section>
        <section className="ss-staff-invite-panel" style={{ marginTop: 22 }}>
          <div className="ss-staff-panel-heading"><span className="ss-staff-icon"><FileText size={19}/></span><div><span className="ss-auth-kicker">MENU TAX CLASSIFICATION</span><h2>Item-level tax overrides</h2><p>Choose a category and optionally override the business default rate. Select “Use default” to inherit the configured business rate; set 0% for a tax-exempt item.</p></div></div>
          <div className="ss-hotel-list ss-loyalty-list">{workspace.items.map(item => {
            const draft = itemDrafts[item.id] ?? { taxCategory: item.taxCategory, rate: item.taxRateBasisPoints === null ? "default" : String(item.taxRateBasisPoints) };
            return <article key={item.id} style={{ alignItems: "center", flexWrap: "wrap" }}><div className="ss-reservation-content"><b>{item.name}</b><small>{money(item.pricePaise)} · {item.active ? "Active menu item" : "Inactive"}</small></div><label style={{ minWidth: 120 }}>Tax category<input maxLength={40} value={draft.taxCategory} onChange={e => setItemDrafts({ ...itemDrafts, [item.id]: { ...draft, taxCategory: e.target.value } })}/></label><label style={{ minWidth: 130 }}>Rate %<input type="number" min="0" max="28" step="0.01" placeholder="Default" value={draft.rate === "default" ? "" : String(Number(draft.rate) / 100)} onChange={e => setItemDrafts({ ...itemDrafts, [item.id]: { ...draft, rate: e.target.value === "" ? "default" : String(Math.round(Number(e.target.value) * 100)) } })}/></label><button className="ss-loyalty-toggle" disabled={busy === item.id || !draft.taxCategory.trim()} onClick={() => void run(item.id, () => updateMenuItemTax({ data: { itemId: item.id, taxCategory: draft.taxCategory, taxRateBasisPoints: draft.rate === "default" ? null : Number(draft.rate) } }), `Tax classification saved for ${item.name}.`)}>{busy === item.id ? "Saving…" : "Save item"}</button></article>;
          })}{workspace.items.length === 0 && <div className="ss-staff-empty"><FileText size={25}/><b>No menu items</b><span>Menu item tax classification will appear here.</span></div>}</div>
        </section>
      </>}
      {loading && !workspace && <div className="ss-owner-loading"><RefreshCw size={18}/> Loading billing workspace…</div>}
    </section>
  </main>;
}

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { CalendarCheck, CalendarDays, Activity, ArrowRight, Bell, Building2, Check, ChefHat, CirclePlus, ClipboardList, Clock3, DoorOpen, Download, MapPin, RefreshCw, ShieldCheck, QrCode, Store, Users, Package, Gift, FileText, BarChart3 } from "lucide-react";
import { assignOwnerKitchenOrder, assignOwnerServiceRequest, createTenantBranch, getGoogleReviewSettings, getOwnerOperationsOverview, getOwnerPosReport, listTenantBranches, resendInvoiceEmailForOwner, updateGoogleReviewSettings } from "../lib/api/tenant-admin.functions";
import { getOwnerProfile, logoutOwner } from "../lib/api/owner-auth.functions";
import { startVisiblePolling } from "../lib/adaptive-polling";

export const Route = createFileRoute("/dashboard")({ component: OwnerDashboard });

type Branch = {
  id: string; slug: string; name: string; phone: string | null; email: string | null; address: string;
  timezone: string; currency: string; active: number; created_at: string; updated_at: string; service_point_count: number;
};

type BusinessProfile = { id: string; slug: string; name: string; kind: string; business_type: string; currency: string };
type OperationsOverview = Awaited<ReturnType<typeof getOwnerOperationsOverview>>;
const formatMoney = (paise: number, currency: string) => new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 0 }).format(paise / 100);
const timeAgo = (value: string) => { const minutes = Math.max(0, Math.floor((Date.now() - new Date(`${value.replace(" ", "T")}Z`).getTime()) / 60000)); return minutes < 1 ? "Just now" : `${minutes} min ago`; };

function slugify(value: string) {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "branch";
}

function OwnerDashboard() {
  const navigate = useNavigate();
  const [business, setBusiness] = useState<BusinessProfile | null>(null);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [operations, setOperations] = useState<OperationsOverview | null>(null);
  const [posReport, setPosReport] = useState<Awaited<ReturnType<typeof getOwnerPosReport>> | null>(null);
  const [ownerName, setOwnerName] = useState("");
  const [assigningRequestId, setAssigningRequestId] = useState("");
  const [assigningOrderId, setAssigningOrderId] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [branchName, setBranchName] = useState("");
  const [branchAddress, setBranchAddress] = useState("");
  const [googleReviewUrls, setGoogleReviewUrls] = useState<Record<string,string>>({});
  const [googleReviewBusy, setGoogleReviewBusy] = useState(false);

  const refresh = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError("");
    try {
      const profile = await getOwnerProfile();
      if (!profile.authenticated) { await navigate({ to: "/login" }); return; }
      setBusiness(profile.business); setOwnerName(profile.user.fullName);
      const [result, overview, finance, reviewSettings] = await Promise.all([listTenantBranches(), getOwnerOperationsOverview(), getOwnerPosReport(), getGoogleReviewSettings()]);
      setBranches(result.branches);
      setOperations(overview);
      setPosReport(finance);
      setGoogleReviewUrls(Object.fromEntries(reviewSettings.branches.map(branch=>[branch.id,branch.googleReviewUrl])));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load your business workspace."); }
    finally { setLoading(false); }
  }, [navigate]);

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void refresh(); return startVisiblePolling(() => refresh(true), 2000); }, [refresh]);

  async function addBranch(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      const slug = `${slugify(branchName)}-${crypto.randomUUID().slice(0, 5)}`;
      await createTenantBranch({ data: { slug, name: branchName.trim(), address: branchAddress.trim(), timezone: "Asia/Kolkata" } });
      setBranchName(""); setBranchAddress(""); await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not create this branch."); }
    finally { setBusy(false); }
  }

  async function saveGoogleReview(event: FormEvent, branchId: string) {
    event.preventDefault(); setGoogleReviewBusy(true); setError("");
    try {
      await updateGoogleReviewSettings({ data: { branchId, googleReviewUrl:googleReviewUrls[branchId]??"" } });
      setError("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save the Google review link."); }
    finally { setGoogleReviewBusy(false); }
  }

  async function resendInvoice(orderId: string) {
    setBusy(true); setError("");
    try {
      await resendInvoiceEmailForOwner({ data: { orderId } });
      await refresh(true);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not resend invoice email."); }
    finally { setBusy(false); }
  }

  async function assignRequest(requestId: string, membershipId: string) {
    if (!membershipId) return;
    setAssigningRequestId(requestId); setError("");
    try { await assignOwnerServiceRequest({ data: { requestId, membershipId } }); await refresh(true); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not assign this guest request."); }
    finally { setAssigningRequestId(""); }
  }

  async function assignKitchenOrder(orderId: string, membershipId: string) {
    if (!membershipId) return;
    setAssigningOrderId(orderId); setError("");
    try { await assignOwnerKitchenOrder({ data: { orderId, membershipId } }); await refresh(true); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not assign this kitchen order."); }
    finally { setAssigningOrderId(""); }
  }

  async function signOut() {
    setBusy(true);
    try { await logoutOwner(); await navigate({ to: "/login" }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not sign out."); }
    finally { setBusy(false); }
  }

  return (
    <main className="ss-owner-page">
      <header className="ss-owner-header">
        <Link to="/" className="ss-auth-brand"><span className="ss-brand-mark"><Check size={21} strokeWidth={3}/></span><span>suvidha <span className="ss-brand-light">sathi</span><small>OWNER WORKSPACE</small></span></Link>
        <div><span className="ss-owner-secure"><ShieldCheck size={14}/> Secure owner session</span><button type="button" onClick={signOut} disabled={busy}><DoorOpen size={15}/> Sign out</button></div>
      </header>
      <section className="ss-owner-main">
        {loading && <div className="ss-owner-loading"><RefreshCw size={18}/> Loading your workspace…</div>}
        {!loading && business && <>
          <div className="ss-owner-welcome"><div><span className="ss-auth-kicker">BUSINESS OVERVIEW</span><h1>Good to see you, {ownerName || "Owner"}.</h1><p>Here’s the starting point for your hospitality workspace.</p></div><div className="ss-dashboard-head-actions"><Link to="/notifications" className="ss-notification-nav"><Bell size={16}/> Notifications</Link><div className="ss-owner-business-tag"><Store size={17}/><span>{business.name}<small>{business.business_type.replaceAll("_", " ").toUpperCase()}</small></span></div></div></div>
          {error && <div className="ss-auth-alert" role="alert">{error}</div>}
          <div className="ss-owner-metrics"><article><span>BUSINESS</span><b>{business.name}</b><small>Active workspace</small></article><article><span>BRANCHES</span><b>{branches.length}</b><small>Across this business</small></article><article><span>TABLES & ROOMS</span><b>{branches.reduce((sum, branch) => sum + branch.service_point_count, 0)}</b><small>Assigned to branches</small></article></div>
          {operations && <section className="ss-owner-operations"><div className="ss-owner-ops-heading"><div><span className="ss-auth-kicker">LIVE BUSINESS CONTROL</span><h2>Central operations</h2><p>One view across every active branch. Refreshes automatically every 2 seconds.</p></div><span className="ss-ops-live-label"><i/> LIVE MONITOR</span></div><div className="ss-owner-ops-metrics"><article><span><Activity size={14}/> ACTIVE ORDERS</span><b>{operations.totals.activeOrders}</b><small>Received, preparing or ready</small></article><article><span><Bell size={14}/> GUEST REQUESTS</span><b>{operations.totals.pendingRequests}</b><small>Open or being handled</small></article><article><span><ClipboardList size={14}/> ORDERS TODAY (UTC)</span><b>{operations.totals.ordersToday}</b><small>All branches combined</small></article><article><span><Users size={14}/> ACTIVE STAFF</span><b>{operations.totals.activeStaff}</b><small>Across active branches</small></article><article><span><Building2 size={14}/> ACTIVE BRANCHES</span><b>{operations.totals.activeBranches}</b><small>Currently operational</small></article><article><span><Store size={14}/> TABLES & ROOMS</span><b>{operations.totals.activePoints}</b><small>Active service points</small></article></div><div className="ss-owner-ops-branches"><div className="ss-owner-ops-subhead"><h3><Building2 size={16}/> Branch performance</h3><small>{operations.totals.activeBranches} active branches</small></div><div className="ss-owner-ops-branch-list">{operations.branches.map((branch) => <article key={branch.id} className={branch.active ? "" : "is-inactive"}><div className="ss-owner-ops-branch-name"><b>{branch.name}</b><span>{branch.active ? "ACTIVE" : "INACTIVE"}</span></div><div><b>{branch.activeOrders}</b><small>Active orders</small></div><div><b>{branch.pendingRequests}</b><small>Guest requests</small></div><div><b>{branch.activeStaff}</b><small>Staff</small></div><div><b>{branch.activePoints}</b><small>Tables / rooms</small></div></article>)}</div></div><div className="ss-owner-ops-work"><section><div className="ss-owner-ops-subhead"><h3><ChefHat size={16}/> Kitchen monitor</h3><small>{operations.orders.length} active orders</small></div><div className="ss-owner-ops-feed">{operations.orders.map((order) => <article key={order.id}><div className="ss-owner-ops-feed-top"><b>#{order.orderNumber} · {order.branchName}</b><span className={`ss-ops-status status-${order.status}`}>{order.status}</span></div><p>{order.servicePoint} · {order.pointType} · {timeAgo(order.createdAt)}</p><div className="ss-owner-ops-order-items">{order.items.map((item, index) => <span key={`${order.id}-${index}`}>{item.quantity}× {item.name}</span>)}</div><small>{formatMoney(order.totalPaise, order.currency)} · {order.paymentStatus}</small>{order.paymentStatus==="paid"&&<div className="ss-owner-invoice-status"><span>Invoice {order.invoiceNumber ?? "pending"}</span><small>Email: {(order.invoiceEmailStatus ?? "pending").toUpperCase()}{order.invoiceEmailSentAt ? ` · Sent ${timeAgo(order.invoiceEmailSentAt)}` : ""}</small>{order.invoiceNumber&&<button type="button" disabled={busy} onClick={()=>void resendInvoice(order.id)}>Resend invoice</button>}</div>}<label className="ss-owner-ops-assign">Kitchen assignment<select value={order.assignedToMembershipId ?? ""} disabled={assigningOrderId === order.id || order.status === "ready" || !operations.assignableKitchenStaff.some((staff) => staff.branchId === order.branchId)} onChange={(event) => void assignKitchenOrder(order.id, event.target.value)}><option value="">{operations.assignableKitchenStaff.some((staff) => staff.branchId === order.branchId) ? "Choose kitchen staff…" : "No eligible kitchen staff"}</option>{operations.assignableKitchenStaff.filter((staff) => staff.branchId === order.branchId).map((staff) => <option key={staff.membershipId} value={staff.membershipId}>{staff.fullName}</option>)}</select>{assigningOrderId === order.id && <small>Saving assignment…</small>}</label>{order.assignedToName && <small>Assigned to: {order.assignedToName}</small>}</article>)}{operations.orders.length === 0 && <div className="ss-owner-ops-empty">No active orders across your branches.</div>}</div></section><section><div className="ss-owner-ops-subhead"><h3><Bell size={16}/> Waiter & service desk</h3><small>{operations.requests.length} active requests</small></div><div className="ss-owner-ops-feed">{operations.requests.map((request) => <article key={request.id}><div className="ss-owner-ops-feed-top"><b>{request.branchName} · {request.servicePoint}</b><span className={`ss-ops-status status-${request.status}`}>{request.status.replaceAll("_", " ")}</span></div><p>{request.requestType.replaceAll("_", " ")} · {timeAgo(request.createdAt)}</p>{request.note && <small>{request.note}</small>}<label className="ss-owner-ops-assign">Assign to<select value={request.assignedToMembershipId ?? ""} disabled={assigningRequestId === request.id || !operations.assignableStaff.some((staff) => staff.branchId === request.branchId)} onChange={(event) => void assignRequest(request.id, event.target.value)}><option value="">{operations.assignableStaff.some((staff) => staff.branchId === request.branchId) ? "Choose branch staff…" : "No eligible staff"}</option>{operations.assignableStaff.filter((staff) => staff.branchId === request.branchId).map((staff) => <option key={staff.membershipId} value={staff.membershipId}>{staff.fullName} · {staff.roleName}</option>)}</select>{assigningRequestId === request.id && <small>Saving assignment…</small>}</label>{request.assignedToName && <small>Currently assigned: {request.assignedToName}</small>}</article>)}{operations.requests.length === 0 && <div className="ss-owner-ops-empty">No pending guest requests.</div>}</div></section></div></section>}
          {posReport && <section className="ss-owner-finance"><div className="ss-owner-ops-heading"><div><span className="ss-auth-kicker">FINANCE & COLLECTIONS</span><h2>POS financial overview</h2><p>Last {posReport.periodDays} days · Branch currencies are reported separately. Online totals reflect orders already marked paid by the existing checkout flow.</p></div></div><div className="ss-owner-finance-list">{posReport.rows.map((row) => <article key={`${row.branchId}-${row.paymentMethod}`}><div className="ss-owner-finance-title"><b>{row.branchName}</b><span>{row.paymentMethod === "pay_at_counter" ? "Cash / counter" : row.paymentMethod === "online" ? "Online" : "Room charge"}</span></div><div><small>Orders</small><b>{row.orderCount}</b></div><div><small>Net bill value</small><b>{formatMoney(row.netPaise, row.currency)}</b></div><div><small>Collected</small><b>{formatMoney(row.collectedPaise, row.currency)}</b></div><div><small>Outstanding</small><b>{formatMoney(row.outstandingPaise, row.currency)}</b></div><div><small>Discounts</small><b>{formatMoney(row.discountPaise, row.currency)}</b></div></article>)}{posReport.rows.length === 0 && <div className="ss-owner-ops-empty">No bill activity recorded in the last 30 days.</div>}</div><p className="ss-owner-finance-note">Cash/counter collections are calculated from the cash payment and refund ledger. Online and room-charge collections are based on order payment status; this report does not represent gateway settlement or bank reconciliation.</p></section>}
          <div className="ss-owner-section-head"><div><span className="ss-auth-kicker">YOUR LOCATIONS</span><h2>Branch management</h2><p>Start with your main location. Add more branches whenever you need them.</p></div><div className="ss-owner-section-actions"><Link to="/staff/menu"><ChefHat size={14}/> Menu items</Link><Link to="/staff/inventory"><Package size={14}/> Inventory</Link><Link to="/staff-management"><Users size={14}/> Manage staff</Link><Link to="/staff/hr"><CalendarDays size={14}/> Staff HR</Link><Link to="/staff/reservations"><CalendarCheck size={14}/> Restaurant reservations</Link><Link to="/loyalty"><Gift size={14}/> Loyalty & offers</Link><Link to="/billing"><FileText size={14}/> Billing & tax</Link><Link to="/analytics"><BarChart3 size={14}/> Analytics</Link><Link to="/subscription"><ShieldCheck size={14}/> Plan & subscription</Link><Link to="/qr-management"><QrCode size={14}/> QR security</Link><Link to="/data-recovery"><Download size={14}/> Data & backups</Link><button type="button" onClick={() => void refresh()} disabled={loading}><RefreshCw size={14}/> Refresh</button></div></div>
          <div className="ss-owner-branch-grid">{branches.map((branch) => <article className="ss-owner-branch" key={branch.id}><div className="ss-owner-branch-top"><span><Building2 size={17}/></span><small className={branch.active ? "is-active" : "is-inactive"}>{branch.active ? "ACTIVE" : "INACTIVE"}</small></div><h3>{branch.name}</h3><p><MapPin size={13}/>{branch.address || "Address not added yet"}</p><div className="ss-owner-branch-meta"><span>{branch.service_point_count} tables / rooms</span><span>{branch.currency}</span></div></article>)}</div>
          <section className="ss-owner-add ss-owner-review-settings"><div><span className="ss-auth-kicker">CUSTOMER REVIEWS</span><h2>Google review links</h2><p>Configure the correct Google review link for each branch. Customers will open it from the QR ordering page.</p></div><div className="ss-owner-review-forms">{branches.map(branch=><form key={branch.id} onSubmit={event=>void saveGoogleReview(event,branch.id)}><label>{branch.name}<input type="url" value={googleReviewUrls[branch.id]??""} onChange={event=>setGoogleReviewUrls(current=>({...current,[branch.id]:event.target.value}))} placeholder="https://g.page/r/.../review" maxLength={500}/></label><button type="submit" disabled={googleReviewBusy}>{googleReviewBusy?"Saving…":"Save link"}<ArrowRight size={16}/></button></form>)}</div></section>
          <section className="ss-owner-add"><div><span className="ss-auth-kicker">GROW YOUR BUSINESS</span><h2>Add another branch</h2><p>Each branch can have its own address, staff, tables or rooms and operating setup.</p></div><form onSubmit={addBranch}><label>Branch name<input value={branchName} onChange={(event) => setBranchName(event.target.value)} placeholder="e.g. Connaught Place" minLength={2} maxLength={100} required/></label><label>Address<input value={branchAddress} onChange={(event) => setBranchAddress(event.target.value)} placeholder="Street, city, PIN code" maxLength={500}/></label><button type="submit" disabled={busy || !branchName.trim()}>{busy ? "Creating…" : "Create branch"}<CirclePlus size={16}/></button></form></section>
          <div className="ss-owner-next"><ShieldCheck size={17}/><span><b>Next setup steps</b><small>Use Central operations to monitor every active branch, monitor kitchen orders, assign kitchen staff and route guest requests to the right branch team.</small></span><ArrowRight size={16}/></div>
        </>}
      </section>
    </main>
  );
}

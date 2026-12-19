import { useCallback, useEffect, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Check, ChefHat, Clock3, RefreshCw, Utensils, Bell, CheckCircle2 } from "lucide-react";
import { getStaffProfile } from "../lib/api/staff.functions";
import { advanceKitchenOrder, getOperationsBoard, updateWaiterRequest } from "../lib/api/operations.functions";
import { startVisiblePolling } from "../lib/adaptive-polling";

export const Route = createFileRoute("/staff/operations")({ component: OperationsBoard });
type Board = Awaited<ReturnType<typeof getOperationsBoard>>;
const money = (paise: number) => `₹${(paise / 100).toFixed(2)}`;
function elapsed(value: string) { const minutes = Math.max(0, Math.floor((Date.now() - new Date(`${value.replace(" ", "T")}Z`).getTime()) / 60000)); return minutes < 1 ? "Just now" : `${minutes} min ago`; }
function OperationsBoard() {
  const navigate = useNavigate();
  const [board, setBoard] = useState<Board | null>(null);
  const [tab, setTab] = useState<"orders" | "requests">("orders");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const refresh = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const profile = await getStaffProfile();
      if (!profile.authenticated) { await navigate({ to: "/staff-login" }); return; }
      if (!profile.permissions.includes("orders.read") && profile.permissions.includes("service.read")) setTab("requests");
      const nextBoard = await getOperationsBoard();
      if (!nextBoard.canReadOrders && nextBoard.canReadService) setTab("requests");
      setBoard(nextBoard); setError("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load operations."); }
    finally { setLoading(false); }
  }, [navigate]);
  useEffect(() => { window.setTimeout(() => void refresh(), 0); return startVisiblePolling(() => refresh(true), 15000); }, [refresh]);
  async function changeOrder(id: string, status: "preparing" | "ready" | "served") {
    setBusy(id); setError(""); try { await advanceKitchenOrder({ data: { orderId: id, nextStatus: status } }); await refresh(true); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update order."); } finally { setBusy(""); }
  }
  async function changeRequest(id: string, status: "in_progress" | "completed") {
    setBusy(id); setError(""); try { await updateWaiterRequest({ data: { requestId: id, status } }); await refresh(true); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update request."); } finally { setBusy(""); }
  }
  return <main className="ss-owner-page"><header className="ss-owner-header"><Link to="/staff" className="ss-auth-brand"><span className="ss-brand-mark"><Check size={21} strokeWidth={3}/></span><span>suvidha<span className="ss-brand-light">sathi</span><small>LIVE OPERATIONS</small></span></Link><div><span className="ss-owner-secure"><span className="ss-ops-live-dot"/> Adaptive refresh · 15 sec</span><button type="button" onClick={() => void refresh()} disabled={loading}><RefreshCw size={15}/> Refresh</button></div></header><section className="ss-owner-main ss-staff-main"><div className="ss-owner-section-head"><div><span className="ss-auth-kicker">BRANCH OPERATIONS</span><h2>Live work board</h2><p>Incoming kitchen orders and guest service requests for your assigned branch.</p></div><Link to="/staff" className="ss-staff-back"><ArrowLeft size={14}/> Workspace</Link></div>{error && <div className="ss-auth-alert" role="alert">{error}</div>}<div className="ss-ops-tabs">{board?.canReadOrders && <button className={tab === "orders" ? "active" : ""} onClick={() => setTab("orders")}><ChefHat size={16}/> Kitchen orders <span>{board.orders.length}</span></button>}{board?.canReadService && <button className={tab === "requests" ? "active" : ""} onClick={() => setTab("requests")}><Bell size={16}/> Service requests <span>{board.requests.length}</span></button>}</div>{loading && !board && <div className="ss-owner-loading"><RefreshCw size={18}/> Loading live queue…</div>}{board && tab === "orders" && <div className="ss-ops-grid">{board.orders.map((order) => <article className="ss-ops-card" key={order.id}><div className="ss-ops-card-head"><div><span className="ss-auth-kicker">ORDER #{order.orderNumber}</span><h3>{order.servicePoint}</h3></div><span className={`ss-ops-status status-${order.status}`}>{order.status.replaceAll("_", " ")}</span></div><div className="ss-ops-meta"><span><Clock3 size={13}/>{elapsed(order.createdAt)}</span><span>{order.pointType}</span><b>{money(order.totalPaise)}</b></div><ul>{order.items.map((item, i) => <li key={`${order.id}-${i}`}><b>{item.quantity}×</b><span>{item.name}</span></li>)}</ul>{order.notes && <p className="ss-ops-note">Note: {order.notes}</p>}{order.assignedToName && <p className="ss-ops-assignee">Assigned to {order.assignedToName}</p>}{((order.status !== "ready" && board.canManageOrders) || (order.status === "ready" && board.canServeOrders)) && <button className="ss-auth-submit" disabled={busy === order.id} onClick={() => void changeOrder(order.id, order.status === "received" ? "preparing" : order.status === "preparing" ? "ready" : "served")}>{busy === order.id ? "Updating…" : order.status === "received" ? "Accept & prepare" : order.status === "preparing" ? "Mark ready" : "Mark served"}<CheckCircle2 size={15}/></button>}</article>)}{board.orders.length === 0 && <div className="ss-staff-empty"><ChefHat size={25}/><b>No active kitchen orders</b><span>New QR orders will appear here automatically.</span></div>}</div>}{board && tab === "requests" && <div className="ss-ops-grid">{board.requests.map((request) => <article className="ss-ops-card" key={request.id}><div className="ss-ops-card-head"><div><span className="ss-auth-kicker">GUEST REQUEST</span><h3>{request.servicePoint}</h3></div><span className={`ss-ops-status status-${request.status}`}>{request.status.replaceAll("_", " ")}</span></div><div className="ss-ops-request-type"><Utensils size={15}/>{request.requestType.replaceAll("_", " ")}</div><div className="ss-ops-meta"><span><Clock3 size={13}/>{elapsed(request.createdAt)}</span><span>{request.pointType}</span></div>{request.note && <p className="ss-ops-note">{request.note}</p>}{request.assignedToName && <p className="ss-ops-assignee">Assigned to {request.assignedToName}</p>}{board.canManageService && <button className="ss-auth-submit" disabled={busy === request.id} onClick={() => void changeRequest(request.id, request.status === "open" ? "in_progress" : "completed")}>{busy === request.id ? "Updating…" : request.status === "open" ? "Take request" : "Mark completed"}<CheckCircle2 size={15}/></button>}</article>)}{board.requests.length === 0 && <div className="ss-staff-empty"><Bell size={25}/><b>No pending guest requests</b><span>Waiter calls and service requests will appear here.</span></div>}</div>}</section></main>;
}

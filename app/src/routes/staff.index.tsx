import { useCallback, useEffect, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowRight, Bell, Check, ClipboardList, DoorOpen, Hotel, LockKeyhole, Sparkles, RefreshCw, ShieldCheck, Utensils, Users, AlertCircle, Package, CalendarDays, CalendarCheck } from "lucide-react";
import { getStaffProfile, logoutStaff } from "../lib/api/staff.functions";

export const Route = createFileRoute("/staff/")({ component: StaffWorkspace });
type StaffProfile = {
  user: { id: string; email: string; fullName: string };
  business: { name: string; business_type: string };
  branch: { id: string | null; name: string } | null;
  role: { key: string; name: string };
  permissions: string[];
};
const roleCopy: Record<string, { title: string; description: string }> = {
  branch_manager: { title: "Your branch, in sync.", description: "Coordinate your assigned branch and the team working there." },
  restaurant_manager: { title: "Restaurant operations.", description: "Your workspace is scoped to restaurant operations and team responsibilities." },
  hotel_manager: { title: "Hotel operations.", description: "Your workspace is scoped to guest services and hotel operations." },
  kitchen: { title: "Kitchen workspace.", description: "Your role is focused on kitchen operations and order preparation." },
  waiter: { title: "Guest service workspace.", description: "Your role is focused on guest requests and table service." },
  cashier: { title: "Cashier workspace.", description: "Your role is focused on order handling and billing permissions." },
  reception: { title: "Front desk workspace.", description: "Your role is focused on reception and guest operations." },
  housekeeping: { title: "Housekeeping workspace.", description: "Your role is focused on room readiness and guest service requests." },
  laundry: { title: "Laundry workspace.", description: "Your role is focused on laundry service operations." },
  maintenance: { title: "Maintenance workspace.", description: "Your role is focused on maintenance requests and service operations." },
};
const permissionLabels: Record<string, string> = {
  "orders.read": "View orders", "orders.manage": "Update orders", "service.read": "View service requests",
  "service.manage": "Manage service requests", "menu.read": "View menu", "menu.manage": "Manage menu",
  "reports.read": "View reports", "staff.read": "View staff", "staff.manage": "Manage staff",
  "branch.read": "View branch", "branch.manage": "Manage branch", "payments.read": "View POS & payment history", "payments.manage": "Collect cash & manage shifts", "hotel.read": "View hotel rooms and guest stays", "hotel.manage": "Manage rooms, reservations and check-in/out",
};
function StaffWorkspace() {
  const navigate = useNavigate();
  const [profile, setProfile] = useState<StaffProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    setLoading(true); setError("");
    try { const result = await getStaffProfile(); if (!result.authenticated) { await navigate({ to: "/staff-login" }); return; } setProfile(result); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load your staff workspace."); }
    finally { setLoading(false); }
  }, [navigate]);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void refresh(); }, [refresh]);
  async function signOut() { setBusy(true); try { await logoutStaff(); await navigate({ to: "/staff-login" }); } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not sign out."); } finally { setBusy(false); } }
  const copy = profile ? roleCopy[profile.role.key] ?? { title: "Your team workspace.", description: "Your business administrator has assigned your access." } : null;
  const permissions = profile?.permissions.filter((permission) => permissionLabels[permission]) ?? [];
  return <main className="ss-owner-page"><header className="ss-owner-header"><Link to="/" className="ss-auth-brand"><span className="ss-brand-mark"><Check size={21} strokeWidth={3}/></span><span>suvidha<span className="ss-brand-light">sathi</span><small>STAFF WORKSPACE</small></span></Link><div><span className="ss-owner-secure"><ShieldCheck size={14}/> Role-based access</span><button type="button" disabled={busy} onClick={signOut}><DoorOpen size={15}/> Sign out</button></div></header><section className="ss-owner-main ss-staff-main">{loading && <div className="ss-owner-loading"><RefreshCw size={18}/> Loading your workspace…</div>}{error && <div className="ss-auth-alert" role="alert">{error}</div>}{profile && <><div className="ss-owner-welcome"><div><span className="ss-auth-kicker">{profile.role.name.toUpperCase()} WORKSPACE</span><h1>{copy?.title}</h1><p>{copy?.description}</p></div><div className="ss-dashboard-head-actions"><Link to="/notifications" className="ss-notification-nav"><Bell size={16}/> Notifications</Link><div className="ss-owner-business-tag"><ShieldCheck size={17}/><span>{profile.business.name}<small>{profile.branch?.name ?? "ALL BRANCHES"}</small></span></div></div></div><div className="ss-staff-profile-card"><div className="ss-staff-avatar is-large">{profile.user.fullName.slice(0, 1).toUpperCase()}</div><div><b>{profile.user.fullName}</b><span>{profile.user.email}</span><small>{profile.role.name} · {profile.branch?.name ?? "All branches"}</small></div><span className="ss-staff-status is-active"><i/> ACTIVE</span></div><section className="ss-staff-directory"><div className="ss-owner-section-head"><div><span className="ss-auth-kicker">YOUR ACCESS</span><h2>Assigned permissions</h2><p>These capabilities come from your role and current membership.</p></div><span className="ss-staff-permission-count"><LockKeyhole size={14}/>{permissions.length} permissions</span></div><div className="ss-staff-permission-grid">{permissions.map((permission) => <article key={permission}><span><Check size={15}/></span><b>{permissionLabels[permission]}</b><small>{permission}</small></article>)}</div></section>  <div className="ss-staff-next"><div className="ss-staff-icon"><ClipboardList size={19}/></div><div><b>Live branch operations</b><p>Open your authorized kitchen order queue and guest service requests. The board refreshes automatically and every update is checked against your branch permissions.</p></div><ArrowRight size={17}/></div>{(profile.permissions.includes("orders.read") || profile.permissions.includes("service.read")) && <Link to="/staff/operations" className="ss-ops-open"><ClipboardList size={17}/> Open live operations board <ArrowRight size={15}/></Link>}{profile.permissions.includes("menu.manage") && <Link to="/staff/menu" className="ss-ops-open"><Utensils size={17}/> Add & update menu items <ArrowRight size={15}/></Link>}{profile.permissions.includes("payments.read") && <Link to="/staff/pos" className="ss-ops-open"><ClipboardList size={17}/> Open cashier & POS <ArrowRight size={15}/></Link>}{profile.permissions.includes("hotel.read") && <Link to="/staff/hotel" className="ss-ops-open"><Hotel size={17}/> Open hotel front desk <ArrowRight size={15}/></Link>}{profile.permissions.includes("service.read") && ["housekeeping","laundry","maintenance","hotel_manager","branch_manager","owner"].includes(profile.role.key) && <Link to="/staff/departments" className="ss-ops-open"><Sparkles size={17}/> Open department workboard <ArrowRight size={15}/></Link>}{profile.permissions.includes("complaints.read") && <Link to="/staff/complaints" className="ss-ops-open"><AlertCircle size={17}/> Open complaint desk <ArrowRight size={15}/></Link>}{profile.permissions.includes("inventory.read") && <Link to="/staff/inventory" className="ss-ops-open"><Package size={17}/> Open inventory & wastage <ArrowRight size={15}/></Link>}{profile.permissions.includes("hr.attendance") && <Link to="/staff/hr" className="ss-ops-open"><CalendarDays size={17}/> Open staff HR & shift handover <ArrowRight size={15}/></Link>}{(profile.permissions.includes("reservations.read")||profile.permissions.includes("waitlist.read")) && <Link to="/staff/reservations" className="ss-ops-open"><CalendarCheck size={17}/> Open restaurant reservations & waitlist <ArrowRight size={15}/></Link>}<div className="ss-staff-shortcuts">{profile.permissions.includes("staff.manage") && <Link to="/staff-management" className="ss-staff-shortcut"><Users size={17}/> Manage assigned team</Link>}<Link to="/" className="ss-staff-shortcut"><Utensils size={17}/> Public business website</Link><Link to="/staff-login" className="ss-staff-shortcut"><Hotel size={17}/> Switch staff account</Link></div></>}</section></main>;
}

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Building2, Check, Clock3, Mail, RefreshCw, ShieldCheck, UserPlus, Users, XCircle } from "lucide-react";
import { getOwnerProfile } from "../lib/api/owner-auth.functions";
import { listTenantBranches } from "../lib/api/tenant-admin.functions";
import { getStaffProfile, inviteTenantStaff, listTenantStaff, resendStaffInvitation, updateTenantStaffStatus } from "../lib/api/staff.functions";

export const Route = createFileRoute("/staff-management")({ component: StaffManagement });

type Branch = { id: string; name: string; active: number };
type StaffMember = {
  membershipId: string; userId: string; email: string; fullName: string; membershipStatus: string;
  branchId: string | null; branchName: string | null; roleKey: string; roleName: string;
  employeeCode: string | null; phone: string | null; department: string; jobTitle: string;
  employmentStatus: string | null; invitedAt: string; joinedAt: string | null;
};
const roles = [
  ["branch_manager", "Branch Manager"], ["restaurant_manager", "Restaurant Manager"], ["hotel_manager", "Hotel Manager"],
  ["kitchen", "Kitchen"], ["waiter", "Waiter"], ["cashier", "Cashier"], ["reception", "Reception"],
  ["housekeeping", "Housekeeping"], ["laundry", "Laundry"], ["maintenance", "Maintenance"],
] as const;

function StaffManagement() {
  const navigate = useNavigate();
  const [branches, setBranches] = useState<Branch[]>([]);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [businessName, setBusinessName] = useState("");
  const [canAssignManagerRoles, setCanAssignManagerRoles] = useState(true);
  const [managementLabel, setManagementLabel] = useState("Owner access");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [branchId, setBranchId] = useState("");
  const [roleKey, setRoleKey] = useState("waiter");
  const [phone, setPhone] = useState("");
  const [employeeCode, setEmployeeCode] = useState("");
  const [department, setDepartment] = useState("operations");
  const [jobTitle, setJobTitle] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refresh = useCallback(async () => {
    try {
      const profile = await getOwnerProfile();
      let availableBranches: Branch[];
      if (profile.authenticated) {
        setManagementLabel("Owner access");
        setCanAssignManagerRoles(true);
        setBusinessName(profile.business.name);
        const branchResult = await listTenantBranches();
        availableBranches = branchResult.branches.filter((branch) => branch.active === 1);
      } else {
        const staffProfile = await getStaffProfile();
        if (!staffProfile.authenticated || !staffProfile.permissions.includes("staff.manage") || !staffProfile.branch) {
          await navigate({ to: "/staff-login" }); return;
        }
        setManagementLabel("Assigned branch access");
        setCanAssignManagerRoles(false);
        setBusinessName(staffProfile.business.name);
        availableBranches = [{ id: staffProfile.branch.id ?? "", name: staffProfile.branch.name, active: 1 }].filter((branch) => branch.id);
      }
      const staffResult = await listTenantStaff();
      setBranches(availableBranches);
      setStaff(staffResult.staff);
      setBranchId((current) => availableBranches.some((branch) => branch.id === current) ? current : availableBranches[0]?.id ?? "");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load staff management."); }
    finally { setLoading(false); }
  }, [navigate]);
  useEffect(() => { void Promise.resolve().then(refresh); }, [refresh]);

  async function invite(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(""); setNotice("");
    try {
      const result = await inviteTenantStaff({ data: { fullName, email, branchId, roleKey: roleKey as typeof roles[number][0], phone, employeeCode, department, jobTitle } });
      setNotice(`Invitation sent to ${result.email} for ${result.branchName} (${result.roleName}).`);
      setFullName(""); setEmail(""); setPhone(""); setEmployeeCode(""); setJobTitle("");
      await refresh();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Could not send this invitation.";
      await refresh(); setError(message);
    }
    finally { setBusy(false); }
  }

  async function resend(member: StaffMember) {
    setBusy(true); setError(""); setNotice("");
    try { await resendStaffInvitation({ data: { membershipId: member.membershipId } }); setNotice(`A new invitation was sent to ${member.email}.`); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not resend this invitation."); }
    finally { setBusy(false); }
  }

  async function changeStatus(member: StaffMember, status: "active" | "suspended" | "revoked") {
    const action = member.membershipStatus === "invited" && status === "revoked" ? "cancel this invitation for" : status === "revoked" ? "revoke" : status === "suspended" ? "suspend" : "reactivate";
    if (!window.confirm(`Are you sure you want to ${action} ${member.fullName || member.email}?`)) return;
    setBusy(true); setError(""); setNotice("");
    try { await updateTenantStaffStatus({ data: { membershipId: member.membershipId, status } }); setNotice(`${member.fullName || member.email} was ${status === "active" ? "reactivated" : status}.`); await refresh(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update this staff member."); }
    finally { setBusy(false); }
  }

  return (
    <main className="ss-owner-page">
      <header className="ss-owner-header">
        <Link to="/dashboard" className="ss-auth-brand"><span className="ss-brand-mark"><Check size={21} strokeWidth={3}/></span><span>suvidha<span className="ss-brand-light">sathi</span><small>STAFF MANAGEMENT</small></span></Link>
        <div><span className="ss-owner-secure"><ShieldCheck size={14}/> {managementLabel}</span><Link to="/dashboard" className="ss-staff-back"><ArrowLeft size={15}/> Dashboard</Link></div>
      </header>
      <section className="ss-owner-main ss-staff-main">
        <div className="ss-owner-welcome"><div><span className="ss-auth-kicker">TEAM & PERMISSIONS</span><h1>Build your team.</h1><p>Invite staff to the right branch and give each person only the access their role needs.</p></div><div className="ss-owner-business-tag"><Building2 size={17}/><span>{businessName || "Your business"}<small>STAFF DIRECTORY</small></span></div></div>
        {error && <div className="ss-auth-alert" role="alert">{error}</div>}
        {notice && <div className="ss-auth-notice" role="status">{notice}</div>}
        <section className="ss-staff-invite-panel">
          <div className="ss-staff-panel-heading"><span className="ss-staff-icon"><UserPlus size={19}/></span><div><span className="ss-auth-kicker">NEW TEAM MEMBER</span><h2>Send an invitation</h2><p>The invitee verifies their email and activates their account before getting access.</p></div></div>
          <form className="ss-staff-invite-form" onSubmit={invite}>
            <label>Full name<input value={fullName} onChange={(event) => setFullName(event.target.value)} minLength={2} maxLength={100} placeholder="Staff member name" required/></label>
            <label>Email address<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} maxLength={254} placeholder="person@example.com" required/></label>
            <label>Branch<select value={branchId} onChange={(event) => setBranchId(event.target.value)} required><option value="">Choose branch</option>{branches.map((branch) => <option value={branch.id} key={branch.id}>{branch.name}</option>)}</select></label>
            <label>Role<select value={roleKey} onChange={(event) => setRoleKey(event.target.value)}>{roles.filter(([key]) => canAssignManagerRoles || !["branch_manager", "restaurant_manager", "hotel_manager"].includes(key)).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></label>
            <label>Phone number<input value={phone} onChange={(event) => setPhone(event.target.value)} maxLength={24} placeholder="Optional"/></label>
            <label>Employee ID<input value={employeeCode} onChange={(event) => setEmployeeCode(event.target.value)} maxLength={32} placeholder="Optional"/></label>
            <label>Department<input value={department} onChange={(event) => setDepartment(event.target.value)} maxLength={60} placeholder="e.g. Operations"/></label>
            <label>Job title<input value={jobTitle} onChange={(event) => setJobTitle(event.target.value)} maxLength={80} placeholder="Optional"/></label>
            <button className="ss-auth-submit" type="submit" disabled={busy || !branchId}>{busy ? "Sending invitation…" : "Send staff invitation"}<Mail size={16}/></button>
          </form>
          <p className="ss-staff-invite-note">Invitation codes expire after 24 hours. Staff accounts use their own password and branch-bound session.</p>
        </section>
        <section className="ss-staff-directory">
          <div className="ss-owner-section-head"><div><span className="ss-auth-kicker">PEOPLE & ACCESS</span><h2>Staff directory</h2><p>{staff.length} staff membership{staff.length === 1 ? "" : "s"} across your branches.</p></div><button type="button" onClick={() => void refresh()} disabled={loading || busy}><RefreshCw size={14}/> Refresh</button></div>
          {loading ? <div className="ss-owner-loading"><RefreshCw size={18}/> Loading staff…</div> : staff.length === 0 ? <div className="ss-staff-empty"><Users size={24}/><b>No staff invited yet</b><span>Send your first invitation using the form above.</span></div> : <div className="ss-staff-list">{staff.map((member) => <article className="ss-staff-row" key={member.membershipId}>
            <div className="ss-staff-avatar">{(member.fullName || member.email).slice(0, 1).toUpperCase()}</div>
            <div className="ss-staff-person"><b>{member.fullName || "Invited staff"}</b><span>{member.email}</span><small>{member.roleName} · {member.branchName || "All branches"}{member.employeeCode ? ` · ID ${member.employeeCode}` : ""}</small></div>
            <span className={`ss-staff-status is-${member.membershipStatus}`}><i/>{member.membershipStatus}</span>
            <div className="ss-staff-actions">
              {member.membershipStatus === "invited" && <><button type="button" disabled={busy} onClick={() => void resend(member)}><Mail size={14}/> Resend</button><button className="is-danger" type="button" disabled={busy} onClick={() => void changeStatus(member, "revoked")}><XCircle size={14}/> Cancel invite</button></>}
              {member.membershipStatus === "active" && <button type="button" disabled={busy} onClick={() => void changeStatus(member, "suspended")}><Clock3 size={14}/> Suspend</button>}
              {member.membershipStatus === "suspended" && <button type="button" disabled={busy} onClick={() => void changeStatus(member, "active")}><Check size={14}/> Reactivate</button>}
              {(member.membershipStatus === "active" || member.membershipStatus === "suspended") && <button className="is-danger" type="button" disabled={busy} onClick={() => void changeStatus(member, "revoked")}><XCircle size={14}/> Revoke</button>}
            </div>
          </article>)}</div>}
        </section>
      </section>
    </main>
  );
}

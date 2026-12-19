import { useState, type FormEvent } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, Check, LockKeyhole, ShieldCheck, Store } from "lucide-react";
import { loginStaff } from "../lib/api/staff.functions";

export const Route = createFileRoute("/staff-login")({ component: StaffLogin });
type Membership = { membershipId: string; tenantId: string; businessName: string; branchId: string | null; branchName: string | null; roleKey: string; roleName: string };

function StaffLogin() {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function signIn(event?: FormEvent, membershipId?: string) {
    event?.preventDefault(); setBusy(true); setError("");
    try {
      const result = await loginStaff({ data: { email, password, ...(membershipId ? { membershipId } : {}) } });
      if (result.requiresMembershipSelection) setMemberships(result.memberships);
      else await navigate({ to: "/staff" });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Staff sign in failed."); }
    finally { setBusy(false); }
  }
  return (
    <main className="ss-auth-page">
      <section className="ss-auth-visual"><Link to="/" className="ss-auth-brand"><span className="ss-brand-mark"><Check size={22} strokeWidth={3}/></span><span>suvidha<span className="ss-brand-light">sathi</span><small>TEAM ACCESS</small></span></Link><div className="ss-auth-visual-copy"><span className="ss-eyebrow">YOUR SHIFT. YOUR WORKSPACE.</span><h1>Everything<br/><em>in its place.</em></h1><p>Sign in to access the branch and responsibilities assigned to you by your business owner.</p><div className="ss-auth-points"><span><ShieldCheck size={17}/> Secure staff account</span><span><Store size={17}/> Branch-specific access</span><span><LockKeyhole size={17}/> Role-based permissions</span></div></div><small className="ss-auth-footnote">HAR SERVICE, AB AASAAN.</small></section>
      <section className="ss-auth-content"><Link to="/" className="ss-auth-back"><ArrowLeft size={15}/> Back to website</Link><div className="ss-auth-card"><span className="ss-auth-kicker">STAFF PORTAL</span><h2>Welcome to your shift.</h2><p className="ss-auth-subtitle">Use the email and password connected to your staff invitation.</p>{error && <div className="ss-auth-alert" role="alert">{error}</div>}
        <form className="ss-auth-form" onSubmit={(event) => signIn(event)}><label>Email address<input type="email" autoComplete="username" value={email} onChange={(event) => { setEmail(event.target.value); setMemberships([]); }} placeholder="you@example.com" required/></label><label>Password<input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Your account password" required/></label><button className="ss-auth-submit" type="submit" disabled={busy}>{busy ? "Signing in…" : "Sign in to staff workspace"}<ArrowRight size={17}/></button></form>
        {memberships.length > 0 && <div className="ss-auth-businesses"><b>Choose your workspace</b><small>This account has access to more than one team or branch.</small>{memberships.map((membership) => <button type="button" key={membership.membershipId} disabled={busy} onClick={() => void signIn(undefined, membership.membershipId)}><span>{membership.businessName}<small>{membership.branchName || "All branches"} · {membership.roleName}</small></span><ArrowRight size={16}/></button>)}</div>}
        <div className="ss-auth-security"><ShieldCheck size={16}/><span>Your access is limited to the branch and role assigned by your business.</span></div><small className="ss-auth-help">Business owner? <Link to="/login">Go to owner sign in</Link></small>
      </div><small className="ss-auth-legal">Staff access is provided by your business administrator. Contact them if your invitation has expired.</small></section>
    </main>
  );
}

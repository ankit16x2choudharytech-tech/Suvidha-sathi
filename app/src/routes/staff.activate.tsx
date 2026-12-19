import { useState, type FormEvent } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, Check, Mail, ShieldCheck } from "lucide-react";
import { acceptStaffInvitation } from "../lib/api/staff.functions";

export const Route = createFileRoute("/staff/activate")({
  validateSearch: (search: Record<string, unknown>) => ({ membershipId: typeof search.membershipId === "string" ? search.membershipId : "" }),
  component: StaffActivation,
});
function StaffActivation() {
  const navigate = useNavigate();
  const { membershipId } = Route.useSearch();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  async function activate(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(""); setNotice("");
    try {
      await acceptStaffInvitation({ data: { membershipId, email, code, ...(password ? { password } : {}) } });
      await navigate({ to: "/staff" });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "This invitation could not be activated."); }
    finally { setBusy(false); }
  }
  return <main className="ss-auth-page"><section className="ss-auth-visual"><Link to="/" className="ss-auth-brand"><span className="ss-brand-mark"><Check size={22} strokeWidth={3}/></span><span>suvidha<span className="ss-brand-light">sathi</span><small>TEAM ACTIVATION</small></span></Link><div className="ss-auth-visual-copy"><span className="ss-eyebrow">YOU ARE INVITED</span><h1>Make it<br/><em>official.</em></h1><p>Verify the email address that received your team invitation to activate your staff access.</p><div className="ss-auth-points"><span><Mail size={17}/> One-time email verification</span><span><ShieldCheck size={17}/> Secure account activation</span></div></div><small className="ss-auth-footnote">HAR SERVICE, AB AASAAN.</small></section><section className="ss-auth-content"><Link to="/staff-login" className="ss-auth-back"><ArrowLeft size={15}/> Staff sign in</Link><div className="ss-auth-card"><span className="ss-auth-kicker">ACCEPT INVITATION</span><h2>Activate your access.</h2><p className="ss-auth-subtitle">Enter the six-digit code from your invitation email. The code expires after 24 hours.</p>{!membershipId && <div className="ss-auth-alert" role="alert">This invitation link is incomplete. Open the latest invitation email or ask the owner to resend it.</div>}{error && <div className="ss-auth-alert" role="alert">{error}</div>}{notice && <div className="ss-auth-notice" role="status">{notice}</div>}
  <form className="ss-auth-form" onSubmit={activate}><label>Email address<input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="The invited email address" required/></label><label>Invitation code<input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="6-digit code" pattern="[0-9]{6}" required/></label><label>Create password (first-time accounts only)<input type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} minLength={12} maxLength={256} placeholder="At least 12 characters"/><small>If you already have a Suvidha Sathi account, leave this blank and keep using your existing password.</small></label><button className="ss-auth-submit" type="submit" disabled={busy || !membershipId || code.length !== 6}>{busy ? "Activating account…" : "Verify and activate"}<ArrowRight size={17}/></button></form><div className="ss-auth-security"><ShieldCheck size={16}/><span>Your staff access is tied to this invitation, business and assigned branch.</span></div></div><small className="ss-auth-legal">Did not receive the email or has the code expired? Ask your business owner to resend the invitation.</small></section></main>;
}

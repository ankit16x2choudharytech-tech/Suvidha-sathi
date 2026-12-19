import { useState, type FormEvent } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, Check, Eye, EyeOff, LockKeyhole, Mail, ShieldCheck, Store } from "lucide-react";
import { loginOwner, requestOwnerRegistrationOtp, verifyOwnerRegistrationOtp } from "../lib/api/owner-auth.functions";

export const Route = createFileRoute("/login")({
  validateSearch: (search: Record<string, unknown>) => search.mode === "register" ? { mode: "register" as const } : {},
  component: OwnerAccess,
});

type AccessMode = "login" | "register";
type BusinessType = "restaurant" | "cafe" | "hotel" | "resort" | "both";

function OwnerAccess() {
  const navigate = useNavigate();
  const { mode: initialMode } = Route.useSearch();
  const [mode, setMode] = useState<AccessMode>(initialMode ?? "login");
  const [step, setStep] = useState<1 | 2>(1);
  const [ownerName, setOwnerName] = useState("");
  const [email, setEmail] = useState("");
  const [businessName, setBusinessName] = useState("");
  const [businessType, setBusinessType] = useState<BusinessType>("restaurant");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [businesses, setBusinesses] = useState<Array<{ tenantId: string; businessName: string; businessSlug: string; businessType: string }>>([]);

  function switchMode(next: AccessMode) {
    setMode(next); setStep(1); setError(""); setNotice(""); setBusinesses([]); setPassword(""); setCode("");
  }

  async function requestCode(event?: FormEvent) {
    event?.preventDefault(); setBusy(true); setError(""); setNotice("");
    try {
      await requestOwnerRegistrationOtp({ data: { ownerName, email, businessName, businessType } });
      setStep(2); setNotice("A six-digit verification code has been sent to your email. It expires in five minutes.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not send the verification code."); }
    finally { setBusy(false); }
  }

  async function completeRegistration(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      await verifyOwnerRegistrationOtp({ data: { email, code, password } });
      await navigate({ to: "/dashboard" });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Registration could not be completed."); }
    finally { setBusy(false); }
  }

  async function signIn(event?: { preventDefault: () => void }, tenantId?: string) {
    event?.preventDefault(); setBusy(true); setError("");
    try {
      const result = await loginOwner({ data: { email, password, ...(tenantId ? { tenantId } : {}) } });
      if (result.requiresBusinessSelection) setBusinesses(result.businesses);
      else await navigate({ to: "/dashboard" });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Sign in failed. Check your details and try again."); }
    finally { setBusy(false); }
  }

  return (
    <main className="ss-auth-page">
      <section className="ss-auth-visual">
        <Link to="/" className="ss-auth-brand"><span className="ss-brand-mark"><Check size={22} strokeWidth={3}/></span><span>suvidha<span className="ss-brand-light">sathi</span><small>HOSPITALITY, SIMPLIFIED</small></span></Link>
        <div className="ss-auth-visual-copy">
          <span className="ss-eyebrow">ONE WORKSPACE. EVERY BRANCH.</span>
          <h1>Your business,<br/><em>beautifully in sync.</em></h1>
          <p>Bring orders, guest requests, staff and daily operations into one clear view — built for restaurants, cafés, hotels and resorts.</p>
          <div className="ss-auth-points"><span><ShieldCheck size={17}/> Tenant-isolated business data</span><span><LockKeyhole size={17}/> Secure owner and staff access</span><span><Store size={17}/> Restaurant + hotel workflows</span></div>
        </div>
        <small className="ss-auth-footnote">HAR SERVICE, AB AASAAN.</small>
      </section>

      <section className="ss-auth-content">
        <Link to="/" className="ss-auth-back"><ArrowLeft size={15}/> Back to website</Link>
        <div className="ss-auth-card">
          <span className="ss-auth-kicker">OWNER PORTAL</span>
          <h2>{mode === "login" ? "Welcome back." : step === 1 ? "Set up your business." : "Verify and secure your account."}</h2>
          <p className="ss-auth-subtitle">{mode === "login" ? "Sign in to manage your hospitality operations." : step === 1 ? "Start with your business and owner details. You can finish setup later." : "Enter the email code and choose a strong password."}</p>

          <div className="ss-auth-tabs" role="tablist" aria-label="Owner access mode">
            <button type="button" role="tab" aria-selected={mode === "login"} className={mode === "login" ? "active" : ""} onClick={() => switchMode("login")}>Sign in</button>
            <button type="button" role="tab" aria-selected={mode === "register"} className={mode === "register" ? "active" : ""} onClick={() => switchMode("register")}>Create business</button>
          </div>

          {error && <div className="ss-auth-alert" role="alert">{error}</div>}
          {notice && <div className="ss-auth-notice" role="status">{notice}</div>}

          {mode === "login" && (
            <form className="ss-auth-form" onSubmit={(event) => signIn(event)}>
              <label>Email address<input type="email" autoComplete="username" value={email} onChange={(event) => { setEmail(event.target.value); setBusinesses([]); }} placeholder="you@yourbusiness.com" required/></label>
              <label>Password<span className="ss-auth-password"><input type={showPassword ? "text" : "password"} autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Enter your password" required/><button type="button" aria-label={showPassword ? "Hide password" : "Show password"} onClick={() => setShowPassword(!showPassword)}>{showPassword ? <EyeOff size={17}/> : <Eye size={17}/>}</button></span></label>
              <button className="ss-auth-submit" type="submit" disabled={busy}>{busy ? "Signing in…" : "Sign in to dashboard"}<ArrowRight size={17}/></button>
              {businesses.length > 0 && <div className="ss-auth-businesses"><b>Choose a business</b><small>This email has owner access to more than one business.</small>{businesses.map((business) => <button type="button" key={business.tenantId} disabled={busy} onClick={(event) => signIn(event, business.tenantId)}><span>{business.businessName}<small>{business.businessType}</small></span><ArrowRight size={16}/></button>)}</div>}
              <small className="ss-auth-help">New to Suvidha Sathi? <button type="button" onClick={() => switchMode("register")}>Create your business account</button></small><small className="ss-auth-help">Staff member? <Link to="/staff-login">Sign in to your staff workspace</Link></small>
            </form>
          )}

          {mode === "register" && step === 1 && (
            <form className="ss-auth-form" onSubmit={requestCode}>
              <label>Business type<select value={businessType} onChange={(event) => setBusinessType(event.target.value as BusinessType)}><option value="restaurant">Restaurant</option><option value="cafe">Café</option><option value="hotel">Hotel</option><option value="resort">Resort</option><option value="both">Restaurant + Hotel</option></select></label>
              <label>Business name<input value={businessName} onChange={(event) => setBusinessName(event.target.value)} placeholder="Your business name" minLength={2} maxLength={120} required/></label>
              <label>Owner name<input value={ownerName} onChange={(event) => setOwnerName(event.target.value)} placeholder="Your full name" minLength={2} maxLength={100} required/></label>
              <label>Email address<input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@yourbusiness.com" required/></label>
              <button className="ss-auth-submit" type="submit" disabled={busy}>{busy ? "Sending code…" : "Verify email and continue"}<ArrowRight size={17}/></button>
              <small className="ss-auth-help">Already have an account? <button type="button" onClick={() => switchMode("login")}>Sign in</button></small>
            </form>
          )}

          {mode === "register" && step === 2 && (
            <form className="ss-auth-form" onSubmit={completeRegistration}>
              <div className="ss-auth-email-chip"><Mail size={16}/><span>{email}</span><button type="button" onClick={() => setStep(1)}>Edit</button></div>
              <label>Email verification code<input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="6-digit code" pattern="[0-9]{6}" required/></label>
              <label>Create password<input type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="At least 12 characters" minLength={12} maxLength={256} required/><small>Use at least 12 characters. Your password is protected with Argon2id.</small></label>
              <button className="ss-auth-submit" type="submit" disabled={busy || code.length !== 6}>{busy ? "Creating account…" : "Verify and create account"}<ArrowRight size={17}/></button>
              <small className="ss-auth-help">If the code does not arrive, wait 60 seconds, then edit your details and request a new code.</small>
            </form>
          )}
          <div className="ss-auth-security"><ShieldCheck size={16}/><span>Your account is protected with secure sessions and server-side access controls.</span></div>
        </div>
        <small className="ss-auth-legal">By continuing, you confirm that you are authorized to manage this business.</small>
      </section>
    </main>
  );
}

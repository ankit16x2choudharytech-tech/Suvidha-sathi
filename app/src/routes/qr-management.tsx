import { useCallback, useEffect, useState, type FormEvent } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import QRCode from "qrcode";
import { ArrowLeft, Copy, Download, Eye, QrCode, RefreshCw, ShieldCheck, ShieldOff, X } from "lucide-react";
import { createTenantQrLocation, deactivateTenantQrCode, issueTenantQrCode, listTenantQrCodes } from "../lib/api/tenant-admin.functions";

export const Route=createFileRoute("/qr-management")({component:QrManagementPage});
type QrData=Awaited<ReturnType<typeof listTenantQrCodes>>;
type IssuedQr={pointId:string;label:string;url:string;image:string;expiresInDays:number|null};
const QR_STORAGE_KEY="suvidha-sathi-issued-qrs-v1";

function QrManagementPage(){
 const navigate=useNavigate();
 const [data,setData]=useState<QrData|null>(null);
 const [issued,setIssued]=useState<IssuedQr|null>(null);
 const [savedQrs,setSavedQrs]=useState<Record<string,IssuedQr>>({});
 const [branchId,setBranchId]=useState("");const [pointType,setPointType]=useState<"table"|"room">("table");const [locationCode,setLocationCode]=useState("");const [locationLabel,setLocationLabel]=useState("");const [roomNumber,setRoomNumber]=useState("");const [roomType,setRoomType]=useState("Standard");
 const [confirmation,setConfirmation]=useState("");
 const [reason,setReason]=useState("");
 const [expiresInDays,setExpiresInDays]=useState("365");
 const [busy,setBusy]=useState("");
 const [error,setError]=useState("");
 const [notice,setNotice]=useState("");
 const refresh=useCallback(async()=>{setError("");try{const current=await listTenantQrCodes();setData(current);setBranchId(value=>value||current.branches[0]?.id||"");if(current.tenant.kind==="hotel")setPointType("room");}catch(cause){const message=cause instanceof Error?cause.message:"Could not load QR inventory.";setError(message);if(message.toLowerCase().includes("sign in"))await navigate({to:"/login"});}},[navigate]);
 // eslint-disable-next-line react-hooks/set-state-in-effect
 useEffect(()=>{void refresh();},[refresh]);
 // eslint-disable-next-line react-hooks/set-state-in-effect
 useEffect(()=>{try{const saved=JSON.parse(localStorage.getItem(QR_STORAGE_KEY)??"{}") as Record<string,IssuedQr>;setSavedQrs(saved);}catch{setSavedQrs({});}},[]);

 function saveQr(record:IssuedQr){
  try{
   const next={...savedQrs,[record.pointId]:record};
   localStorage.setItem(QR_STORAGE_KEY,JSON.stringify(next));
   setSavedQrs(next);
  }catch{
   setError("QR was issued, but this browser could not save it for later viewing. Keep the guest URL or download the QR now.");
  }

 }

 function removeSavedQr(pointId:string){
  const next={...savedQrs};
  delete next[pointId];
  try{
   localStorage.setItem(QR_STORAGE_KEY,JSON.stringify(next));
   setSavedQrs(next);
  }catch{
   setError("QR was deactivated, but the browser copy could not be removed.");
  }
 }

 async function addLocation(event:FormEvent<HTMLFormElement>){event.preventDefault();if(!branchId||locationCode.trim().length<1||locationLabel.trim().length<2)return;setBusy("new-location");setError("");setNotice("");try{await createTenantQrLocation({data:{branchId,pointType,code:locationCode.trim(),label:locationLabel.trim(),...(pointType==="room"?{roomNumber:roomNumber.trim()||locationCode.trim(),roomType}: {})}});setLocationCode("");setLocationLabel("");setRoomNumber("");setNotice(`${pointType==="table"?"Table":"Room"} location created. Generate its QR below.`);await refresh();}catch(cause){setError(cause instanceof Error?cause.message:"Could not add this location.");}finally{setBusy("");}}
 async function issue(pointId:string,label:string,displayName:string){
  if(confirmation.trim()!=="GENERATE QR"||reason.trim().length<5)return;
  if(!window.confirm(`Generate a new secure QR for ${label}? Any previously issued QR for this location will stop working immediately.`))return;
  setBusy(pointId);setError("");setNotice("");
  try{
   const result=await issueTenantQrCode({data:{servicePointId:pointId,confirmation:confirmation.trim(),reason:reason.trim(),expiresInDays:expiresInDays==="never"?null:Number(expiresInDays)}});
   const url=`${window.location.origin}/order/${data?.tenant.slug}?point=${result.token}`;
   const issuedLabel=`${displayName} · ${label}`;
   let image="";
   let imageError=false;
   try{image=await QRCode.toDataURL(url,{errorCorrectionLevel:"H",margin:2,width:420});}
   catch{imageError=true;}
   const record={pointId,label:issuedLabel,url,image,expiresInDays:result.expiresInDays};
   setIssued(record);
   saveQr(record);
   setConfirmation("");setReason("");setNotice(imageError?"QR issued, but the image could not be rendered. Copy the guest URL below.":"New QR issued. The previous QR has been invalidated.");await refresh();
  }catch(cause){setError(cause instanceof Error?cause.message:"Could not issue QR code.");}finally{setBusy("");}
 }
 async function deactivate(pointId:string,label:string){
  if(confirmation.trim()!=="DEACTIVATE QR"||reason.trim().length<5)return;
  if(!window.confirm(`Deactivate ${label}? Anyone scanning its old QR will be blocked immediately.`))return;
  setBusy(pointId);setError("");setNotice("");
  try{await deactivateTenantQrCode({data:{servicePointId:pointId,confirmation:confirmation.trim(),reason:reason.trim()}});removeSavedQr(pointId);setIssued(current=>current?.pointId===pointId?null:current);setConfirmation("");setReason("");setNotice(`${label} QR deactivated.`);await refresh();}
  catch(cause){setError(cause instanceof Error?cause.message:"Could not deactivate this QR.");}finally{setBusy("");}
 }
 const statusLabel=(status:string)=>({active:"Active",not_issued:"Not issued",revoked:"Revoked",expired:"Expired",inactive:"Location inactive"}[status]??status);
 return <main className="ss-owner-page ss-qr-page">
  <header className="ss-owner-header"><div><a href="/dashboard" className="ss-owner-back"><ArrowLeft size={16}/> Dashboard</a><span className="ss-owner-eyebrow">LOCATION ACCESS SECURITY</span><h1>QR management</h1><p>Issue, rotate, expire or revoke guest QR codes for every table and room.</p></div><button type="button" onClick={()=>void refresh()} disabled={!!busy}><RefreshCw size={15}/> Refresh</button></header>
  {error&&<div className="ss-owner-alert ss-owner-alert-error">{error}</div>}{notice&&<div className="ss-owner-alert ss-owner-alert-success">{notice}</div>}
  <section className="ss-owner-panel ss-qr-security-note"><div className="ss-qr-security-icon"><ShieldCheck size={22}/></div><div className="ss-qr-security-copy"><span>QR SECURITY</span><b>Secure QR tokens</b><p>Each QR uses a cryptographically random 256-bit token. Only its SHA-256 hash is stored. Regenerating a QR invalidates the previous one; revoked, expired, inactive or unlinked locations cannot be used.</p></div></section>
  <section className="ss-owner-panel"><div className="ss-owner-panel-heading"><div><span>ADD LOCATION</span><h2>Create a table or room QR</h2></div><QrCode size={21}/></div><form className="ss-qr-create-form" onSubmit={addLocation}><label>Branch<select value={branchId} onChange={event=>setBranchId(event.target.value)} required><option value="">Select branch</option>{data?.branches.map(branch=><option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></label><label>Location type<select value={pointType} onChange={event=>setPointType(event.target.value as "table"|"room")}><option value="table" disabled={data?.tenant.kind==="hotel"}>Restaurant table</option><option value="room" disabled={data?.tenant.kind==="restaurant"}>Hotel room</option></select></label><label>Internal code<input value={locationCode} onChange={event=>setLocationCode(event.target.value.toUpperCase().slice(0,24))} placeholder={pointType==="table"?"T-01":"R-204"} required maxLength={24}/></label><label>Guest-facing label<input value={locationLabel} onChange={event=>setLocationLabel(event.target.value)} placeholder={pointType==="table"?"Table 01":"Deluxe Room 204"} required minLength={2} maxLength={80}/></label>{pointType==="room"&&<><label>Room number<input value={roomNumber} onChange={event=>setRoomNumber(event.target.value)} placeholder="204" maxLength={30}/></label><label>Room type<input value={roomType} onChange={event=>setRoomType(event.target.value)} maxLength={60}/></label></>}<button type="submit" disabled={!!busy||!branchId||locationCode.trim().length<1||locationLabel.trim().length<2}>{busy==="new-location"?"Creating…":"Add location"}</button></form></section>
  <section className="ss-owner-panel"><div className="ss-owner-panel-heading"><div><span>QR INVENTORY</span><h2>{data?.points.length??0} locations</h2></div><QrCode size={21}/></div>
   <div className="ss-qr-action-fields"><label>Confirmation phrase<input value={confirmation} onChange={event=>setConfirmation(event.target.value.toUpperCase().slice(0,40))} placeholder="Type GENERATE QR or DEACTIVATE QR"/></label><label>Audit reason<input value={reason} onChange={event=>setReason(event.target.value)} maxLength={300} placeholder="Required reason (minimum 5 characters)"/></label><label>QR expiry<select value={expiresInDays} onChange={event=>setExpiresInDays(event.target.value)}><option value="30">30 days</option><option value="90">90 days</option><option value="180">180 days</option><option value="365">365 days</option><option value="never">No expiry</option></select></label></div>
   <div className="ss-qr-list">{data?.points.map(point=>{const label=`${point.pointType.toUpperCase()} ${point.roomNumber??point.code} · ${point.branchName}`;const saved=savedQrs[point.id];return <article className="ss-qr-row" key={point.id}><div className="ss-qr-location"><b>{point.label}</b><span>{label}</span><small>{point.qrStatus==="active"&&point.expiresAt?`Expires ${new Date(`${point.expiresAt.replace(" ","T")}Z`).toLocaleString()}`:point.qrStatus==="active"?"No expiry configured":"QR is not currently usable"}</small></div><span className={`ss-qr-status status-${point.qrStatus}`}>{statusLabel(point.qrStatus)}</span><div className="ss-qr-actions"><button type="button" onClick={()=>saved?setIssued(saved):setNotice(`No saved QR is available for ${point.label} in this browser. Generate it here or download it after generation.`)} title="View the existing QR"><Eye size={14}/>View QR</button><button type="button" disabled={!!busy||confirmation!=="GENERATE QR"||reason.trim().length<5||!point.active} onClick={()=>void issue(point.id,label,point.label)}><QrCode size={14}/>{busy===point.id?"Working…":point.qrStatus==="active"?"Regenerate":"Generate QR"}</button>{point.qrStatus==="active"&&<button type="button" className="ss-qr-danger" disabled={!!busy||confirmation!=="DEACTIVATE QR"||reason.trim().length<5} onClick={()=>void deactivate(point.id,label)}><ShieldOff size={14}/>Deactivate</button>}</div></article>;})}</div>
   {!data?.points.length&&<p className="ss-owner-empty">No tables or rooms have been configured for this business yet.</p>}
  </section>
  {issued&&<div className="ss-qr-modal-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget)setIssued(null)}}><section className="ss-owner-panel ss-qr-modal ss-qr-issued" role="dialog" aria-modal="true" aria-label={`QR code for ${issued.label}`}><button type="button" className="ss-qr-modal-close" onClick={()=>setIssued(null)} aria-label="Close QR preview"><X size={18}/></button><div><span>ACTIVE QR</span><h2>{issued.label}</h2><p>Existing QR code for this table or room. Viewing it does not change the active QR.</p>{issued.image?<img src={issued.image} alt={`Secure QR code for ${issued.label}`}/>:<p>QR image generation failed. Copy the secure URL below or regenerate this QR to try again.</p>}<label>Guest URL<input readOnly value={issued.url}/></label><div className="ss-qr-actions"><button type="button" onClick={()=>void navigator.clipboard.writeText(issued.url)}><Copy size={14}/>Copy link</button>{issued.image&&<a href={issued.image} download="suvidha-sathi-qr.png"><Download size={14}/>Download QR</a>}{issued.image&&<button type="button" onClick={()=>window.print()}>Print QR</button>}</div></div></section></div>}
 </main>;
}

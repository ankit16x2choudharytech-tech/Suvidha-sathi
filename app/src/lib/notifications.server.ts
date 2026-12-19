import type { D1Database } from "@cloudflare/workers-types";
import { sendTransactionalEmail } from "./email.server";

export type NotificationEvent = {
  tenantId: string;
  branchId: string;
  eventKey: string;
  eventType: "new_order"|"order_ready"|"order_delay"|"waiter_call"|"bill_request"|"cleaning_request"|"maintenance_request"|"new_reservation"|"complaint"|"payment_confirmation"|"shift_handover";
  title: string;
  body: string;
  href?: string;
  ownerHref?: string;
  roleKeys?: string[];
  recipientMembershipId?: string;
};

/** Inserts one deduplicated inbox item per eligible active membership. Email remains opt-in. */
export async function notifyTenant(DB:D1Database,input:NotificationEvent):Promise<number>{
  const roles=input.roleKeys?.length?input.roleKeys:null;
  const recipients=await DB.prepare(`SELECT m.id AS membershipId,r.role_key AS roleKey FROM tenant_memberships m JOIN roles r ON r.id=m.role_id
    JOIN users u ON u.id=m.user_id JOIN tenants t ON t.id=m.tenant_id
    LEFT JOIN notification_preferences np ON np.membership_id=m.id AND np.tenant_id=m.tenant_id
    WHERE m.tenant_id=?1 AND m.status='active' AND u.status='active' AND t.status='active'
      AND (m.branch_id=?2 OR m.branch_id IS NULL)
      AND (?3 IS NULL OR r.role_key IN (SELECT value FROM json_each(?3)))
      AND (?4 IS NULL OR m.id=?4)
    ORDER BY m.id LIMIT 500`).bind(input.tenantId,input.branchId,roles?JSON.stringify(roles):null,input.recipientMembershipId??null).all<{membershipId:string;roleKey:string}>();
  if(!recipients.results.length)return 0;
  const statements:ReturnType<D1Database["prepare"]>[]=[];
  for(const recipient of recipients.results){
    const id=crypto.randomUUID();const href=(recipient.roleKey==="owner"?(input.ownerHref??"/dashboard"):(input.href??"/notifications")).slice(0,240);
    statements.push(DB.prepare(`INSERT OR IGNORE INTO notifications(id,tenant_id,branch_id,recipient_membership_id,event_key,event_type,title,body,href)
      VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)`).bind(id,input.tenantId,input.branchId,recipient.membershipId,input.eventKey,input.eventType,input.title.slice(0,120),input.body.slice(0,500),href));
    statements.push(DB.prepare(`INSERT OR IGNORE INTO notification_email_outbox(id,tenant_id,notification_id,recipient_membership_id)
      SELECT ?1,?2,?3,?4 FROM notification_preferences np JOIN notifications n ON n.id=?3 AND n.tenant_id=?2 AND n.recipient_membership_id=?4 WHERE np.membership_id=?4 AND np.tenant_id=?2 AND np.email_enabled=1`).bind(crypto.randomUUID(),input.tenantId,id,recipient.membershipId));
  }
  for(let i=0;i<statements.length;i+=80)await DB.batch(statements.slice(i,i+80));
  return recipients.results.length;
}

export async function processNotificationEmailOutbox(DB:D1Database,tenantId:string,limit=5):Promise<{sent:number;failed:number}>{
  await DB.prepare(`UPDATE notification_email_outbox SET status='abandoned',failure_code='RETRY_LIMIT_REACHED',updated_at=datetime('now')
    WHERE tenant_id=?1 AND status='processing' AND attempts>=3 AND updated_at<=datetime('now','-5 minutes')`).bind(tenantId).run();
  const due=await DB.prepare(`SELECT id,recipient_membership_id AS membershipId,attempts FROM notification_email_outbox
    WHERE tenant_id=?1 AND attempts<3 AND ((status IN ('queued','failed') AND next_attempt_at<=datetime('now')) OR (status='processing' AND updated_at<=datetime('now','-5 minutes')))
    ORDER BY created_at LIMIT ?2`).bind(tenantId,Math.max(1,Math.min(limit,10))).all<{id:string;membershipId:string;attempts:number}>();
  let sent=0,failed=0;
  for(const item of due.results){
    const claim=await DB.prepare(`UPDATE notification_email_outbox SET status='processing',attempts=attempts+1,updated_at=datetime('now')
      WHERE id=?1 AND tenant_id=?2 AND attempts=?3 AND ((status IN ('queued','failed') AND next_attempt_at<=datetime('now')) OR (status='processing' AND updated_at<=datetime('now','-5 minutes')))`).bind(item.id,tenantId,item.attempts).run();
    if((claim.meta?.changes??0)!==1)continue;
    const row=await DB.prepare(`SELECT u.email,u.full_name AS fullName,n.title,n.body,n.href FROM notification_email_outbox o
      JOIN notification_preferences np ON np.membership_id=o.recipient_membership_id AND np.tenant_id=o.tenant_id AND np.email_enabled=1
      JOIN tenant_memberships m ON m.id=o.recipient_membership_id AND m.tenant_id=o.tenant_id AND m.status='active'
      JOIN users u ON u.id=m.user_id AND u.status='active' JOIN notifications n ON n.id=o.notification_id AND n.tenant_id=o.tenant_id
      WHERE o.id=?1 AND o.tenant_id=?2`).bind(item.id,tenantId).first<{email:string;fullName:string;title:string;body:string;href:string}>();
    if(!row){await DB.prepare("UPDATE notification_email_outbox SET status='abandoned',failure_code='RECIPIENT_UNAVAILABLE',updated_at=datetime('now') WHERE id=?1 AND tenant_id=?2 AND status='processing'").bind(item.id,tenantId).run();failed++;continue;}
    try{
      await sendTransactionalEmail({to:row.email,subject:row.title,html:`<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#182230"><h2>${escapeHtml(row.title)}</h2><p>${escapeHtml(row.body)}</p><p>Open your Suvidha Sathi workspace to view the latest details.</p></div>`,text:`${row.title}\n\n${row.body}\n\nOpen your Suvidha Sathi workspace to view the latest details.`,purpose:"business_notification"});
      await DB.prepare("UPDATE notification_email_outbox SET status='sent',sent_at=datetime('now'),failure_code=NULL,updated_at=datetime('now') WHERE id=?1 AND tenant_id=?2 AND status='processing'").bind(item.id,tenantId).run();sent++;
    }catch(error){
      const attempts=item.attempts+1;const status=attempts>=3?"abandoned":"failed";const delay=attempts===1?1:attempts===2?5:30;
      const code=error instanceof Error&&error.message.includes("not configured")?"EMAIL_NOT_CONFIGURED":"PROVIDER_DELIVERY_FAILED";
      await DB.prepare(`UPDATE notification_email_outbox SET status=?1,failure_code=?2,next_attempt_at=datetime('now','+'||?3||' minutes'),updated_at=datetime('now') WHERE id=?4 AND tenant_id=?5 AND status='processing'`).bind(status,code,delay,item.id,tenantId).run();failed++;
    }
  }
  return {sent,failed};
}

function escapeHtml(value:string){return value.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;");}

/** Notification outages must never roll back or misreport a successfully committed hospitality operation. */
export async function notifyTenantSafely(DB:D1Database,input:NotificationEvent):Promise<void>{
 try{await notifyTenant(DB,input);}catch(error){console.error("Notification enqueue failed",{eventType:input.eventType,eventKey:input.eventKey,tenantId:input.tenantId,error:error instanceof Error?error.message:"unknown"});}
}

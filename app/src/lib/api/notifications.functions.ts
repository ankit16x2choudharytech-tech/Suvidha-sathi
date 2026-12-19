import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { bindings } from "../bindings.server";
import { assertSameOriginHeaders,getOwnerSession,getStaffSession } from "../auth.server";
import { processNotificationEmailOutbox } from "../notifications.server";

async function notificationContext(){
 const {DB}=bindings();if(!DB)throw new Error("Notifications are not configured.");const cookie=getRequestHeader("cookie");const request=new Request("https://notifications.invalid/",{headers:cookie?{cookie}:{}});
 const staff=await getStaffSession(request,DB);if(staff){if(!staff.branchId)throw new Error("Notifications require an assigned branch.");return {DB,tenantId:staff.tenantId,membershipId:staff.membershipId,branchId:staff.branchId,isOwner:false};}
 const owner=await getOwnerSession(request,DB);if(!owner)throw new Error("Please sign in to view notifications.");if(!await DB.prepare("SELECT 1 FROM tenants WHERE id=?1 AND status='active'").bind(owner.tenantId).first())throw new Error("Business account is unavailable.");
 const membership=await DB.prepare(`SELECT m.id FROM tenant_memberships m JOIN roles r ON r.id=m.role_id WHERE m.tenant_id=?1 AND m.user_id=?2 AND m.status='active' AND r.role_key='owner' LIMIT 1`).bind(owner.tenantId,owner.userId).first<{id:string}>();if(!membership)throw new Error("Owner access is no longer active.");
 return {DB,tenantId:owner.tenantId,membershipId:membership.id,branchId:null as string|null,isOwner:true};
}

export const getNotificationWorkspace=createServerFn({method:"POST"}).handler(async()=>{
 setResponseHeader("Cache-Control","private, no-store, max-age=0");const ctx=await notificationContext();
 void processNotificationEmailOutbox(ctx.DB,ctx.tenantId,5).catch((error)=>console.error("Notification email processing failed",{tenantId:ctx.tenantId,error:error instanceof Error?error.message:"unknown"}));
 const [items,counts,prefs,delivery]=await Promise.all([
  ctx.DB.prepare(`SELECT id,event_type AS eventType,title,body,href,read_at AS readAt,created_at AS createdAt FROM notifications WHERE tenant_id=?1 AND recipient_membership_id=?2 ORDER BY created_at DESC LIMIT 100`).bind(ctx.tenantId,ctx.membershipId).all<{id:string;eventType:string;title:string;body:string;href:string;readAt:string|null;createdAt:string}>(),
  ctx.DB.prepare("SELECT COUNT(*) AS unread FROM notifications WHERE tenant_id=?1 AND recipient_membership_id=?2 AND read_at IS NULL").bind(ctx.tenantId,ctx.membershipId).first<{unread:number}>(),
  ctx.DB.prepare("SELECT email_enabled AS emailEnabled,browser_enabled AS browserEnabled,voice_enabled AS voiceEnabled FROM notification_preferences WHERE tenant_id=?1 AND membership_id=?2").bind(ctx.tenantId,ctx.membershipId).first<{emailEnabled:number;browserEnabled:number;voiceEnabled:number}>(),
  ctx.DB.prepare(`SELECT status,COUNT(*) AS count FROM notification_email_outbox WHERE tenant_id=?1 AND recipient_membership_id=?2 GROUP BY status`).bind(ctx.tenantId,ctx.membershipId).all<{status:string;count:number}>(),
 ]);
 return {items:items.results,unread:counts?.unread??0,preferences:{emailEnabled:Boolean(prefs?.emailEnabled??false),browserEnabled:Boolean(prefs?.browserEnabled??true),voiceEnabled:Boolean(prefs?.voiceEnabled??false)},emailDelivery:delivery.results};
});

export const markNotificationRead=createServerFn({method:"POST"}).validator(z.object({notificationId:z.string().uuid(),read:z.boolean().default(true)})).handler(async({data})=>{
 assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host"));const ctx=await notificationContext();const result=await ctx.DB.prepare(`UPDATE notifications SET read_at=CASE WHEN ?1=1 THEN COALESCE(read_at,datetime('now')) ELSE NULL END WHERE id=?2 AND tenant_id=?3 AND recipient_membership_id=?4`).bind(data.read?1:0,data.notificationId,ctx.tenantId,ctx.membershipId).run();if((result.meta?.changes??0)!==1)throw new Error("Notification not found in your inbox.");return {updated:true};
});

export const markAllNotificationsRead=createServerFn({method:"POST"}).handler(async()=>{
 assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host"));const ctx=await notificationContext();await ctx.DB.prepare("UPDATE notifications SET read_at=datetime('now') WHERE tenant_id=?1 AND recipient_membership_id=?2 AND read_at IS NULL").bind(ctx.tenantId,ctx.membershipId).run();return {updated:true};
});

export const updateNotificationPreferences=createServerFn({method:"POST"}).validator(z.object({emailEnabled:z.boolean(),browserEnabled:z.boolean(),voiceEnabled:z.boolean().default(false)})).handler(async({data})=>{
 assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host"));const ctx=await notificationContext();await ctx.DB.prepare(`INSERT INTO notification_preferences(membership_id,tenant_id,email_enabled,browser_enabled,voice_enabled,updated_at) VALUES(?1,?2,?3,?4,?5,datetime('now'))
 ON CONFLICT(membership_id) DO UPDATE SET email_enabled=excluded.email_enabled,browser_enabled=excluded.browser_enabled,voice_enabled=excluded.voice_enabled,updated_at=datetime('now')`).bind(ctx.membershipId,ctx.tenantId,data.emailEnabled?1:0,data.browserEnabled?1:0,data.voiceEnabled?1:0).run();return {updated:true};
});

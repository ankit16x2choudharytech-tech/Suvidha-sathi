import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { bindings } from "../bindings.server";
import { getRequestHeader, setResponseHeader } from "@tanstack/react-start/server";
import { assertSameOriginHeaders, getCustomerSession } from "../auth.server";
import { buildOrderInventorySnapshot } from "../inventory-consumption.server";
import { calculateCouponDiscount, hashCustomerIdentity, normalizeCouponCode } from "../loyalty.rules";
import { calculateBilling } from "../billing.rules";
import { getTenantTaxPolicy, prepareInvoice } from "../billing.server";
import { requireSubscriptionFeature } from "../subscription.server";
import { resolveActiveQrPoint } from "../qr.server";
import { notifyTenantSafely } from "../notifications.server";

const slugSchema = z.string().min(2).max(80).regex(/^[a-z0-9-]+$/);

export const getPublicBusiness = createServerFn({ method: "GET" })
  .validator(z.object({ slug: slugSchema, qrToken:z.string().regex(/^[a-f0-9]{64}$/).or(z.literal("")) }))
  .handler(async ({ data }) => {
    const { DB } = bindings();
    setResponseHeader("Cache-Control","private, no-store, max-age=0");
    setResponseHeader("Referrer-Policy","no-referrer");
    if (!DB) return { business: null, points: [], categories: [], items: [], onlinePaymentsEnabled: false, googleReviewUrl:"", chargeRules:{table:{enabled:false,mode:"fixed" as const,value:0},room:{enabled:false,mode:"fixed" as const,value:0}} };
    const business = await DB.prepare("SELECT id, slug, name, kind, currency FROM tenants WHERE slug = ?1 AND status = 'active'")
      .bind(data.slug).first<{ id: string; slug: string; name: string; kind: string; currency: string }>();
    if (!business) return { business: null, points: [], categories: [], items: [], onlinePaymentsEnabled: false, googleReviewUrl:"", chargeRules:{table:{enabled:false,mode:"fixed" as const,value:0},room:{enabled:false,mode:"fixed" as const,value:0}} };
    const [resolvedPoint, categories, items, gateway, settings] = await Promise.all([
      resolveActiveQrPoint(DB,data.slug,data.qrToken),
      DB.prepare("SELECT id, name FROM menu_categories WHERE tenant_id = ?1 ORDER BY sort_order, name").bind(business.id).all<{ id: string; name: string }>(),
      DB.prepare("SELECT id, category_id, name, description, price_paise FROM menu_items WHERE tenant_id = ?1 AND active = 1 ORDER BY name").bind(business.id).all<{ id: string; category_id: string | null; name: string; description: string; price_paise: number }>(),
      DB.prepare("SELECT 1 AS enabled FROM payment_gateway_accounts WHERE tenant_id=?1 AND provider='razorpay' AND enabled=1").bind(business.id).first<{enabled:number}>(),
      DB.prepare("SELECT google_review_url AS googleReviewUrl FROM business_settings WHERE tenant_id=?1").bind(business.id).first<{googleReviewUrl:string}>(),
    ]);
    const taxPolicy=await getTenantTaxPolicy(DB,business.id);
    const branchSettings=resolvedPoint?.branch_id?await DB.prepare("SELECT google_review_url AS googleReviewUrl FROM branches WHERE id=?1 AND tenant_id=?2").bind(resolvedPoint.branch_id,business.id).first<{googleReviewUrl:string}>():null;
    const publicBusiness={slug:business.slug,name:business.name,kind:business.kind,currency:business.currency};
    const points=resolvedPoint?[{qrToken:data.qrToken,label:resolvedPoint.label,point_type:resolvedPoint.point_type,branch_id:resolvedPoint.branch_id?"linked":null}]:[];
    return { business:publicBusiness, points, categories: categories.results, items: items.results, onlinePaymentsEnabled: Boolean(gateway?.enabled) && business.currency === "INR", googleReviewUrl:branchSettings?.googleReviewUrl||settings?.googleReviewUrl||"", chargeRules:{table:taxPolicy.tableServiceCharge??{enabled:false,mode:"fixed" as const,value:0},room:taxPolicy.roomServiceCharge??{enabled:false,mode:"fixed" as const,value:0}} };
  });

export const createPublicOrder = createServerFn({ method: "POST" })
  .validator(z.object({
    slug: slugSchema,
    qrToken: z.string().regex(/^[a-f0-9]{64}$/),
    paymentMethod: z.enum(["pay_at_counter", "online", "room_charge"]),
    notes: z.string().max(500).default(""),
    couponCode: z.string().trim().max(32).optional().default(""),
    rewardId: z.string().uuid().optional(),
    idempotencyKey: z.string().uuid(),
    items: z.array(z.object({ menuItemId: z.string().min(1), quantity: z.number().int().min(1).max(20) })).min(1).max(30),
  }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB, AUTH_SECRET } = bindings();
    if (!DB) throw new Error("Ordering is not configured yet. Please try again later.");
    if (!AUTH_SECRET || AUTH_SECRET.length < 32) throw new Error("Customer identity protection is not configured.");
    const tenant = await DB.prepare("SELECT id, currency FROM tenants WHERE slug = ?1 AND status = 'active'").bind(data.slug).first<{ id: string; currency: string }>();
    if (!tenant) throw new Error("Business not found.");
    if (data.paymentMethod === "online" && tenant.currency !== "INR") throw new Error("Razorpay checkout is currently available only for INR businesses.");
    if (data.paymentMethod === "online" && !await DB.prepare("SELECT 1 FROM payment_gateway_accounts WHERE tenant_id=?1 AND provider='razorpay' AND enabled=1").bind(tenant.id).first()) throw new Error("Online payment is not enabled for this business yet. Choose pay at counter.");
    const resolvedPoint=await resolveActiveQrPoint(DB,data.slug,data.qrToken);
    const point=resolvedPoint?{id:resolvedPoint.point_id,point_type:resolvedPoint.point_type,branch_id:resolvedPoint.branch_id,label:resolvedPoint.label}:null;
    if (!point) throw new Error("This table or room QR is not active.");
    if (data.paymentMethod === "online" && !point.branch_id) throw new Error("Online payment requires a branch-linked QR code.");
    const customerSession = await getCustomerSession(DB, getRequestHeader("cookie"), tenant.id, point.id);
    if (!customerSession) throw new Error("EMAIL_VERIFICATION_REQUIRED");
    const customerKeyHash=await hashCustomerIdentity(customerSession.email,AUTH_SECRET);
    const customerProfile=await DB.prepare(`INSERT INTO customer_profiles(id,tenant_id,customer_key_hash,email_normalized)
      VALUES(?1,?2,?3,?4)
      ON CONFLICT(tenant_id,customer_key_hash) DO UPDATE SET email_normalized=excluded.email_normalized,updated_at=datetime('now')
      RETURNING id`)
      .bind(crypto.randomUUID(),tenant.id,customerKeyHash,customerSession.email).first<{id:string}>();
    if(!customerProfile)throw new Error("Could not save verified customer identity.");
    const ids = data.items.map((item) => item.menuItemId);
    const requestFingerprint = JSON.stringify({
      pointId: point.id,
      customerKeyHash,
      paymentMethod: data.paymentMethod,
      notes: data.notes,
      couponCode: data.couponCode.trim().toUpperCase(),
      rewardId: data.rewardId ?? null,
      items: [...data.items].sort((a, b) => a.menuItemId.localeCompare(b.menuItemId)),
    });
    const requestHashBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(requestFingerprint));
    const requestHash = Array.from(new Uint8Array(requestHashBytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const existingOrder = await DB.prepare(
      "SELECT id, order_number, total_paise, discount_paise, charges_paise, status, request_hash FROM orders WHERE tenant_id = ?1 AND idempotency_key = ?2 LIMIT 1",
    ).bind(tenant.id, data.idempotencyKey).first<{ id: string; order_number: number; total_paise: number; discount_paise:number; charges_paise:number; status: string; request_hash: string | null }>();
    if (existingOrder) {
      if (existingOrder.request_hash !== requestHash) throw new Error("This order attempt was already used for different items. Please refresh and try again.");
      return { id: existingOrder.id, orderNumber: existingOrder.order_number, totalPaise: existingOrder.total_paise, discountPaise:existingOrder.discount_paise, chargesPaise:existingOrder.charges_paise, duePaise:existingOrder.total_paise-existingOrder.discount_paise, status: existingOrder.status };
    }
    const placeholders = ids.map((_, index) => `?${index + 2}`).join(",");
    const menu = await DB.prepare(`SELECT id, name, price_paise, tax_category, tax_rate_basis_points FROM menu_items WHERE tenant_id = ?1 AND active = 1 AND id IN (${placeholders})`)
      .bind(tenant.id, ...ids).all<{ id: string; name: string; price_paise: number; tax_category: string; tax_rate_basis_points: number | null }>();
    if (menu.results.length !== new Set(ids).size) throw new Error("One or more menu items are unavailable.");
    const byId = new Map(menu.results.map((item) => [item.id, item]));
    const lineItems = data.items.map((item) => ({ ...byId.get(item.menuItemId)!, quantity: item.quantity }));
    const total = lineItems.reduce((sum, item) => sum + item.price_paise * item.quantity, 0);
    let couponId:string|null=null,couponDiscount=0,rewardId:string|null=null,rewardDiscount=0,pointsRedeemed=0;
    if(data.couponCode.trim()||data.rewardId) await requireSubscriptionFeature(DB,tenant.id,"loyalty_enabled");
    if(data.couponCode.trim()){
      const code=normalizeCouponCode(data.couponCode);
      const coupon=await DB.prepare("SELECT id,discount_type discountType,discount_value discountValue,item_id itemId,minimum_order_paise minimumOrderPaise,max_redemptions maxRedemptions FROM loyalty_coupons WHERE tenant_id=?1 AND code=?2 AND active=1 AND julianday(starts_at)<=julianday('now') AND (expires_at IS NULL OR julianday(expires_at)>julianday('now'))").bind(tenant.id,code).first<{id:string;discountType:"percentage"|"fixed"|"item";discountValue:number;itemId:string|null;minimumOrderPaise:number;maxRedemptions:number|null}>();
      if(!coupon)throw new Error("Coupon is invalid, inactive or expired.");
      if(total<coupon.minimumOrderPaise)throw new Error(`This coupon requires a minimum order of ₹${(coupon.minimumOrderPaise/100).toFixed(0)}.`);
      if(point.branch_id){const restriction=await DB.prepare("SELECT COUNT(*) count FROM loyalty_coupon_branches WHERE tenant_id=?1 AND coupon_id=?2").bind(tenant.id,coupon.id).first<{count:number}>();if((restriction?.count??0)>0&&!await DB.prepare("SELECT 1 FROM loyalty_coupon_branches WHERE tenant_id=?1 AND coupon_id=?2 AND branch_id=?3").bind(tenant.id,coupon.id,point.branch_id).first())throw new Error("This coupon is not available at this branch.");}
      if(await DB.prepare("SELECT 1 FROM loyalty_coupon_redemptions WHERE tenant_id=?1 AND coupon_id=?2 AND customer_key_hash=?3 AND status IN ('reserved','redeemed')").bind(tenant.id,coupon.id,customerKeyHash).first())throw new Error("You have already used this coupon.");
      if(coupon.maxRedemptions!==null){const used=await DB.prepare("SELECT COUNT(*) count FROM loyalty_coupon_redemptions WHERE tenant_id=?1 AND coupon_id=?2 AND status IN ('reserved','redeemed')").bind(tenant.id,coupon.id).first<{count:number}>();if((used?.count??0)>=coupon.maxRedemptions)throw new Error("This coupon has reached its usage limit.");}
      couponDiscount=calculateCouponDiscount({type:coupon.discountType,value:coupon.discountValue,itemId:coupon.itemId},lineItems.map(item=>({itemId:item.id,quantity:item.quantity,unitPricePaise:item.price_paise})));couponId=coupon.id;
    }
    if(data.rewardId){const reward=await DB.prepare("SELECT id,points_cost pointsCost,discount_paise discountPaise FROM loyalty_rewards WHERE id=?1 AND tenant_id=?2 AND active=1").bind(data.rewardId,tenant.id).first<{id:string;pointsCost:number;discountPaise:number}>();if(!reward)throw new Error("This loyalty reward is no longer available.");const account=await DB.prepare("SELECT id,points_balance pointsBalance FROM loyalty_accounts WHERE tenant_id=?1 AND customer_key_hash=?2").bind(tenant.id,customerKeyHash).first<{id:string;pointsBalance:number}>();if(!account||account.pointsBalance<reward.pointsCost)throw new Error("You do not have enough loyalty points for this reward.");pointsRedeemed=reward.pointsCost;rewardDiscount=reward.discountPaise;rewardId=reward.id;}
    const discountPaise=Math.min(total,couponDiscount+rewardDiscount);
    if(couponDiscount+rewardDiscount>total)throw new Error("Coupon and reward discounts cannot exceed the order subtotal.");
    const taxPolicy = await getTenantTaxPolicy(DB, tenant.id);
    const billing = calculateBilling(lineItems.map((item) => ({ itemId: item.id, name: item.name, quantity: item.quantity, unitPricePaise: item.price_paise, taxCategory: item.tax_category, taxRateBasisPoints: item.tax_rate_basis_points })), discountPaise, taxPolicy, point.point_type === "room" ? "room" : "table");
    const id = crypto.randomUUID();
    const paymentMethod = point.point_type === "room" && data.paymentMethod === "pay_at_counter" ? "room_charge" : data.paymentMethod;
    await DB.prepare("INSERT INTO order_counters (tenant_id, next_order_number) VALUES (?1, 1) ON CONFLICT(tenant_id) DO NOTHING")
      .bind(tenant.id).run();
    const numberRow = await DB.prepare(
      "UPDATE order_counters SET next_order_number = next_order_number + 1, updated_at = datetime('now') WHERE tenant_id = ?1 RETURNING next_order_number - 1 AS order_number",
    ).bind(tenant.id).first<{ order_number: number }>();
    if (!numberRow) throw new Error("Could not allocate an order number. Please try again.");
    const orderNumber = numberRow.order_number;
    const invoice = await prepareInvoice(DB, { tenantId: tenant.id, branchId: point.branch_id, orderId: id, orderNumber, currency: tenant.currency, billing, policy: taxPolicy });
    try {
      const inventory = point.branch_id ? await buildOrderInventorySnapshot(DB, {
        tenantId: tenant.id, branchId: point.branch_id, orderId: id,
        items: lineItems.map((item) => ({ menuItemId: item.id, quantity: item.quantity })),
      }) : { snapshotStatements: [], acceptedConsumptionStatements: [] };
      await DB.batch([
        DB.prepare("INSERT INTO orders (id, tenant_id, service_point_id, order_number, payment_method, notes, total_paise, discount_paise, subtotal_paise, charges_paise, taxable_paise, tax_paise, invoice_number, billing_snapshot_json, coupon_id, reward_id, points_redeemed, coupon_discount_paise, reward_discount_paise, customer_key_hash, customer_id, idempotency_key, request_hash) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23)")
          .bind(id, tenant.id, point.id, orderNumber, paymentMethod, data.notes, billing.totalPaise, discountPaise, billing.subtotalPaise, billing.chargesPaise, billing.taxableBasePaise, billing.taxPaise, invoice.invoiceNumber, invoice.snapshotJson, couponId, rewardId, pointsRedeemed, couponDiscount, rewardDiscount, customerKeyHash, customerProfile.id, data.idempotencyKey, requestHash),
        ...(couponId?[DB.prepare("INSERT INTO loyalty_coupon_redemptions(id,tenant_id,coupon_id,order_id,customer_key_hash,branch_id,discount_paise,status) VALUES(?1,?2,?3,?4,?5,?6,?7,'reserved')").bind(crypto.randomUUID(),tenant.id,couponId,id,customerKeyHash,point.branch_id,couponDiscount)]:[]),
        ...(rewardId?[DB.prepare("INSERT INTO loyalty_ledger(id,tenant_id,account_id,order_id,entry_type,points_delta,description,idempotency_key) SELECT ?1,?2,a.id,?3,'redeem',?4,'Loyalty reward reserved for order','redeem:'||?3 FROM loyalty_accounts a WHERE a.tenant_id=?2 AND a.customer_key_hash=?5").bind(crypto.randomUUID(),tenant.id,id,-pointsRedeemed,customerKeyHash)]:[]),
        ...lineItems.map((item) => DB.prepare("INSERT INTO order_items (id, tenant_id, order_id, menu_item_id, item_name, quantity, unit_price_paise) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
          .bind(crypto.randomUUID(), tenant.id, id, item.id, item.name, item.quantity, item.price_paise)),
        ...inventory.snapshotStatements,
        ...inventory.acceptedConsumptionStatements,
        invoice.statement,
      ]);
    } catch (error) {
      const duplicate = await DB.prepare(
        "SELECT id, order_number, total_paise, discount_paise, charges_paise, status, request_hash FROM orders WHERE tenant_id = ?1 AND idempotency_key = ?2 LIMIT 1",
      ).bind(tenant.id, data.idempotencyKey).first<{ id: string; order_number: number; total_paise: number; discount_paise:number; status: string; request_hash: string | null }>();
      if (duplicate && duplicate.request_hash === requestHash) {
        return { id: duplicate.id, orderNumber: duplicate.order_number, totalPaise: duplicate.total_paise, discountPaise:duplicate.discount_paise, duePaise:duplicate.total_paise-duplicate.discount_paise, status: duplicate.status };
      }
      if (duplicate) throw new Error("This order attempt was already used for different items. Please refresh and try again.", { cause: error });
      throw error;
    }
    if(point.branch_id)await notifyTenantSafely(DB,{tenantId:tenant.id,branchId:point.branch_id,eventKey:`order:new:${id}`,eventType:"new_order",title:`New order #${orderNumber}`,body:`A new ${point.point_type} order has arrived at ${point.label}.`,href:"/staff/operations",roleKeys:["owner","branch_manager","restaurant_manager","hotel_manager","kitchen","cashier"]});
    return { id, orderNumber, totalPaise: billing.totalPaise, subtotalPaise: billing.subtotalPaise, taxPaise: billing.taxPaise, invoiceNumber: invoice.invoiceNumber, discountPaise, duePaise:billing.amountDuePaise, status: "received" as const };
  });

export const createServiceRequest = createServerFn({ method: "POST" })
  .validator(z.object({ slug: slugSchema, qrToken: z.string().regex(/^[a-f0-9]{64}$/), requestType: z.enum(["waiter", "cleaning", "bill", "towels", "laundry", "reception", "maintenance", "checkout"]), note: z.string().max(300).default(""), garmentCount:z.number().int().min(1).max(100).optional(), laundryServiceType:z.enum(["wash_and_iron","dry_clean","iron_only","express"]).optional(), idempotencyKey: z.string().uuid() }))
  .handler(async ({ data }) => {
    assertSameOriginHeaders(getRequestHeader("origin"), getRequestHeader("host"));
    const { DB } = bindings();
    if (!DB) throw new Error("Service requests are not configured yet.");
    const resolvedPoint=await resolveActiveQrPoint(DB,data.slug,data.qrToken);
    const point=resolvedPoint?{id:resolvedPoint.point_id,tenant_id:resolvedPoint.tenant_id,branch_id:resolvedPoint.branch_id,label:resolvedPoint.label}:null;
    if (!point) throw new Error("This table or room QR is not active.");
    const customerSession = await getCustomerSession(DB, getRequestHeader("cookie"), point.tenant_id, point.id);
    if (!customerSession) throw new Error("EMAIL_VERIFICATION_REQUIRED");
    if(data.requestType==="laundry"&&(!data.garmentCount||!data.laundryServiceType))throw new Error("Enter garment count and laundry service type.");
    const requestFingerprint = JSON.stringify({ pointId: point.id, requestType: data.requestType, note: data.note, garmentCount:data.garmentCount??null, laundryServiceType:data.laundryServiceType??null });
    const fingerprintBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(requestFingerprint));
    const requestHash = Array.from(new Uint8Array(fingerprintBytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const existing = await DB.prepare(
      "SELECT id, status, request_hash FROM service_requests WHERE tenant_id = ?1 AND idempotency_key = ?2 LIMIT 1",
    ).bind(point.tenant_id, data.idempotencyKey).first<{ id: string; status: string; request_hash: string | null }>();
    if (existing) {
      if (existing.request_hash !== requestHash) throw new Error("This service request attempt was already used for a different request.");
      return { id: existing.id, status: existing.status };
    }
    const id = crypto.randomUUID();
    const department:"housekeeping"|"laundry"|"maintenance"|null=data.requestType==="cleaning"||data.requestType==="towels"?"housekeeping":data.requestType==="laundry"?"laundry":data.requestType==="maintenance"?"maintenance":null;
    try {
      const requestInsert=DB.prepare("INSERT INTO service_requests (id, tenant_id, service_point_id, request_type, note, idempotency_key, request_hash) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
        .bind(id, point.tenant_id, point.id, data.requestType, data.note, data.idempotencyKey, requestHash);
      if(department&&point.branch_id){
        const taskId=crypto.randomUUID(); const taskType=data.requestType;
        const slaRow=await DB.prepare("SELECT department_sla_json AS slaJson FROM business_settings WHERE tenant_id=?1").bind(point.tenant_id).first<{slaJson:string}>();
        const defaults={housekeeping:30,laundry:90,maintenance:120};let configured=defaults[department];
        try{const parsed=JSON.parse(slaRow?.slaJson??"{}");const candidate=Number(parsed?.[department]);if(Number.isInteger(candidate)&&candidate>=5&&candidate<=1440)configured=candidate;}catch{/* Keep safe default SLA values if tenant settings are malformed. */}
        const dueMinutes=configured;
        const priority=department==="maintenance"?"high":"normal";
        const taskInsert=DB.prepare(`INSERT INTO department_tasks(id,tenant_id,branch_id,department,task_type,location_label,service_point_id,room_id,service_request_id,description,priority,status,due_at,garment_count,laundry_service_type)
          SELECT ?1,?2,?3,?4,?5,?6,?7,(SELECT id FROM hotel_rooms WHERE service_point_id=?7 AND tenant_id=?2 AND branch_id=?3 LIMIT 1),?8,?9,?10,'pending',datetime('now','+'||?11||' minutes'),?12,?13
          WHERE EXISTS(SELECT 1 FROM branches WHERE id=?3 AND tenant_id=?2 AND active=1)`)
          .bind(taskId,point.tenant_id,point.branch_id,department,taskType,point.label,point.id,id,data.note,priority,dueMinutes,data.garmentCount??null,data.laundryServiceType??"");
        const eventInsert=DB.prepare(`INSERT INTO department_task_events(id,tenant_id,branch_id,task_id,event_type,to_status,note)
          SELECT ?1,?2,?3,?4,'task.created','pending',?5 WHERE EXISTS(SELECT 1 FROM department_tasks WHERE id=?4 AND tenant_id=?2 AND branch_id=?3)`).bind(crypto.randomUUID(),point.tenant_id,point.branch_id,taskId,data.note);
        await DB.batch([requestInsert,taskInsert,eventInsert]);
      } else await requestInsert.run();
    } catch (error) {
      const duplicate = await DB.prepare(
        "SELECT id, status, request_hash FROM service_requests WHERE tenant_id = ?1 AND idempotency_key = ?2 LIMIT 1",
      ).bind(point.tenant_id, data.idempotencyKey).first<{ id: string; status: string; request_hash: string | null }>();
      if (duplicate && duplicate.request_hash === requestHash) return { id: duplicate.id, status: duplicate.status };
      if (duplicate) throw new Error("This service request attempt was already used for a different request.", { cause: error });
      throw error;
    }
    if(point.branch_id){const event=data.requestType==="waiter"?{eventType:"waiter_call" as const,title:"Guest requested a waiter",roles:["owner","branch_manager","restaurant_manager","hotel_manager","waiter","reception"]}:data.requestType==="bill"?{eventType:"bill_request" as const,title:"Guest requested the bill",roles:["owner","branch_manager","restaurant_manager","hotel_manager","waiter","cashier","reception"]}:department==="housekeeping"?{eventType:"cleaning_request" as const,title:"New cleaning request",roles:["owner","branch_manager","hotel_manager","housekeeping"]}:department==="maintenance"?{eventType:"maintenance_request" as const,title:"New maintenance request",roles:["owner","branch_manager","hotel_manager","maintenance"]}:department==="laundry"?{eventType:"cleaning_request" as const,title:"New laundry request",roles:["owner","branch_manager","hotel_manager","laundry"]}:null;if(event){const body=data.requestType==="waiter"?`A guest at ${point.label} has called for a waiter.${data.note.trim()?` Note: ${data.note.trim()}.`:""}`:data.requestType==="bill"?`A guest at ${point.label} has requested the bill.${data.note.trim()?` Note: ${data.note.trim()}.`:""}`:`${point.label}: ${data.note.trim()||data.requestType.replaceAll("_"," ")}.`;await notifyTenantSafely(DB,{tenantId:point.tenant_id,branchId:point.branch_id,eventKey:`service:${id}`,eventType:event.eventType,title:event.title,body,href:department?"/staff/departments":"/staff/operations",roleKeys:event.roles});}}
    return { id, status: "open" as const };
  });

export const getCustomerServiceRequestStatus=createServerFn({method:"GET"}).validator(z.object({slug:slugSchema,qrToken:z.string().regex(/^[a-f0-9]{64}$/),requestId:z.string().uuid()})).handler(async({data})=>{
  const {DB}=bindings();if(!DB)throw new Error("Service request tracking is not configured.");
  const resolvedPoint=await resolveActiveQrPoint(DB,data.slug,data.qrToken);
  const point=resolvedPoint?{id:resolvedPoint.point_id,tenant_id:resolvedPoint.tenant_id}:null;
  if(!point)throw new Error("This QR location is not active.");
  const session=await getCustomerSession(DB,getRequestHeader("cookie"),point.tenant_id,point.id);if(!session)throw new Error("Your guest session has expired. Verify your email again to track this request.");
  const request=await DB.prepare(`SELECT sr.id,sr.request_type AS requestType,sr.status,sr.created_at AS createdAt,sr.updated_at AS updatedAt,
      dt.status AS workflowStatus FROM service_requests sr LEFT JOIN department_tasks dt ON dt.service_request_id=sr.id AND dt.tenant_id=sr.tenant_id
      WHERE sr.id=?1 AND sr.tenant_id=?2 AND sr.service_point_id=?3`).bind(data.requestId,point.tenant_id,point.id).first<{id:string;requestType:string;status:string;createdAt:string;updatedAt:string;workflowStatus:string|null}>();
  if(!request)throw new Error("Service request not found.");return request;
});

export const getCustomerOrderStatus = createServerFn({ method: "GET" })
  .validator(z.object({ slug: slugSchema, qrToken: z.string().regex(/^[a-f0-9]{64}$/), orderId: z.string().uuid() }))
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store, max-age=0");
    const { DB } = bindings();
    if (!DB) throw new Error("Order tracking is not configured yet.");
    const resolvedPoint=await resolveActiveQrPoint(DB,data.slug,data.qrToken);
    const point=resolvedPoint?{id:resolvedPoint.point_id,tenant_id:resolvedPoint.tenant_id}:null;
    if (!point) throw new Error("This table or room QR is not active.");
    const session = await getCustomerSession(DB, getRequestHeader("cookie"), point.tenant_id, point.id);
    if (!session) throw new Error("Your guest session has expired. Verify your email again to view this order.");
    const order = await DB.prepare(
      `SELECT id, order_number, status, total_paise, payment_status AS paymentStatus, created_at
         FROM orders
        WHERE id = ?1 AND tenant_id = ?2 AND service_point_id = ?3
        LIMIT 1`,
    ).bind(data.orderId, point.tenant_id, point.id).first<{
      id: string;
      order_number: number;
      status: "received" | "preparing" | "ready" | "served" | "cancelled";
      total_paise: number;
      paymentStatus: string;
      created_at: string;
    }>();
    if (!order) throw new Error("Order not found.");
    return order;
  });

export const getCustomerOrderHistory = createServerFn({ method:"GET" })
  .validator(z.object({ slug:slugSchema, qrToken:z.string().regex(/^[a-f0-9]{64}$/) }))
  .handler(async({data})=>{
    setResponseHeader("Cache-Control","private, no-store, max-age=0");
    const {DB,AUTH_SECRET}=bindings();
    if(!DB||!AUTH_SECRET||AUTH_SECRET.length<32)throw new Error("Order history is not configured.");
    const resolvedPoint=await resolveActiveQrPoint(DB,data.slug,data.qrToken);
    if(!resolvedPoint)throw new Error("This table or room QR is not active.");
    const session=await getCustomerSession(DB,getRequestHeader("cookie"),resolvedPoint.tenant_id,resolvedPoint.point_id);
    if(!session)throw new Error("EMAIL_VERIFICATION_REQUIRED");
    const customerKeyHash=await hashCustomerIdentity(session.email,AUTH_SECRET);
    const [tenant,orders,itemRows]=await Promise.all([
      DB.prepare("SELECT name FROM tenants WHERE id=?1 AND status='active'").bind(resolvedPoint.tenant_id).first<{name:string}>(),
      DB.prepare(`SELECT o.id,o.order_number AS orderNumber,o.status,o.payment_method AS paymentMethod,
          o.payment_status AS paymentStatus,o.total_paise AS totalPaise,o.discount_paise AS discountPaise,
          o.created_at AS createdAt,b.name AS branchName,sp.label AS tableName,sp.code AS tableCode
        FROM orders o JOIN service_points sp ON sp.id=o.service_point_id AND sp.tenant_id=o.tenant_id
        LEFT JOIN branches b ON b.id=sp.branch_id AND b.tenant_id=o.tenant_id
        WHERE o.tenant_id=?1 AND o.customer_key_hash=?2
        ORDER BY o.created_at DESC LIMIT 50`)
        .bind(resolvedPoint.tenant_id,customerKeyHash).all<{id:string;orderNumber:number;status:string;paymentMethod:string;paymentStatus:string;totalPaise:number;discountPaise:number;createdAt:string;branchName:string|null;tableName:string;tableCode:string}>(),
      DB.prepare(`SELECT oi.order_id AS orderId,oi.item_name AS itemName,oi.quantity,oi.unit_price_paise AS unitPricePaise
        FROM order_items oi JOIN orders o ON o.id=oi.order_id AND o.tenant_id=oi.tenant_id
        WHERE o.tenant_id=?1 AND o.customer_key_hash=?2
        ORDER BY oi.order_id,oi.item_name`)
        .bind(resolvedPoint.tenant_id,customerKeyHash).all<{orderId:string;itemName:string;quantity:number;unitPricePaise:number}>(),
    ]);
    if(!tenant)throw new Error("Business not found.");
    const itemsByOrder=new Map<string,{name:string;quantity:number;unitPricePaise:number}[]>();
    for(const item of itemRows.results){const items=itemsByOrder.get(item.orderId)??[];items.push({name:item.itemName,quantity:item.quantity,unitPricePaise:item.unitPricePaise});itemsByOrder.set(item.orderId,items);}
    return {restaurantName:tenant.name,orders:orders.results.map(order=>({...order,restaurantName:tenant.name,items:itemsByOrder.get(order.id)??[],duePaise:order.totalPaise-order.discountPaise}))};
  });

export const createCustomerFeedback = createServerFn({method:"POST"})
  .validator(z.object({slug:slugSchema,qrToken:z.string().regex(/^[a-f0-9]{64}$/),orderId:z.string().uuid().optional(),rating:z.number().int().min(1).max(5),feedback:z.string().trim().max(1000).default("")}))
  .handler(async({data})=>{
    assertSameOriginHeaders(getRequestHeader("origin"),getRequestHeader("host"));
    const {DB,AUTH_SECRET}=bindings();
    if(!DB||!AUTH_SECRET||AUTH_SECRET.length<32)throw new Error("Customer feedback is not configured.");
    const resolvedPoint=await resolveActiveQrPoint(DB,data.slug,data.qrToken);
    if(!resolvedPoint)throw new Error("This table or room QR is not active.");
    const session=await getCustomerSession(DB,getRequestHeader("cookie"),resolvedPoint.tenant_id,resolvedPoint.point_id);
    if(!session)throw new Error("EMAIL_VERIFICATION_REQUIRED");
    const customerKeyHash=await hashCustomerIdentity(session.email,AUTH_SECRET);
    if(data.orderId){
      const owned=await DB.prepare("SELECT 1 FROM orders WHERE id=?1 AND tenant_id=?2 AND customer_key_hash=?3").bind(data.orderId,resolvedPoint.tenant_id,customerKeyHash).first();
      if(!owned)throw new Error("This order does not belong to your verified email.");
    }
    await DB.prepare(`INSERT INTO customer_feedback(id,tenant_id,branch_id,service_point_id,order_id,customer_key_hash,rating,feedback)
      VALUES(?1,?2,?3,?4,?5,?6,?7,?8)
      ON CONFLICT(tenant_id,order_id,customer_key_hash) DO UPDATE SET rating=excluded.rating,feedback=excluded.feedback,created_at=datetime('now')`)
      .bind(crypto.randomUUID(),resolvedPoint.tenant_id,resolvedPoint.branch_id,resolvedPoint.point_id,data.orderId??null,customerKeyHash,data.rating,data.feedback).run();
    return {saved:true};
  });

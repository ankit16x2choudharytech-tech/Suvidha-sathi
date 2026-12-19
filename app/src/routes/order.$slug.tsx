import { useEffect, useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { ArrowLeft, CalendarDays, CheckCircle2, Minus, Plus, ShoppingBag, Utensils, Sparkles, WashingMachine, Wrench, BellRing, AlertCircle, History, Star, X } from "lucide-react";
import { createCustomerFeedback, createPublicOrder, createServiceRequest, getCustomerOrderHistory, getCustomerOrderStatus, getCustomerServiceRequestStatus, getPublicBusiness } from "@/lib/api/suvidha.functions";
import { createRazorpayCheckout, verifyRazorpayCheckout } from "@/lib/api/billing.functions";
import { RAZORPAY_THEME_COLOR } from "@/lib/razorpay.theme";
import { requestCustomerOtp, verifyCustomerOtp } from "@/lib/api/customer-auth.functions";
import { createGuestComplaint, getGuestComplaintStatus } from "@/lib/api/complaints.functions";
import { cancelGuestRestaurantReservation, createGuestRestaurantReservation, getGuestRestaurantReservationStatus, getPublicRestaurantBookingSettings } from "@/lib/api/reservations.functions";
import { createGroupOrderSession, getGroupOrderSession, joinGroupOrderSession, submitGroupOrder, updateGroupOrderItem } from "@/lib/api/group-order.functions";
import { getCustomerLoyalty, setCustomerMarketingConsent } from "@/lib/api/loyalty.functions";
import { GuestGames } from "@/components/guest-games";
import { restoreOfflineCart, serializeOfflineCart } from "@/lib/offline-cart";
import { startVisiblePolling } from "@/lib/adaptive-polling";

export const Route = createFileRoute("/order/$slug")({
  validateSearch: (search: Record<string, unknown>) => ({ point: typeof search.point === "string" ? search.point : "" }),
  loaderDeps: ({search}) => ({point:search.point}),
  loader: ({ params,deps }) => getPublicBusiness({ data: { slug: params.slug, qrToken:deps.point } }),
  component: PublicOrderPage,
});

type CartLine = { id: string; name: string; price_paise: number; quantity: number };
type OrderStatus = "received" | "preparing" | "ready" | "served" | "cancelled";
type GroupSnapshot = Awaited<ReturnType<typeof getGroupOrderSession>>;
type LoyaltyProfile = Awaited<ReturnType<typeof getCustomerLoyalty>>;
type CustomerHistory = Awaited<ReturnType<typeof getCustomerOrderHistory>>;
type RazorpayResponse = { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string };
type RazorpayOptions = { key: string; amount: number; currency: string; name: string; description: string; order_id: string; handler: (response: RazorpayResponse) => void | Promise<void>; modal?: { ondismiss?: () => void }; theme?: { color: string } };
declare global { interface Window { Razorpay?: new (options: RazorpayOptions) => { open: () => void } } }
function loadRazorpayCheckout(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve,reject)=>{
    const existing=document.querySelector<HTMLScriptElement>('script[data-razorpay-checkout]');
    const script=existing??document.createElement("script");
    script.src="https://checkout.razorpay.com/v1/checkout.js";script.async=true;script.dataset.razorpayCheckout="true";
    script.onload=()=>window.Razorpay?resolve():reject(new Error("Razorpay checkout could not be loaded."));
    script.onerror=()=>{script.remove();reject(new Error("Could not load Razorpay checkout. Check your connection and retry."));};
    if(!existing)document.body.appendChild(script);
  });
}
const localDate=(date:Date)=>{const d=new Date(date);d.setMinutes(d.getMinutes()-d.getTimezoneOffset());return d.toISOString().slice(0,10);};

function PublicOrderPage() {
  const { slug } = Route.useParams();
  const { point } = Route.useSearch();
  const data = Route.useLoaderData();
  const groupFeatureEnabled = false;
  const [cart, setCart] = useState<CartLine[]>([]);
  const [cartHydratedFor, setCartHydratedFor] = useState("");
  const [isOnline, setIsOnline] = useState(true);
  const cartStorageKey = "ss-cart:v1:" + slug + ":" + point;
  const attemptStorageKey = "ss-order-attempt:v1:" + slug + ":" + point;
  const storageScope = slug + ":" + point;
  const [groupSessionId,setGroupSessionId]=useState<string|null>(null);
  const [groupToken,setGroupToken]=useState<string|null>(null);
  const [groupOwner,setGroupOwner]=useState(false);
  const [groupCode,setGroupCode]=useState("");
  const [groupName,setGroupName]=useState("Guest");
  const [groupSnapshot,setGroupSnapshot]=useState<GroupSnapshot|null>(null);
  const [groupBusy,setGroupBusy]=useState(false);
  const [payment, setPayment] = useState<"pay_at_counter" | "online">("pay_at_counter");
  const [paymentPromptOpen,setPaymentPromptOpen]=useState(false);
  const [notes, setNotes] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [needsVerification, setNeedsVerification] = useState(false);
  const [customerEmail, setCustomerEmail] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [customerVerified, setCustomerVerified] = useState(false);
  const [loyaltyProfile,setLoyaltyProfile]=useState<LoyaltyProfile|null>(null);
  const [couponCode,setCouponCode]=useState("");
  const [rewardId,setRewardId]=useState("");
  const [marketingOptIn,setMarketingOptIn]=useState(false);
  const [consentBusy,setConsentBusy]=useState(false);
  const [orderNumber, setOrderNumber] = useState<number | null>(null);
  const [orderId, setOrderId] = useState<string | null>(null);
  const [orderPaymentStatus, setOrderPaymentStatus] = useState("pending");
  const [orderStatus, setOrderStatus] = useState<OrderStatus>("received");
  const [orderAttemptKey, setOrderAttemptKey] = useState<string | null>(null);
  const [historyOpen,setHistoryOpen]=useState(false);
  const [historyData,setHistoryData]=useState<CustomerHistory|null>(null);
  const [historyLoading,setHistoryLoading]=useState(false);
  const [selectedHistoryOrder,setSelectedHistoryOrder]=useState<string|null>(null);
  const [reviewRating,setReviewRating]=useState(0);
  const [reviewFeedback,setReviewFeedback]=useState("");
  const [reviewBusy,setReviewBusy]=useState(false);
  const [reviewSaved,setReviewSaved]=useState(false);
  const [serviceRequestKeys, setServiceRequestKeys] = useState<Record<string, string>>({});
  const [serviceRequestId,setServiceRequestId]=useState<string|null>(null);
  const [serviceRequestStatus,setServiceRequestStatus]=useState("open");
  const [serviceNote,setServiceNote]=useState("");
  const [laundryGarmentCount,setLaundryGarmentCount]=useState("1");
  const [laundryServiceType,setLaundryServiceType]=useState<"wash_and_iron"|"dry_clean"|"iron_only"|"express">("wash_and_iron");
  const [complaintOpen,setComplaintOpen]=useState(false);const [complaintCategory,setComplaintCategory]=useState<"wrong_order"|"missing_item"|"delayed_service"|"food_quality"|"room_issue"|"billing"|"other">("other");const [complaintDepartment,setComplaintDepartment]=useState<"kitchen"|"service"|"front_desk"|"housekeeping"|"laundry"|"maintenance"|"billing"|"other">("front_desk");const [complaintDescription,setComplaintDescription]=useState("");const [complaintId,setComplaintId]=useState<string|null>(null);const [complaintNumber,setComplaintNumber]=useState("");const [complaintStatus,setComplaintStatus]=useState("submitted");const [complaintResponse,setComplaintResponse]=useState("");const [complaintResolution,setComplaintResolution]=useState("");const [complaintAttemptKey,setComplaintAttemptKey]=useState<string|null>(null);
  const [reservationOpen,setReservationOpen]=useState(false);const [reservationForm,setReservationForm]=useState({customerName:"",date:"",time:"19:00",partySize:"2",preferredSeating:"any" as "any"|"indoor"|"outdoor"|"window"|"quiet"|"family",specialInstructions:""});const [reservationAttemptKey,setReservationAttemptKey]=useState<string|null>(null);const [reservationId,setReservationId]=useState<string|null>(null);const [reservationNumber,setReservationNumber]=useState("");const [reservationStatus,setReservationStatus]=useState("pending");const [reservationSlotInterval,setReservationSlotInterval]=useState(15);
  // Restore menu item IDs and quantities only; prices and names always come from the server menu.
  // A failed checkout additionally restores its exact request fields and idempotency key.
  /* eslint-disable react-hooks/set-state-in-effect -- hydrate browser-persisted checkout state after the server menu is available. */
  useEffect(() => {
    let restored: CartLine[] = [];
    try {
      restored = restoreOfflineCart(localStorage.getItem(cartStorageKey), data.items);
      const savedAttempt = localStorage.getItem(attemptStorageKey);
      if (savedAttempt) {
        const attempt = JSON.parse(savedAttempt) as {
          version?: number; key?: string; items?: Array<{ id?: string; quantity?: number }>;
          payment?: "pay_at_counter" | "online"; notes?: string; couponCode?: string; rewardId?: string;
        };
        if (attempt.version === 1 && typeof attempt.key === "string" &&
            Array.isArray(attempt.items) && attempt.items.length > 0 &&
            attempt.items.every((line) => data.items.some((item) => item.id === line.id) &&
              Number.isInteger(line.quantity) && Number(line.quantity) > 0 && Number(line.quantity) <= 20)) {
          restored = attempt.items.map((line) => ({ ...data.items.find((item) => item.id === line.id)!, quantity: Number(line.quantity) }));
          setPayment(attempt.payment === "online" ? "online" : "pay_at_counter");
          setNotes(typeof attempt.notes === "string" ? attempt.notes.slice(0, 500) : "");
          setCouponCode(typeof attempt.couponCode === "string" ? attempt.couponCode.slice(0, 32) : "");
          setRewardId(typeof attempt.rewardId === "string" ? attempt.rewardId : "");
          setOrderAttemptKey(attempt.key);
          setMessage("A previous order attempt may still be processing. Retry the same order to safely check its status.");
        }
      }
    } catch {
      try { localStorage.removeItem(cartStorageKey); localStorage.removeItem(attemptStorageKey); } catch { /* Storage may be unavailable. */ }
    }
    setCart(restored);
    setCartHydratedFor(storageScope);
  }, [storageScope, cartStorageKey, attemptStorageKey, data.items]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    const updateNetwork = () => setIsOnline(navigator.onLine);
    updateNetwork();
    window.addEventListener("online", updateNetwork);
    window.addEventListener("offline", updateNetwork);
    return () => {
      window.removeEventListener("online", updateNetwork);
      window.removeEventListener("offline", updateNetwork);
    };
  }, []);

  useEffect(() => {
    if (cartHydratedFor !== storageScope) return;
    try {
      localStorage.setItem(cartStorageKey, serializeOfflineCart(cart));
    } catch { /* Cart remains usable for this tab if browser storage is unavailable. */ }
  }, [cart, cartHydratedFor, storageScope, cartStorageKey]);

  useEffect(() => {
    if (cartHydratedFor !== storageScope) return;
    try {
      if (!orderAttemptKey) localStorage.removeItem(attemptStorageKey);
    } catch { /* Storage may be unavailable. */ }
  }, [orderAttemptKey, cartHydratedFor, storageScope, attemptStorageKey]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- restore the tab's saved QR group session after hydration.
  useEffect(()=>{if(!groupFeatureEnabled||!point)return;try{const saved=localStorage.getItem(`ss-group:${slug}:${point}`);if(saved){const value=JSON.parse(saved) as {sessionId:string;token:string;owner:boolean};if(value.sessionId&&value.token){setGroupSessionId(value.sessionId);setGroupToken(value.token);setGroupOwner(value.owner);}}}catch{/* Ignore invalid local group-session state. */}},[groupFeatureEnabled,slug,point]);
  useEffect(()=>{if(!groupFeatureEnabled||!point||!groupSessionId||!groupToken)return;localStorage.setItem(`ss-group:${slug}:${point}`,JSON.stringify({sessionId:groupSessionId,token:groupToken,owner:groupOwner}));let active=true;const refresh=async()=>{try{const value=await getGroupOrderSession({data:{slug,qrToken:point,sessionId:groupSessionId,participantToken:groupToken}});if(active){setGroupSnapshot(value);setGroupCode(value.joinCode);}}catch(error){if(active)setMessage(error instanceof Error?error.message:"Could not load shared cart.");}};void refresh();const stopPolling=startVisiblePolling(refresh,8000);return()=>{active=false;stopPolling();};},[groupFeatureEnabled,slug,point,groupSessionId,groupToken,groupOwner]);
  useEffect(()=>{if(!point)return;let active=true;const refresh=async()=>{try{const profile=await getCustomerLoyalty({data:{slug,qrToken:point}});if(active){setCustomerVerified(true);setNeedsVerification(false);setLoyaltyProfile(profile);setMarketingOptIn(profile.marketingOptIn);}}catch{/* No verified guest session yet; loyalty remains private until email OTP verification. */}};void refresh();if(!orderId)return()=>{active=false;};const stopPolling=startVisiblePolling(refresh,15000);return()=>{active=false;stopPolling();};},[slug,point,orderId,orderStatus]);
  const saveMarketingConsent=async()=>{if(!point)return;setConsentBusy(true);try{const result=await setCustomerMarketingConsent({data:{slug,qrToken:point,optedIn:marketingOptIn}});setLoyaltyProfile(current=>current?{...current,marketingOptIn:result.optedIn}:current);setMessage(result.optedIn?"You opted in to marketing offers.":"Marketing messages are switched off.");}catch(error){setMessage(error instanceof Error?error.message:"Could not save your consent.");}finally{setConsentBusy(false);}};
  useEffect(() => {
    if (!orderId || !point) return;
    let active = true;
    const refresh = async () => {
      try {
        const current = await getCustomerOrderStatus({ data: { slug, qrToken: point, orderId } });
        if (active) { setOrderStatus(current.status as OrderStatus); setOrderPaymentStatus(current.paymentStatus); }
      } catch {
        // Keep the last known status visible if a temporary network error occurs.
      }
    };
    void refresh();
    if (orderStatus === "cancelled" || (orderStatus === "served" && orderPaymentStatus === "paid")) return () => { active = false; };
    const stopPolling = startVisiblePolling(refresh, 15000);
    return () => { active = false; stopPolling(); };
  }, [orderId, slug, point, orderStatus, orderPaymentStatus]);
  useEffect(()=>{if(!serviceRequestId||!point)return;let active=true;const refresh=async()=>{try{const current=await getCustomerServiceRequestStatus({data:{slug,qrToken:point,requestId:serviceRequestId}});if(active)setServiceRequestStatus(current.workflowStatus??current.status);}catch{/* Keep the last visible request state during transient errors. */}};void refresh();if(["completed","cancelled"].includes(serviceRequestStatus))return()=>{active=false;};const stopPolling=startVisiblePolling(refresh,15000);return()=>{active=false;stopPolling();};},[serviceRequestId,serviceRequestStatus,slug,point]);
  useEffect(()=>{if(!complaintId||!point)return;let active=true;const refresh=async()=>{try{const current=await getGuestComplaintStatus({data:{slug,qrToken:point,complaintId}});if(active){setComplaintStatus(String(current.status));setComplaintNumber(String(current.complaintNumber));setComplaintResponse(String(current.ownerResponse??""));setComplaintResolution(String(current.resolution??""));}}catch{/* Preserve the last known state during temporary network errors. */}};void refresh();if(["resolved","closed"].includes(complaintStatus))return()=>{active=false;};const stopPolling=startVisiblePolling(refresh,20000);return()=>{active=false;stopPolling();};},[complaintId,complaintStatus,slug,point]);
  useEffect(()=>{if(!reservationOpen||!point)return;let active=true;void getPublicRestaurantBookingSettings({data:{slug,qrToken:point}}).then(result=>{if(active)setReservationSlotInterval(result.slotIntervalMinutes);}).catch(()=>{if(active)setReservationSlotInterval(15);});return()=>{active=false;};},[reservationOpen,slug,point]);
  useEffect(()=>{if(!reservationId||!point)return;let active=true;const refresh=async()=>{try{const current=await getGuestRestaurantReservationStatus({data:{slug,qrToken:point,reservationId}});if(active){setReservationStatus(String(current.status));setReservationNumber(String(current.reservationNumber));}}catch{/* Keep the last booking status visible during transient errors. */}};void refresh();if(["seated","cancelled","no_show","completed"].includes(reservationStatus))return()=>{active=false;};const stopPolling=startVisiblePolling(refresh,20000);return()=>{active=false;stopPolling();};},[reservationId,reservationStatus,slug,point]);
  const total = useMemo(() => cart.reduce((sum, item) => sum + item.price_paise * item.quantity, 0), [cart]);
  const selectedPoint = data.points.find(p=>p.qrToken===point);
  const activeChargeRule = selectedPoint?.point_type === "room" ? data.chargeRules.room : data.chargeRules.table;
  const update = async (item: { id: string; name: string; price_paise: number }, delta: number) => {
    setOrderAttemptKey(null);
    if(groupFeatureEnabled&&groupSessionId&&groupToken){const own=(groupSnapshot?.items??[]).find(line=>line.menu_item_id===item.id&&line.participant_id===groupSnapshot?.participantId);const quantity=Math.max(0,Math.min(20,(own?.quantity??0)+delta));setGroupBusy(true);try{await updateGroupOrderItem({data:{slug,qrToken:point,sessionId:groupSessionId,participantToken:groupToken,menuItemId:item.id,quantity}});const latest=await getGroupOrderSession({data:{slug,qrToken:point,sessionId:groupSessionId,participantToken:groupToken}});setGroupSnapshot(latest);}catch(error){setMessage(error instanceof Error?error.message:"Could not update shared cart.");}finally{setGroupBusy(false);}return;}
    setCart((current) => {const found=current.find((line)=>line.id===item.id);if(!found&&delta>0)return [...current,{...item,quantity:1}];return current.map((line)=>line.id===item.id?{...line,quantity:line.quantity+delta}:line).filter((line)=>line.quantity>0);});
  };
  const startGroup=async()=>{if(!point)return;const token=crypto.randomUUID();setGroupBusy(true);try{const result=await createGroupOrderSession({data:{slug,qrToken:point,displayName:groupName.trim()||"Host",ownerToken:token}});setGroupSessionId(result.sessionId);setGroupToken(token);setGroupOwner(true);setGroupCode(result.joinCode);setGroupSnapshot(null);setCart([]);setMessage("Group session created. Share the joining code with everyone at this table.");}catch(error){const detail=error instanceof Error?error.message:"Could not create group session.";if(detail.includes("EMAIL_VERIFICATION_REQUIRED")){setCustomerVerified(false);setNeedsVerification(true);setMessage("Verify your email before creating a group order.");}else setMessage(detail);}finally{setGroupBusy(false);}};
  const joinGroup=async()=>{if(!point||!/^\d{8}$/.test(groupCode))return;const token=crypto.randomUUID();setGroupBusy(true);try{const result=await joinGroupOrderSession({data:{slug,qrToken:point,joinCode:groupCode,displayName:groupName.trim()||"Guest",participantToken:token}});setGroupSessionId(result.sessionId);setGroupToken(token);setGroupOwner(false);setGroupSnapshot(null);setCart([]);setMessage("You joined the shared table order.");}catch(error){setMessage(error instanceof Error?error.message:"Could not join group session.");}finally{setGroupBusy(false);}};
  const leaveGroup=()=>{localStorage.removeItem(`ss-group:${slug}:${point}`);setGroupSessionId(null);setGroupToken(null);setGroupOwner(false);setGroupSnapshot(null);setGroupCode("");setMessage("You left the shared cart. The table session remains available to other participants.");};
  const startOnlinePayment = async (id: string, number: number) => {
    if (!point) throw new Error("Scan your table QR again to continue payment.");
    const checkout = await createRazorpayCheckout({ data: { slug, qrToken: point, orderId: id } });
    await loadRazorpayCheckout();
    if (!window.Razorpay) throw new Error("Razorpay checkout is unavailable in this browser.");
    const instance = new window.Razorpay({
      key: checkout.keyId, amount: checkout.amountPaise, currency: checkout.currency,
      name: checkout.businessName, description: `Order #${number}`, order_id: checkout.razorpayOrderId,
      theme: { color: RAZORPAY_THEME_COLOR },
      handler: async (response) => {
        setBusy(true);setMessage("Verifying payment with Razorpay…");
        try {
          const verified = await verifyRazorpayCheckout({ data: { slug, qrToken: point, orderId: id, razorpayOrderId: response.razorpay_order_id, razorpayPaymentId: response.razorpay_payment_id, razorpaySignature: response.razorpay_signature } });
          if (verified.verified) { setOrderPaymentStatus("paid");setMessage(`Payment verified for order #${number}. Your receipt is ready with the restaurant.`); }
          else { setOrderPaymentStatus(verified.paymentStatus);setMessage(verified.message); }
        } catch (error) { setMessage(error instanceof Error ? error.message : "Payment verification is pending. Keep this page open while the signed webhook is processed."); }
        finally { setBusy(false); }
      },
      modal: { ondismiss: () => setMessage(`Order #${number} is placed, but payment is still pending. You can safely retry payment below.`) },
    });
    instance.open();
  };

  const placeOrder = async (paymentChoice: "pay_at_counter" | "online" = payment) => {
    if (!point || (!cart.length && !(groupFeatureEnabled&&groupSessionId&&groupOwner&&groupSnapshot?.items.length))) return;
    setBusy(true); setMessage("Sending your order to the restaurant…");
    try {
      const idempotencyKey = orderAttemptKey ?? crypto.randomUUID();
      setOrderAttemptKey(idempotencyKey);
      if (!(groupFeatureEnabled&&groupSessionId&&groupToken&&groupOwner)) {
        try {
          localStorage.setItem(attemptStorageKey, JSON.stringify({
            version: 1, key: idempotencyKey,
            items: cart.map((item) => ({ id: item.id, quantity: item.quantity })),
            payment: paymentChoice, notes, couponCode, rewardId,
          }));
        } catch { /* Server idempotency still protects retries within this tab. */ }
      }
      const result = groupFeatureEnabled&&groupSessionId&&groupToken&&groupOwner
        ? await submitGroupOrder({data:{slug,qrToken:point,sessionId:groupSessionId,ownerToken:groupToken,paymentMethod:paymentChoice,notes,couponCode,rewardId:rewardId||undefined,idempotencyKey}})
        : await createPublicOrder({ data: { slug, qrToken: point, paymentMethod: paymentChoice, notes, couponCode, rewardId:rewardId||undefined, idempotencyKey, items: cart.map((item) => ({ menuItemId: item.id, quantity: item.quantity })) } });
      const chargesPaise = "chargesPaise" in result && typeof result.chargesPaise === "number" ? result.chargesPaise : 0; setOrderNumber(result.orderNumber); setOrderId(result.id); setOrderStatus(result.status as OrderStatus); setOrderPaymentStatus("pending"); setCart([]); setOrderAttemptKey(null);setCouponCode("");setRewardId("");setMessage(`Order #${result.orderNumber} placed. ${chargesPaise ? `Service / room delivery charge: ₹${(chargesPaise/100).toFixed(2)}. ` : ""}Payable after discounts: ₹${((result.duePaise??result.totalPaise)/100).toFixed(2)}.`);
      if(paymentChoice==="online") { try { await startOnlinePayment(result.id,result.orderNumber); } catch(error) { setMessage(`Order #${result.orderNumber} is placed, but checkout did not open: ${error instanceof Error?error.message:"Please retry payment below."}`); } }
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Could not place your order.";
      if (!navigator.onLine) setMessage("Connection lost. Your cart is saved on this device. Reconnect, then retry the same order; it has not been confirmed.");
      else if (detail.includes("EMAIL_VERIFICATION_REQUIRED")) { setCustomerVerified(false); setNeedsVerification(true); setMessage("Verify your email once to place your first order, service request or request a table reservation."); }
      else setMessage(detail + " The order is not confirmed on this screen. If the request may have reached the restaurant, retry this same order safely instead of creating a new one.");
    }
    finally { setBusy(false); }
  };
  const submit = () => setPaymentPromptOpen(true);
  const sendCode = async () => {
    if (!point || !customerEmail.trim()) return;
    setBusy(true); setMessage("");
    try {
      await requestCustomerOtp({ data: { slug, qrToken: point, email: customerEmail.trim() } });
      setOtpSent(true); setMessage("Verification code sent. It expires in 5 minutes.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not send verification code."); }
    finally { setBusy(false); }
  };
  const verifyCode = async () => {
    if (!point || !customerEmail.trim() || !/^\d{6}$/.test(otpCode)) return;
    setBusy(true); setMessage("");
    try {
      await verifyCustomerOtp({ data: { slug, qrToken: point, email: customerEmail.trim(), code: otpCode } });
      setCustomerVerified(true); setNeedsVerification(false);void getCustomerLoyalty({data:{slug,qrToken:point}}).then(profile=>{setLoyaltyProfile(profile);setMarketingOptIn(profile.marketingOptIn);}).catch(()=>{});setMessage("Email verified. Your loyalty account is ready.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not verify your email."); }
    finally { setBusy(false); }
  };
  const loadHistory=async()=>{
    if(!point)return;
    setHistoryOpen(true);setHistoryLoading(true);
    try{
      const result=await getCustomerOrderHistory({data:{slug,qrToken:point}});
      setHistoryData(result);setSelectedHistoryOrder(result.orders[0]?.id??null);setCustomerVerified(true);
    }catch(error){
      const detail=error instanceof Error?error.message:"Could not load order history.";
      if(detail.includes("EMAIL_VERIFICATION_REQUIRED")){setHistoryOpen(false);setCustomerVerified(false);setNeedsVerification(true);setMessage("Verify your email once to view your order history.");}
      else setMessage(detail);
    }finally{setHistoryLoading(false);}
  };
  const submitFeedback=async()=>{
    if(!point||!orderId||reviewRating<1)return;
    setReviewBusy(true);
    try{
      await createCustomerFeedback({data:{slug,qrToken:point,orderId,rating:reviewRating,feedback:reviewFeedback}});
      setReviewSaved(true);setMessage("Thank you. Your feedback has been saved.");
    }catch(error){setMessage(error instanceof Error?error.message:"Could not save your feedback.");}
    finally{setReviewBusy(false);}
  };
  const submitComplaint=async()=>{if(!point||complaintDescription.trim().length<5)return;const idempotencyKey=complaintAttemptKey??crypto.randomUUID();setComplaintAttemptKey(idempotencyKey);setBusy(true);setMessage("");try{const result=await createGuestComplaint({data:{slug,qrToken:point,category:complaintCategory,description:complaintDescription.trim(),department:complaintDepartment,orderId:orderId??undefined,idempotencyKey}});setComplaintAttemptKey(null);setComplaintId(result.id);setComplaintNumber(result.complaintNumber);setComplaintStatus(result.status);setComplaintDescription("");setComplaintOpen(false);setMessage(`Complaint ${result.complaintNumber} submitted. You can track its status below.`);}catch(error){const detail=error instanceof Error?error.message:"Could not submit complaint.";if(detail.includes("EMAIL_VERIFICATION_REQUIRED")){setCustomerVerified(false);setNeedsVerification(true);setMessage("Verify your email once to submit your first complaint.");}else setMessage(detail);}finally{setBusy(false);}};
  const submitReservation=async()=>{if(!point||!reservationForm.customerName.trim())return;const idempotencyKey=reservationAttemptKey??crypto.randomUUID();setReservationAttemptKey(idempotencyKey);setBusy(true);setMessage("");try{const reservationAt=new Date(`${reservationForm.date}T${reservationForm.time}`).toISOString();const result=await createGuestRestaurantReservation({data:{slug,qrToken:point,customerName:reservationForm.customerName.trim(),reservationAt,partySize:Number(reservationForm.partySize),preferredSeating:reservationForm.preferredSeating,specialInstructions:reservationForm.specialInstructions,idempotencyKey}});setReservationId(result.id);setReservationNumber(result.reservationNumber);setReservationStatus(result.status);setReservationAttemptKey(null);setReservationOpen(false);setMessage(`Reservation ${result.reservationNumber} requested. The restaurant will confirm it.`);}catch(error){const detail=error instanceof Error?error.message:"Could not request a reservation.";if(detail.includes("EMAIL_VERIFICATION_REQUIRED")){setCustomerVerified(false);setNeedsVerification(true);setMessage("Verify your email to submit and track this reservation.");}else setMessage(detail);}finally{setBusy(false);}};
  const cancelReservation=async()=>{if(!reservationId||!point)return;setBusy(true);try{await cancelGuestRestaurantReservation({data:{slug,qrToken:point,reservationId}});setReservationStatus("cancelled");setMessage("Your reservation has been cancelled.");}catch(error){setMessage(error instanceof Error?error.message:"Could not cancel reservation.");}finally{setBusy(false);}};
  const request = async (requestType: "waiter" | "cleaning" | "bill" | "towels" | "laundry" | "reception" | "maintenance" | "checkout") => {
    if (!point) { setMessage("Please scan the QR code placed at your table."); return; }
    setBusy(true); setMessage("");
    try {
      const idempotencyKey = serviceRequestKeys[requestType] ?? crypto.randomUUID();
      setServiceRequestKeys((current) => ({ ...current, [requestType]: idempotencyKey }));
      const result=await createServiceRequest({ data: { slug, qrToken: point, requestType, note: serviceNote, ...(requestType==="laundry"?{garmentCount:Number(laundryGarmentCount),laundryServiceType}:{}), idempotencyKey } });
      setServiceRequestId(result.id);setServiceRequestStatus(result.status);setServiceRequestKeys((current) => { const next = { ...current }; delete next[requestType]; return next; });
      setMessage("Your request has been sent to the team.");
    }
    catch (error) {
      const detail = error instanceof Error ? error.message : "Could not send request.";
      if (detail.includes("EMAIL_VERIFICATION_REQUIRED")) { setCustomerVerified(false); setNeedsVerification(true); setMessage("Verify your email once to place your first order, service request or request a table reservation."); }
      else setMessage(detail);
    }
    finally { setBusy(false); }
  };

  if (!data.business) return <div className="ss-order-page"><div className="ss-order-empty"><Utensils size={30}/><h1>Business not found</h1><p>This QR menu may be inactive or the link may be incorrect.</p><a href="/">Visit Suvidha Sathi</a></div></div>;
  if (!selectedPoint) return <div className="ss-order-page"><div className="ss-order-empty"><Utensils size={30}/><h1>QR code unavailable</h1><p>This QR code is invalid, expired, deactivated, or no longer assigned to an active table or room. Please ask the staff for a fresh QR code.</p><a href="/">Visit Suvidha Sathi</a></div></div>;
  if (orderNumber !== null) {
    const statusLabel = { received: "Order received", preparing: "Being prepared", ready: "Ready to serve", served: "Served", cancelled: "Cancelled" }[orderStatus];
    return <div className="ss-order-page"><div className="ss-order-success"><CheckCircle2 size={42}/><small>ORDER #{orderNumber}</small><h1>Thank you!</h1><p>Your order has been sent to the team.</p><div className={`ss-order-tracking ss-status-${orderStatus}`}><span>LIVE ORDER STATUS</span><b>{statusLabel}</b><small>{orderStatus === "served" || orderStatus === "cancelled" ? "This order is complete." : "This status refreshes automatically every 15 seconds."}</small></div><div className={`ss-order-tracking ss-service-tracking`}><span>PAYMENT STATUS</span><b>{orderPaymentStatus.toUpperCase()}</b><small>{orderPaymentStatus === "paid" ? "Payment is verified by the gateway." : payment === "online" ? "Do not close the page until payment is confirmed. You can retry checkout safely." : "Pay at the counter when your order is ready."}</small>{payment === "online" && orderPaymentStatus !== "paid" && orderId && <button type="button" disabled={busy} onClick={()=>void (async()=>{setBusy(true);try{await startOnlinePayment(orderId,orderNumber);}catch(error){setMessage(error instanceof Error?error.message:"Could not reopen checkout.");}finally{setBusy(false);}})()}>{busy?"Opening checkout…":"Pay securely with Razorpay"}</button>}</div>
      <section className="ss-order-post-section"><div><span>PLAY & ENJOY</span><h2>Make the wait fun</h2><p>Games are separate from your order and never change totals or payment status.</p></div><GuestGames slug={slug} qrToken={point}/></section>
      <section className="ss-order-post-section ss-order-review"><div><span>RATE YOUR EXPERIENCE</span><h2>How was your visit?</h2><p>Choose a rating and optionally leave feedback for the restaurant.</p></div><div className="ss-order-stars">{[1,2,3,4,5].map(rating=><button type="button" key={rating} aria-label={`${rating} stars`} className={reviewRating>=rating?"is-active":""} onClick={()=>{setReviewRating(rating);setReviewSaved(false);}}><Star size={24} fill={reviewRating>=rating?"currentColor":"none"}/></button>)}</div><textarea value={reviewFeedback} maxLength={1000} onChange={event=>{setReviewFeedback(event.target.value);setReviewSaved(false);}} placeholder="Optional feedback for the restaurant"/><button type="button" className="ss-order-submit" disabled={reviewBusy||reviewRating<1} onClick={()=>void submitFeedback()}>{reviewBusy?"Saving…":reviewSaved?"Feedback saved":"Save feedback"}</button>{data.googleReviewUrl&&<a className="ss-order-google-review" href={data.googleReviewUrl} target="_blank" rel="noopener noreferrer">Review Us on Google <ArrowLeft size={15}/></a>}<small className="ss-order-review-note">Google review opens on Google's website. The platform does not submit reviews for you.</small></section>
      <button type="button" className="ss-order-submit" onClick={()=>setComplaintOpen(v=>!v)}><AlertCircle size={15}/> Report a problem with this order</button>{complaintOpen&&<div className="ss-complaint-guest-form"><label className="ss-order-label">Issue type</label><select value={complaintCategory} onChange={e=>{setComplaintCategory(e.target.value as typeof complaintCategory);setComplaintAttemptKey(null);}}><option value="wrong_order">Wrong order</option><option value="missing_item">Missing item</option><option value="delayed_service">Delayed service</option><option value="food_quality">Food quality</option><option value="room_issue">Room issue</option><option value="billing">Billing problem</option><option value="other">Other</option></select><label className="ss-order-label">Department</label><select value={complaintDepartment} onChange={e=>{setComplaintDepartment(e.target.value as typeof complaintDepartment);setComplaintAttemptKey(null);}}><option value="front_desk">Front desk</option><option value="kitchen">Kitchen</option><option value="service">Service team</option><option value="housekeeping">Housekeeping</option><option value="laundry">Laundry</option><option value="maintenance">Maintenance</option><option value="billing">Billing</option><option value="other">Other</option></select><label className="ss-order-label">Describe the problem</label><textarea minLength={5} maxLength={2000} value={complaintDescription} onChange={e=>{setComplaintDescription(e.target.value);setComplaintAttemptKey(null);}} placeholder="Tell us what went wrong…"/><button type="button" disabled={busy||complaintDescription.trim().length<5} onClick={()=>void submitComplaint()}>{busy?"Submitting…":"Submit complaint"}</button></div>}{complaintId&&<div className="ss-order-tracking ss-service-tracking"><span>COMPLAINT {complaintNumber}</span><b>{complaintStatus.replaceAll("_"," ").toUpperCase()}</b>{complaintResponse&&<p>{complaintResponse}</p>}{complaintResolution&&<p>Resolution: {complaintResolution}</p>}</div>}<a href={`/order/${slug}?point=${encodeURIComponent(point)}`}>Place another order <ArrowLeft size={15}/></a>{message&&<p className="ss-order-message">{message}</p>}</div></div>;
  }

  return <div className="ss-order-page"><header className="ss-order-header"><a href="/" className="ss-order-logo"><span className="ss-brand-mark"><Utensils size={17}/></span><span>{data.business.name}<small>Powered by Suvidha Sathi</small></span></a><div className="ss-order-header-actions"><button type="button" onClick={()=>void loadHistory()}><History size={14}/> Order history</button><span className="ss-order-point">{selectedPoint ? `${selectedPoint.point_type.toUpperCase()} · ${selectedPoint.label}` : "QR NOT ACTIVE"}</span></div></header>
    <div className="ss-order-intro"><span className="ss-eyebrow">DIGITAL MENU & SERVICE</span><h1>Good food.<br/><em>Good moments.</em></h1><p>Browse the menu, add your favourites and send your order straight to our team.</p></div>
    {!point && <div className="ss-order-warning">Scan the QR code placed at your table to place an order.</div>}
    <div className={`ss-network-status ${isOnline ? "is-online" : "is-offline"}`} role="status" aria-live="polite">
      <span className="ss-network-dot" />
      <span>{isOnline ? "Connection available" : "You're offline — your cart is saved on this device."}</span>
      {!isOnline && <small>Orders and payments cannot be completed offline. Please reconnect or ask the staff at the counter for help.</small>}
    </div>
    {groupFeatureEnabled&&data.business.kind!=="hotel"&&point&&<section className="ss-group-panel"><div><b>Order together</b><small>Everyone at this table can add items to one shared cart.</small></div>{groupSessionId&&groupSnapshot?<><div className="ss-group-session-meta"><span>JOIN CODE <b>{groupCode||"ACTIVE"}</b></span><span>{groupSnapshot.participants.length}/20 joined</span><span>{groupSnapshot.status.toUpperCase()}</span></div><div className="ss-group-people">{groupSnapshot.participants.map(person=><span key={person.id}>{person.display_name}{person.is_owner?" · Host":""}</span>)}</div>{groupOwner&&groupSnapshot.status==="open"&&<small>You control when the consolidated order is submitted.</small>}<button type="button" onClick={leaveGroup} disabled={groupBusy}>Leave shared cart</button></>:<><label>Your name<input value={groupName} maxLength={40} onChange={e=>setGroupName(e.target.value)}/></label><button type="button" disabled={groupBusy||!point} onClick={()=>void startGroup()}>{groupBusy?"Please wait…":"Start a group order"}</button><div className="ss-group-join"><input inputMode="numeric" maxLength={8} value={groupCode} onChange={e=>setGroupCode(e.target.value.replace(/\D/g,"").slice(0,8))} placeholder="8-digit joining code"/><button type="button" disabled={groupBusy||groupCode.length!==8} onClick={()=>void joinGroup()}>Join group</button></div></>}</section>}
    <div className="ss-order-layout"><section className="ss-menu-list"><div className="ss-order-section-title"><h2>Today's menu</h2><span>{data.items.length} items</span></div>{data.items.map((item) => {const count = groupFeatureEnabled&&groupSessionId ? (groupSnapshot?.items??[]).find(line=>line.menu_item_id===item.id&&line.participant_id===groupSnapshot?.participantId)?.quantity??0 : cart.find((line) => line.id === item.id)?.quantity ?? 0;return <article className="ss-menu-item" key={item.id}><div><b>{item.name}</b><p>{item.description}</p><strong>₹{(item.price_paise / 100).toFixed(0)}</strong></div><div className="ss-menu-add">{count ? <><button onClick={() => update(item,-1)} aria-label="Remove one"><Minus size={14}/></button><b>{count}</b><button onClick={() => update(item,1)} aria-label="Add one"><Plus size={14}/></button></> : <button onClick={() => update(item,1)}>ADD <Plus size={13}/></button>}</div></article>})}{!data.items.length && <p className="ss-order-empty-text">The menu is being updated. Please check back soon.</p>}</section>
      <aside className="ss-cart"><h2><ShoppingBag size={18}/> Your order</h2>{groupFeatureEnabled&&groupSessionId ? ((groupSnapshot?.items??[]).length ? (groupSnapshot?.items??[]).map(item=><div className="ss-cart-line" key={item.id}><span>{item.quantity} × {item.item_name}<small>Added by {item.contributor_name}</small></span><b>₹{(item.unit_price_paise*item.quantity/100).toFixed(0)}</b></div>) : <p className="ss-cart-empty">Your shared cart is waiting for items.</p>) : cart.length ? cart.map((item) => <div className="ss-cart-line" key={item.id}><span>{item.quantity} × {item.name}</span><b>₹{(item.price_paise * item.quantity / 100).toFixed(0)}</b></div>) : <p className="ss-cart-empty">Your cart is waiting for something delicious.</p>}<div className="ss-cart-total"><span>Items subtotal</span><b>₹{((groupFeatureEnabled&&groupSessionId?groupSnapshot?.totalPaise??0:total) / 100).toFixed(0)}</b></div><small className="ss-cart-empty">Final bill may include applicable discounts and tax, calculated when you place the order.</small>{activeChargeRule?.enabled&&<small className="ss-cart-empty">{selectedPoint?.point_type==="room"?"Room service / delivery charge":"Service charge"}: {activeChargeRule.mode==="fixed"?`₹${(activeChargeRule.value/100).toFixed(2)} fixed`:`${(activeChargeRule.value/100).toFixed(2)}% of discounted items subtotal`}. Included in the final bill.</small>}<label className="ss-order-label">Special instructions</label><textarea value={notes} onChange={(event) => { setNotes(event.target.value); setOrderAttemptKey(null); }} placeholder="Any preferences? (optional)"/>{(!groupFeatureEnabled||!groupSessionId||groupOwner)&&<details className="ss-order-more"><summary>Rewards & offers</summary><section className="ss-guest-loyalty"><div className="ss-guest-loyalty-head"><span>✦</span><div><b>Rewards & offers</b><small>{customerVerified?`${loyaltyProfile?.pointsBalance??0} loyalty points available`:"Verify your email to access loyalty points"}</small></div></div>{customerVerified&&<><label className="ss-order-label">Coupon code</label><input value={couponCode} onChange={e=>{setCouponCode(e.target.value.toUpperCase().slice(0,32));setOrderAttemptKey(null);}} placeholder="Enter coupon code" autoCapitalize="characters"/><label className="ss-order-label">Redeem a reward</label><select value={rewardId} onChange={e=>{setRewardId(e.target.value);setOrderAttemptKey(null);}}><option value="">No reward selected</option>{(loyaltyProfile?.rewards??[]).map(reward=><option key={reward.id} value={reward.id} disabled={reward.pointsCost>(loyaltyProfile?.pointsBalance??0)}>{reward.name} · {reward.pointsCost} points · ₹{(reward.discountPaise/100).toFixed(0)} off</option>)}</select><label className="ss-loyalty-consent"><input type="checkbox" checked={marketingOptIn} onChange={e=>setMarketingOptIn(e.target.checked)}/><span>I agree to receive promotional offers and marketing messages. This is optional and separate from order updates.</span></label><button type="button" className="ss-loyalty-consent-save" disabled={consentBusy||marketingOptIn===(loyaltyProfile?.marketingOptIn??false)} onClick={()=>void saveMarketingConsent()}>{consentBusy?"Saving…":"Save marketing preference"}</button>{(loyaltyProfile?.visits.length??0)>0&&<div className="ss-guest-visits"><b>Recent visits</b>{loyaltyProfile?.visits.slice(0,5).map(visit=><span key={visit.id}>Order #{visit.orderNumber} · {visit.branchName??"Branch"} · ₹{(visit.netPaise/100).toFixed(0)} · {visit.pointsEarned} points</span>)}</div>}{(loyaltyProfile?.ledger.length??0)>0&&<div className="ss-guest-visits"><b>Points activity</b>{loyaltyProfile?.ledger.slice(0,5).map((entry,index)=><span key={`${entry.entryType}-${entry.createdAt}-${index}`}>{entry.pointsDelta>0?"+":""}{entry.pointsDelta} points · {entry.description}</span>)}</div>}</>}</section></details>}<button className="ss-order-submit" disabled={!(groupFeatureEnabled&&groupSessionId ? groupOwner&&groupSnapshot?.items.length&&groupSnapshot.status==="open" : cart.length) || !point || busy || groupBusy || !isOnline} onClick={submit}>{busy ? "Sending…" : !isOnline ? "Waiting for connection" : orderAttemptKey ? "Retry order safely" : "Place order"} <ArrowLeft size={16}/></button>{paymentPromptOpen&&<div className="ss-order-modal-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget)setPaymentPromptOpen(false)}}><section className="ss-order-payment-modal" role="dialog" aria-modal="true" aria-label="Choose payment preference"><button type="button" className="ss-order-modal-close" onClick={()=>setPaymentPromptOpen(false)} aria-label="Close payment choice"><X size={18}/></button><span>PAYMENT PREFERENCE</span><h2>How would you like to pay?</h2><p>Online payment is verified securely by Razorpay. Cash orders are sent immediately with payment pending.</p><button type="button" disabled={!data.onlinePaymentsEnabled||!selectedPoint?.branch_id||busy} onClick={()=>{setPayment("online");setPaymentPromptOpen(false);void placeOrder("online");}}><b>Online payment</b><small>UPI, cards and net banking · Razorpay</small></button><button type="button" disabled={busy} onClick={()=>{setPayment("pay_at_counter");setPaymentPromptOpen(false);void placeOrder("pay_at_counter");}}><b>Cash payment</b><small>Place order now · pay at the counter</small></button>{(!data.onlinePaymentsEnabled||!selectedPoint?.branch_id)&&<small className="ss-order-modal-note">Online payment is not configured for this restaurant/branch.</small>}</section></div>}{needsVerification && !customerVerified && <div className="ss-verify-panel"><label className="ss-order-label" htmlFor="ss-customer-email">Email verification</label><input id="ss-customer-email" type="email" autoComplete="email" disabled={customerVerified} value={customerEmail} onChange={(event) => { setCustomerEmail(event.target.value); setOtpSent(false); setOtpCode(""); }} placeholder="you@example.com"/><small>We use this to verify your first order, service request or table reservation.</small>{otpSent && <><input aria-label="Six-digit verification code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={otpCode} onChange={(event) => setOtpCode(event.target.value.replace(/\D/g, "").slice(0,6))} placeholder="6-digit code"/><button type="button" className="ss-verify-resend" disabled={busy || !customerEmail.includes("@")} onClick={sendCode}>Resend code</button></>}<button type="button" disabled={busy || !customerEmail.includes("@")} onClick={otpSent ? verifyCode : sendCode}>{busy ? "Please wait…" : otpSent ? "Verify email" : "Send verification code"}</button></div>}{message && <p className="ss-order-message">{message}</p>}
      {!isOnline && <p className="ss-network-fallback">Manual fallback: please show your cart to the restaurant or hotel staff. Do not make an online payment until the connection is restored.</p>}<details className="ss-order-more"><summary>More guest services</summary><div className="ss-order-quick"><span>NEED SOMETHING ELSE?</span>{data.business.kind==="hotel"?<><label className="ss-order-label">Request details (optional)</label><textarea value={serviceNote} onChange={e=>{setServiceNote(e.target.value);setServiceRequestKeys({});}} placeholder="Tell the team what you need…"/><button disabled={busy} onClick={()=>request("towels")}><Sparkles size={14}/> Fresh towels / housekeeping</button><div className="ss-laundry-request"><label>Garments<input type="number" min="1" max="100" value={laundryGarmentCount} onChange={e=>{setLaundryGarmentCount(e.target.value);setServiceRequestKeys(current=>{const next={...current};delete next.laundry;return next;});}}/></label><label>Service<select value={laundryServiceType} onChange={e=>{setLaundryServiceType(e.target.value as typeof laundryServiceType);setServiceRequestKeys(current=>{const next={...current};delete next.laundry;return next;});}}><option value="wash_and_iron">Wash & iron</option><option value="dry_clean">Dry clean</option><option value="iron_only">Iron only</option><option value="express">Express</option></select></label><button disabled={busy||Number(laundryGarmentCount)<1} onClick={()=>request("laundry")}><WashingMachine size={14}/> Request laundry</button></div><button disabled={busy} onClick={()=>request("maintenance")}><Wrench size={14}/> Report room issue</button><button disabled={busy} onClick={()=>request("reception")}><BellRing size={14}/> Call reception</button><button disabled={busy} onClick={()=>request("checkout")}>Request checkout</button></>:<><button disabled={busy} onClick={() => request("waiter")}>Call waiter</button><button disabled={busy} onClick={() => request("cleaning")}>Table cleaning</button><button disabled={busy} onClick={() => request("bill")}>Request bill</button>{selectedPoint?.point_type==="table"&&<button type="button" disabled={busy} onClick={()=>setReservationOpen(v=>!v)}><CalendarDays size={14}/> Reserve a table</button>}</>}</div></details>{reservationOpen&&<div className="ss-restaurant-booking-form"><h3>Request a table reservation</h3><p>Choose a time at least 30 minutes ahead in {reservationSlotInterval}-minute slots. Your booking remains pending until the restaurant confirms it.</p><label>Customer name<input required minLength={2} maxLength={120} value={reservationForm.customerName} onChange={e=>{setReservationForm({...reservationForm,customerName:e.target.value});setReservationAttemptKey(null);}} placeholder="Your name"/></label><div className="ss-reservation-guest-grid"><label>Date<input required type="date" value={reservationForm.date} onChange={e=>{setReservationForm({...reservationForm,date:e.target.value});setReservationAttemptKey(null);}}/></label><label>Time<input required type="time" step={String(reservationSlotInterval*60)} value={reservationForm.time} onChange={e=>{setReservationForm({...reservationForm,time:e.target.value});setReservationAttemptKey(null);}}/></label></div><label>Party size<select value={reservationForm.partySize} onChange={e=>{setReservationForm({...reservationForm,partySize:e.target.value});setReservationAttemptKey(null);}}>{Array.from({length:20},(_,i)=>i+1).map(n=><option key={n} value={String(n)}>{n} {n===1?"guest":"guests"}</option>)}</select></label><label>Preferred seating<select value={reservationForm.preferredSeating} onChange={e=>{setReservationForm({...reservationForm,preferredSeating:e.target.value as typeof reservationForm.preferredSeating});setReservationAttemptKey(null);}}><option value="any">No preference</option><option value="indoor">Indoor</option><option value="outdoor">Outdoor</option><option value="window">Window</option><option value="quiet">Quiet area</option><option value="family">Family seating</option></select></label><label>Special instructions<textarea maxLength={1000} rows={3} value={reservationForm.specialInstructions} onChange={e=>{setReservationForm({...reservationForm,specialInstructions:e.target.value});setReservationAttemptKey(null);}} placeholder="Accessibility, high chair, occasion…"/></label><button type="button" className="ss-order-submit" disabled={busy||reservationForm.customerName.trim().length<2||!reservationForm.date||!reservationForm.time} onClick={()=>void submitReservation()}>{busy?"Submitting…":"Request reservation"}<CalendarDays size={15}/></button></div>}{reservationId&&<div className="ss-order-tracking ss-service-tracking"><span>RESERVATION {reservationNumber}</span><b>{reservationStatus.replaceAll("_"," ").toUpperCase()}</b><small>{reservationStatus==="pending"?"Waiting for restaurant confirmation.":reservationStatus==="confirmed"?"Your booking is confirmed.":`Booking status: ${reservationStatus.replaceAll("_"," ")}.`}</small>{["pending","confirmed"].includes(reservationStatus)&&<button type="button" onClick={()=>void cancelReservation()} disabled={busy}>Cancel reservation</button>}</div>}<button type="button" disabled={busy||!point} onClick={()=>setComplaintOpen(v=>!v)}><AlertCircle size={14}/> Report a problem</button>{complaintOpen&&<div className="ss-complaint-guest-form"><label className="ss-order-label">Issue type</label><select value={complaintCategory} onChange={e=>{setComplaintCategory(e.target.value as typeof complaintCategory);setComplaintAttemptKey(null);}}><option value="wrong_order">Wrong order</option><option value="missing_item">Missing item</option><option value="delayed_service">Delayed service</option><option value="food_quality">Food quality</option><option value="room_issue">Room issue</option><option value="billing">Billing problem</option><option value="other">Other</option></select><label className="ss-order-label">Department</label><select value={complaintDepartment} onChange={e=>{setComplaintDepartment(e.target.value as typeof complaintDepartment);setComplaintAttemptKey(null);}}><option value="front_desk">Front desk</option><option value="kitchen">Kitchen</option><option value="service">Service team</option><option value="housekeeping">Housekeeping</option><option value="laundry">Laundry</option><option value="maintenance">Maintenance</option><option value="billing">Billing</option><option value="other">Other</option></select><label className="ss-order-label">Describe the problem</label><textarea minLength={5} maxLength={2000} value={complaintDescription} onChange={e=>{setComplaintDescription(e.target.value);setComplaintAttemptKey(null);}} placeholder="Tell us what went wrong…"/><button type="button" disabled={busy||complaintDescription.trim().length<5} onClick={()=>void submitComplaint()}>{busy?"Submitting…":"Submit complaint"}</button></div>}{complaintId&&<div className="ss-order-tracking ss-service-tracking"><span>COMPLAINT {complaintNumber}</span><b>{complaintStatus.replaceAll("_"," ").toUpperCase()}</b><small>We will update this status automatically. Keep this page open to track.</small>{complaintResponse&&<p>{complaintResponse}</p>}{complaintResolution&&<p>Resolution: {complaintResolution}</p>}</div>}{serviceRequestId&&<div className="ss-order-tracking ss-service-tracking"><span>LIVE SERVICE REQUEST</span><b>{{open:"Pending",pending:"Pending",assigned:"Assigned",acknowledged:"Acknowledged",in_progress:"Work in progress",completed:"Completed",cancelled:"Cancelled",escalated:"Escalated"}[serviceRequestStatus]??serviceRequestStatus.replaceAll("_"," ")}</b><small>Updates automatically every 15 seconds. Keep this page open to track.</small></div>}</aside>
    </div>{historyOpen&&<div className="ss-order-modal-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget)setHistoryOpen(false)}}><section className="ss-order-history-modal" role="dialog" aria-modal="true" aria-label="Order history"><button type="button" className="ss-order-modal-close" onClick={()=>setHistoryOpen(false)} aria-label="Close order history"><X size={18}/></button><span>YOUR ORDERS</span><h2>Order history</h2>{historyLoading?<p>Loading your order history…</p>:historyData?.orders.length?<div className="ss-order-history-grid"><div className="ss-order-history-list">{historyData.orders.map(order=><button type="button" key={order.id} className={selectedHistoryOrder===order.id?"is-selected":""} onClick={()=>setSelectedHistoryOrder(order.id)}><b>Order #{order.orderNumber}</b><span>{order.tableName} · {new Date(order.createdAt).toLocaleDateString()}</span><small>{order.status.replaceAll("_"," ").toUpperCase()} · ₹{(order.duePaise/100).toFixed(2)}</small></button>)}</div>{historyData.orders.find(order=>order.id===selectedHistoryOrder)&&(()=>{const order=historyData.orders.find(item=>item.id===selectedHistoryOrder)!;return <article className="ss-order-history-detail"><div><span>{historyData.restaurantName}</span><h3>Order #{order.orderNumber}</h3><small>{order.branchName??"Branch"} · {order.tableName}</small></div><dl><dt>Date & time</dt><dd>{new Date(order.createdAt).toLocaleString()}</dd><dt>Payment</dt><dd>{order.paymentMethod==="pay_at_counter"?"Cash":order.paymentMethod==="online"?"Online payment":"Room charge"} · {order.paymentStatus}</dd><dt>Order status</dt><dd>{order.status.replaceAll("_"," ").toUpperCase()}</dd></dl><div className="ss-order-history-items">{order.items.map((item,index)=><div key={`${order.id}-${index}`}><span>{item.quantity} × {item.name}</span><b>₹{(item.unitPricePaise*item.quantity/100).toFixed(2)}</b></div>)}</div><div className="ss-order-history-total"><span>Total</span><b>₹{(order.duePaise/100).toFixed(2)}</b></div></article>;})()}</div>:<p>No previous orders were found for your verified email.</p>}</section></div>}<footer className="ss-order-footer">A smoother guest experience with <b>Suvidha Sathi</b>.</footer>
  </div>;
}

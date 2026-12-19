import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
  ArrowRight, ArrowUpRight, Bell, Check, CheckCircle2, ChevronDown, CircleHelp,
  ClipboardList, Clock3, Coffee, ConciergeBell, Hotel, LayoutDashboard, Menu,
  MessageSquare, QrCode, ReceiptText, ShieldCheck, Sparkles, Utensils, Users,
  Waves, X, Zap,
} from "lucide-react";

export const Route = createFileRoute("/")({ component: Index });

const features = [
  { icon: QrCode, title: "One QR. The right experience.", body: "Every table and room gets a unique QR. Guests land directly on the right menu, room services and requests — no app download." },
  { icon: Bell, title: "The right team gets notified.", body: "Kitchen, front desk, housekeeping and waiters see requests in their own queue, with clear table or room details." },
  { icon: ClipboardList, title: "From order to done.", body: "Track every order and service request from received to completed. Keep your team and guests in sync." },
  { icon: ShieldCheck, title: "Your business stays yours.", body: "Separate menus, staff, service points, settings and reports for every restaurant or hotel on the platform." },
];

const restaurantActions = ["Browse digital menu", "Order food & drinks", "Call a waiter", "Request the bill", "Ask for table cleaning", "Get an invoice"];
const hotelActions = ["Order room service", "Request fresh towels", "Book housekeeping", "Call reception", "Report maintenance", "Request checkout"];

function Index() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [demoType, setDemoType] = useState<"restaurant" | "hotel">("restaurant");
  const [activeAction, setActiveAction] = useState(0);
  const [faqOpen, setFaqOpen] = useState<number | null>(0);
  const actions = demoType === "restaurant" ? restaurantActions : hotelActions;

  return (
    <main className="ss-site">
      <header className="ss-nav">
        <a className="ss-brand" href="#top" aria-label="Suvidha Sathi home">
          <span className="ss-brand-mark"><Check size={22} strokeWidth={3} /></span>
          <span>suvidha<span className="ss-brand-light">sathi</span><small>HOSPITALITY, SIMPLIFIED</small></span>
        </a>
        <nav className={mobileOpen ? "ss-nav-links is-open" : "ss-nav-links"}>
          <a href="#platform" onClick={() => setMobileOpen(false)}>Platform</a>
          <a href="#how-it-works" onClick={() => setMobileOpen(false)}>How it works</a>
          <a href="#businesses" onClick={() => setMobileOpen(false)}>For businesses</a>
          <a href="#faq" onClick={() => setMobileOpen(false)}>FAQs</a>
          {/* <a href="/order/demo-restaurant?point=08" onClick={() => setMobileOpen(false)}>Try demo menu</a>*/}<a href="/login" onClick={() => setMobileOpen(false)}>Owner sign in</a><a className="ss-nav-cta" href="/login?mode=register" onClick={() => setMobileOpen(false)}>Get started <ArrowUpRight size={16}/></a> 
        </nav>
        <button className="ss-mobile-toggle" onClick={() => setMobileOpen(!mobileOpen)} aria-label="Toggle navigation">{mobileOpen ? <X/> : <Menu/>}</button>
      </header>

      <section className="ss-hero" id="top">
        <div className="ss-hero-copy">
          <div className="ss-eyebrow"><span className="ss-pulse"/> ONE PLATFORM. EVERY GUEST MOMENT.</div>
          <h1>Hospitality that<br/><em>just works.</em></h1>
          <p className="ss-hero-lede">From the first QR scan to the final bill, bring restaurant ordering and hotel services together in one beautifully simple platform.</p>
          <div className="ss-hero-actions">
            <a className="ss-button ss-button-primary" href="#contact">Explore Suvidha Sathi <ArrowRight size={17}/></a>
            {/* <a className="ss-text-link" href="/order/demo-restaurant?point=08">Try the demo menu <ArrowUpRight size={14}/></a> */}
          </div>
          <div className="ss-proof-row"><div className="ss-avatar-stack"><span>R</span><span>H</span><span>G</span></div><p>Built for restaurants, hotels<br/><b>and the people who run them.</b></p></div>
        </div>
        <div className="ss-hero-art" aria-label="Illustration of connected restaurant and hotel services">
          <div className="ss-orbit ss-orbit-one"/><div className="ss-orbit ss-orbit-two"/>
          <div className="ss-art-sun"><span>ss</span></div>
          <div className="ss-art-card ss-card-order"><div className="ss-mini-icon"><Utensils size={18}/></div><div><b>New order</b><small>Table 08 · 2 items</small></div><span className="ss-status-dot"/></div>
          <div className="ss-art-card ss-card-room"><div className="ss-mini-icon ss-mini-gold"><Hotel size={18}/></div><div><b>Room service</b><small>Room 204 · Fresh towels</small></div><span className="ss-status-dot"/></div>
          <div className="ss-qr-tile"><div className="ss-qr-grid">{Array.from({length:49},(_,i)=><i key={i} className={[0,1,2,7,9,14,21,27,28,29,35,36,37,42,43,44].includes(i)?"qr-dark":""}/>)}</div><small>SCAN TO SERVE</small></div>
          <div className="ss-art-caption"><Sparkles size={15}/> Every service, in sync</div>
        </div>
        <div className="ss-hero-bottom"><span>01 / A BETTER WAY TO SERVE</span>{/*<span>SCROLL TO EXPLORE ↓</span>*/}</div>
      </section>

      <section className="ss-trust-strip"><span>MADE FOR THE EVERYDAY FLOW OF</span><b><Utensils size={17}/> RESTAURANTS</b><i/><b><Hotel size={17}/> HOTELS</b><i/><b><ConciergeBell size={17}/> HOSPITALITY TEAMS</b></section>

      <section className="ss-section ss-platform" id="platform">
        <div className="ss-section-heading"><div><div className="ss-eyebrow">THE PLATFORM</div><h2>Less running around.<br/><em>More looking after people.</em></h2></div><p>Guests get a smoother experience. Teams get fewer interruptions. Owners get one clear view of what is happening across the business.</p></div>
        <div className="ss-feature-grid">{features.map((feature,index)=>{const Icon=feature.icon;return <article className="ss-feature-card" key={feature.title}><span className="ss-feature-number">0{index+1}</span><div className="ss-feature-icon"><Icon size={22}/></div><h3>{feature.title}</h3><p>{feature.body}</p><a href="#how-it-works" aria-label={`Learn about ${feature.title}`}><ArrowUpRight size={18}/></a></article>})}</div>
      </section>

      <section className="ss-demo-section" id="how-it-works">
        <div className="ss-demo-copy"><div className="ss-eyebrow">A GUEST-FIRST EXPERIENCE</div><h2>One scan.<br/><em>So many little things, sorted.</em></h2><p>Guests scan the QR code at their table or in their room. They see only the services that belong to that place — and your team receives every request in the right workflow.</p>
          <div className="ss-tabs"><button className={demoType === "restaurant" ? "active" : ""} onClick={() => {setDemoType("restaurant");setActiveAction(0)}}><Utensils size={16}/> Restaurant</button><button className={demoType === "hotel" ? "active" : ""} onClick={() => {setDemoType("hotel");setActiveAction(0)}}><Hotel size={16}/> Hotel</button></div>
          <ul className="ss-action-list">{actions.map((action,index)=><li key={action}><button className={activeAction===index?"selected":""} onClick={()=>setActiveAction(index)}><span>{String(index+1).padStart(2,"0")}</span>{action}<ArrowRight size={15}/></button></li>)}</ul>
        </div>
        <div className="ss-phone-stage"><div className="ss-phone-glow"/><div className="ss-phone"><div className="ss-phone-top"><span>9:41</span><span>●●● ◖</span></div><div className="ss-phone-brand"><span className="ss-phone-mark"><Check size={13}/></span><span>suvidha<span>sathi</span></span></div><div className="ss-phone-welcome"><small>{demoType === "restaurant" ? "WELCOME TO" : "WELCOME TO YOUR STAY AT"}</small><h3>{demoType === "restaurant" ? "The Green Table" : "The Fern House"}</h3><p>{demoType === "restaurant" ? "Table 08 · Good food, good mood." : "Room 204 · We're here to help."}</p></div>
            <div className="ss-phone-action-label">{demoType === "restaurant" ? "WHAT WOULD YOU LIKE?" : "HOW CAN WE HELP?"}</div>
            <div className="ss-phone-actions">{actions.slice(0,4).map((action,index)=><button key={action} className={activeAction===index?"chosen":""} onClick={()=>setActiveAction(index)}><span>{index===0?(demoType==="restaurant"?<Utensils size={16}/>:<Coffee size={16}/>):index===1?<Waves size={16}/>:index===2?<Bell size={16}/>:<ReceiptText size={16}/>}</span>{action}<ArrowUpRight size={14}/></button>)}</div>
            <div className="ss-phone-footer"><ShieldCheck size={13}/> Secure · Simple · Served with care</div></div>
          <div className="ss-float-note"><span className="ss-note-check"><Check size={13}/></span><div><b>Request sent</b><small>{demoType === "restaurant" ? "Waiter notified · Table 08" : "Front desk notified · Room 204"}</small></div></div>
          <div className="ss-demo-caption">INTERACTIVE PRODUCT PREVIEW <span>· SELECT AN ACTION</span></div>
        </div>
      </section>

      <section className="ss-section ss-businesses" id="businesses"><div className="ss-section-heading"><div><div className="ss-eyebrow">TWO INDUSTRIES. ONE SYSTEM.</div><h2>Made for your kind<br/>of <em>hospitality.</em></h2></div><p>Start with the workflows you need today. Add more service points, teams and locations as your business grows.</p></div>
        <div className="ss-business-grid"><article className="ss-business-card ss-restaurant-card"><div className="ss-business-illustration"><div className="ss-plate"><div/></div><div className="ss-cutlery">╱<br/>│</div><span className="ss-illustration-tag">DINE · ORDER · ENJOY</span></div><div className="ss-business-body"><span className="ss-eyebrow">FOR RESTAURANTS & CAFÉS</span><h3>Keep every table<br/>in the loop.</h3><p>QR menus, table-linked orders, kitchen alerts, waiter calls, bills and guest feedback — all in one flow.</p><ul><li><Check size={15}/> Unique QR for every table</li><li><Check size={15}/> Live kitchen order queue</li><li><Check size={15}/> Guest requests & digital bills</li></ul><a href="#contact">Explore restaurant tools <ArrowRight size={16}/></a></div></article>
        <article className="ss-business-card ss-hotel-card"><div className="ss-business-illustration"><div className="ss-hotel-building"><div/><div/><div/><div/><div/><div/></div><span className="ss-illustration-tag">STAY · REQUEST · RELAX</span></div><div className="ss-business-body"><span className="ss-eyebrow">FOR HOTELS & STAYS</span><h3>Make every stay<br/>feel effortless.</h3><p>Room service, housekeeping, fresh towels, maintenance, reception and checkout requests routed to the right team.</p><ul><li><Check size={15}/> Unique QR for every room</li><li><Check size={15}/> Department-wise requests</li><li><Check size={15}/> Room bills & guest feedback</li></ul><a href="#contact">Explore hotel tools <ArrowRight size={16}/></a></div></article></div>
      </section>

      <section className="ss-ops-section"><div className="ss-ops-inner"><div className="ss-ops-copy"><div className="ss-eyebrow">A CLEAR VIEW FOR YOUR TEAM</div><h2>Everyone knows<br/><em>what happens next.</em></h2><p>One central platform with separate workspaces for every business. Owners see the full picture; each team sees only the work they need to do.</p><a className="ss-button ss-button-light" href="#contact">See the platform in action <ArrowRight size={17}/></a></div><div className="ss-dashboard"><div className="ss-dashboard-top"><span><i/> LIVE OPERATIONS</span><small>DEMO WORKSPACE</small></div><div className="ss-dashboard-title"><div><small>GOOD MORNING</small><h3>Today's overview</h3></div><div className="ss-date-pill">Today · 10 Dec</div></div><div className="ss-metric-row"><div><small>ACTIVE ORDERS</small><b>24</b><em>↑ 12% today</em></div><div><small>OPEN REQUESTS</small><b>08</b><em>3 need attention</em></div><div><small>COMPLETED</small><b>86</b><em>↑ 8% today</em></div></div><div className="ss-queue-title"><b>Live activity</b><span>View all <ArrowUpRight size={13}/></span></div><div className="ss-queue-row"><span className="ss-queue-icon"><Utensils size={15}/></span><div><b>New food order</b><small>Table 08 · 2 items</small></div><em className="ss-queue-new">NEW</em></div><div className="ss-queue-row"><span className="ss-queue-icon gold"><Hotel size={15}/></span><div><b>Housekeeping request</b><small>Room 204 · Fresh towels</small></div><em>2 MIN AGO</em></div><div className="ss-queue-row"><span className="ss-queue-icon"><ReceiptText size={15}/></span><div><b>Bill requested</b><small>Table 03 · ₹1,240</small></div><em>4 MIN AGO</em></div></div></div></section>

      <section className="ss-section ss-steps"><div className="ss-eyebrow">GETTING STARTED IS SIMPLE</div><h2>From QR to <em>all set.</em></h2><div className="ss-steps-grid"><div><span>01</span><QrCode size={23}/><h3>Set up your space</h3><p>Add your restaurant or hotel, service points, menu and teams.</p></div><div><span>02</span><Zap size={23}/><h3>Place your QR codes</h3><p>Generate a unique QR for every table or room and put it where guests need it.</p></div><div><span>03</span><Waves size={23}/><h3>Let service flow</h3><p>Receive orders and requests, route them to teams and keep guests updated.</p></div></div></section>

      <section className="ss-faq-section" id="faq"><div><div className="ss-eyebrow">GOOD QUESTIONS</div><h2>Clear answers.<br/><em>Better service.</em></h2><p>Everything you need to know about the Suvidha Sathi platform.</p></div><div className="ss-faq-list">{[
        ["Can one account manage both a restaurant and a hotel?","Yes. The platform is designed for restaurants, hotels and mixed hospitality groups. Each business keeps its own menus, service points, teams and records."],
        ["Do guests need to download an app?","No. Guests scan a QR code and use a mobile-friendly web experience directly in their browser."],
        ["Can every table or room have its own QR code?","Yes. Each QR is linked to a specific business and service point, so requests are routed to the correct table or room."],
        ["How are orders and service requests handled?","Orders and requests are stored against the correct business and service point. They can be routed to kitchen, front desk, housekeeping or other teams."],
        ["Can guests pay online?","The platform is being designed for pay-at-counter and online payment workflows. A payment provider account and live credentials are needed before online payments can be activated."],
      ].map(([question,answer],index)=><div className="ss-faq-item" key={question}><button onClick={()=>setFaqOpen(faqOpen===index?null:index)}><span>{question}</span><ChevronDown className={faqOpen===index?"rotated":""} size={19}/></button>{faqOpen===index&&<p>{answer}</p>}</div>)}</div></section>

      <section className="ss-contact" id="contact"><div className="ss-contact-orb"/><div className="ss-eyebrow">YOUR NEXT CHAPTER IN HOSPITALITY</div><h2>Make every guest<br/><em>feel looked after.</em></h2><p>Suvidha Sathi brings the little details of great service together — so your team can focus on people.</p><a className="ss-button ss-button-light" href="mailto:ankit16x2business@gmail.com?subject=Suvidha%20Sathi%20early%20access">Request early access <ArrowUpRight size={17}/></a><small className="ss-contact-note">A smarter way to serve. Coming soon.</small></section>

      <footer className="ss-footer"><a className="ss-brand" href="#top"><span className="ss-brand-mark"><Check size={22} strokeWidth={3}/></span><span>suvidha<span className="ss-brand-light">sathi</span><small>HOSPITALITY, SIMPLIFIED</small></span></a><p>Har Service, Ab Aasaan.</p><div><a href="#platform">Platform</a><a href="#businesses">Businesses</a><a href="#faq">FAQs</a></div><small>© 2026 Suvidha Sathi. All rights reserved.</small></footer>
    </main>
  );
}

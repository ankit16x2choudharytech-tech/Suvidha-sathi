# Suvidha Sathi — PDR Part 30 Roadmap & Part 31 Definition of Done

**Baseline:** `main` at commit `222db4e` (Part 29 QA)  
**Assessment type:** repository/source audit; not a production certification  
**Architecture:** React 19 + TanStack Start + TypeScript + Cloudflare Workers + D1, modular monolith  
**Database source:** ordered migrations `0001`–`0038`; migration-backed tests run against in-memory SQLite  
**Scope decision:** split billing, guest-wise invoices, item/quantity bill allocation and participant payment states are excluded by explicit product-owner instruction. Group ordering remains one consolidated order.

## 1. Executive status

The repository contains substantial source implementations for all seven delivery phases. The current automated suite passes, but the product is **not yet production-ready**: the source branch has not been deployed, the complete migration chain has not been applied to the live D1 database, the email sender is not configured, Razorpay merchant credentials are tenant-supplied, and scheduled/off-site backups are not configured. A source-level feature is not considered operationally released until the corresponding deployment, migration, external configuration and real workflow checks are completed.

| PDR phase | Scope | Roadmap status | Evidence / release condition |
|---|---|---|---|
| Phase 0 | Existing project audit | **COMPLETED** | Repository, hosting model, schema/migration chain, auth, QR routes, SMTP adapter/configuration and existing workflows inspected. Live D1 was not mutated. |
| Phase 1 | SaaS foundation | **PARTIALLY COMPLETED** | Tenant/branch, owner auth, staff membership/RBAC and separate Super Admin source workflows exist. Live migration/deployment and out-of-band Super Admin bootstrap remain release steps. |
| Phase 2 | Customer QR and OTP | **REQUIRES EXTERNAL CONFIGURATION** | QR/menu/cart/order/service/OTP source exists. Email provider/sender and stable `AUTH_SECRET` must be configured; migration `0036` must be applied to live D1 before secure QR token workflows can be considered live. |
| Phase 3 | Restaurant operations | **PARTIALLY COMPLETED** | Table/service-point, kitchen, waiter, POS, billing, notifications and live polling source exists. Real production workflow, live schema, provider payment and receipt checks remain. |
| Phase 4 | Hotel operations | **PARTIALLY COMPLETED** | Rooms, reservations, stays, housekeeping, laundry, maintenance, department tasks and folio source exists. Some workflows remain manual; external notifications/attachments and live acceptance are incomplete. |
| Phase 5 | Advanced business operations | **PARTIALLY COMPLETED** | Inventory, group ordering, waitlist, complaints, HR, analytics and loyalty source exists. Stock transfers, some complaint evidence/oversight, retention and operational edge cases remain. Split billing is intentionally excluded. |
| Phase 6 | Entertainment | **PARTIALLY COMPLETED** | Local games plus cross-device Tic-Tac-Toe, Memory Match and Ludo source exist. Owner game controls, seat release, spectators and advanced game modes remain. |
| Phase 7 | SaaS commercialization | **PARTIALLY COMPLETED** | Plan/usage enforcement, manual upgrade approvals and Super Admin tenant controls exist. Plan prices and recurring subscription collection are not configured; support operations and telemetry are incomplete. |

## 2. Prioritized implementation and release roadmap

Effort estimates are engineering ranges, not delivery promises. They exclude waiting for credentials, account approvals, migration authorization or production traffic windows.

| Priority | Work package | Required output / acceptance gate | Estimate |
|---|---|---|---:|
| P0 — release gate | Deployment and migration readiness | Review every migration `0001`–`0038` against the actual live D1 schema; produce a backup/rollback plan; obtain explicit approval; apply only through the approved deployment workflow; verify schema and smoke-test critical routes. Never assume preview is an isolated database. | 1–2 days engineering + approval window |
| P0 — release gate | External secrets and email | Configure a verified sender/provider, `EMAIL_PROVIDER`, `EMAIL_API_KEY`, `EMAIL_FROM`, and stable `AUTH_SECRET`; test owner verification, staff invite and customer OTP delivery/expiry/retry using test addresses. | 0.5–1 day + provider setup |
| P0 — release gate | Tenant QR and Super Admin bootstrap | Apply secure QR migration; create/verify the intended platform-admin identity through the documented out-of-band process; verify QR issue/rotate/revoke/expiry and admin session revocation on deployed environment. | 0.5–1 day |
| P0 — release gate | Payment acceptance | Keep Razorpay disabled until each merchant configures valid credentials and webhook URL. Run provider sandbox checkout, captured/failed webhook, duplicate/replay, refund and settlement reconciliation checks; reconcile against the local immutable ledgers. | 1–2 days + merchant setup |
| P1 | Browser end-to-end QA | Add a maintained browser runner and browser binary in CI; test customer QR from scan to order, owner kitchen workflow, waiter handoff, POS settlement, hotel check-in/folio/checkout, reservation and staff permission denial at mobile and desktop viewports. | 2–4 days |
| P1 | Release observability | Add low-cost structured error capture and operational health checks with secret/PII redaction; document alert ownership and manual incident response. No paid service without approval. | 1–2 days |
| P1 | Backup and restore operations | Configure an approved independent backup destination/scheduler or document a verified manual D1 backup procedure; run a restore drill in an isolated database; record RPO/RTO and owner. Current JSON export is not a full database backup. | 1–3 days + infrastructure approval |
| P2 | Hotel/complaint completion | Decide safe attachment storage and validation, cross-branch complaint oversight, notification/escalation policy and retention; implement only after privacy and storage approval. | 2–5 days |
| P2 | Inventory operations | Add inter-branch transfers and audited stock reconciliation if business workflows require them; define stock deduction/refund/cancellation policy before changing ledger behavior. | 2–4 days |
| P2 | Guest and staff notification delivery | Decide whether transactional email, browser notifications and in-app inbox meet operational needs; configure and test provider. Add Web Push/SMS/WhatsApp only after explicit cost/privacy approval. | 1–3 days plus external setup |
| P2 | SaaS commercialization | Approve actual plan prices, taxes, renewal/cancellation/refund rules and payment provider. Implement recurring collection only after commercial/legal review and explicit approval. | 3–6 days + external setup |
| P3 | Games administration | Add owner game enable/disable, shorter-game settings, explicit leave/seat release and optional spectator modes, preserving server-side game authority. | 2–4 days |
| P3 | Scale validation | Run repeatable load tests against an isolated environment; measure Worker CPU, D1 query latency, polling volume and tenant-level limits; tune from measurements, not assumptions. | 2–4 days |
| P3 | Data lifecycle | Approve tenant retention, deletion/export, financial record retention and audit-log policies; implement tenant offboarding and deletion safeguards only after policy approval. | 2–5 days |

### Recommended execution order

1. Complete P0 release gates in a controlled staging/release window; do not deploy or migrate without explicit approval.
2. Complete P1 browser QA and operational observability before onboarding real businesses.
3. Prioritize P2 work from pilot-business feedback; do not build optional features before validating the core restaurant and hotel workflows.
4. Schedule P3 enhancements only after usage data demonstrates a need.

## 3. Explicitly excluded or deferred scope

- **Split bills:** no multi-guest bill splitting, item/quantity allocation, separate guest invoices or guest-level payment states. This exclusion overrides the generic Part 30/Part 29 PDR bullet.
- Automated scheduled backups and off-site backup: not configured. Manual JSON export is a portability export, not a restorable full D1 backup.
- Recurring SaaS subscription payment collection: not configured; plans/limits and manual upgrade workflow are source features only.
- Arbitrary complaint attachment upload/R2: no upload endpoint or R2 binding; do not collect files until controls/storage are approved.
- Web Push, SMS, WhatsApp and voice-call notifications: not implemented/configured. Browser notifications and optional local speech are not background push.
- WebSocket transport, Redis, microservices and paid observability: not introduced; current workflows use bounded polling and D1.
- No production seed data, default Super Admin password or hard-coded provider secret.

## 4. Part 31 — Definition of Done (DoD)

A feature may be marked **COMPLETED** only when all ten PDR conditions are evidenced for the actual release target:

1. Frontend workflow is usable and has loading, empty, success and failure states.
2. Backend performs the authoritative operation; client input is not trusted for price, permission or payment state.
3. Database persistence and transaction/idempotency behavior are verified.
4. Input validation and domain constraints reject malformed and conflicting requests.
5. Owner, staff and customer permissions are tested for allowed and denied actions.
6. Tenant and branch isolation are tested with at least two independent tenants/branches.
7. Errors are handled without leaking secrets, tokens, credentials or another tenant's data.
8. Mobile layout is verified at real browser viewport sizes, including keyboard and touch interactions where applicable.
9. Automated tests pass in CI or the documented release environment.
10. A real end-to-end workflow has been completed in a safe staging/test environment; payment/email provider behavior is verified where relevant.

If source tests pass but live deployment, provider setup or real workflow verification is pending, the feature remains **PARTIALLY COMPLETED** or **REQUIRES EXTERNAL CONFIGURATION**. A migration file or UI placeholder alone is never sufficient.

## 5. Module-by-module DoD classification

| Module | Status | Why / remaining acceptance evidence |
|---|---|---|
| Tenant registration, owner auth, branch management | **PARTIALLY COMPLETED** | Source and automated auth/RBAC coverage exist; live migration/deployment and real email verification remain. |
| Staff accounts, invitations and RBAC | **REQUIRES EXTERNAL CONFIGURATION** | Source and permission tests exist; invitation delivery requires configured email provider and deployed schema. |
| Customer QR, menu, cart and ordering | **PARTIALLY COMPLETED** | Source, server price validation and idempotency tests exist; secure QR migration/live flow and real-device acceptance remain. |
| Customer email OTP | **REQUIRES EXTERNAL CONFIGURATION** | OTP logic/tests exist; sender domain/provider and stable auth secret are not configured. |
| Kitchen, waiter and central owner operations | **PARTIALLY COMPLETED** | Role/branch-scoped source and regression tests exist; live multi-device operational acceptance remains. |
| Cashier POS, invoice and tax | **PARTIALLY COMPLETED** | Immutable ledger/tax source and tests exist; business tax configuration, live migration and receipt acceptance remain. |
| Razorpay checkout, webhook, refund and reconciliation | **REQUIRES EXTERNAL CONFIGURATION** | Secure integration source exists; each tenant must configure merchant credentials and complete sandbox/production verification. |
| Hotel PMS, reservations and guest stays | **PARTIALLY COMPLETED** | Source and migration-backed tests exist; live schema and front-desk acceptance remain. |
| Housekeeping, laundry and maintenance | **PARTIALLY COMPLETED** | Department workflow source exists; attachment and outbound notification options are absent; real shift acceptance remains. |
| Guest folio | **PARTIALLY COMPLETED** | Append-only charge/payment source exists; manual collection and controlled checkout reconciliation need staging acceptance. |
| Complaints | **PARTIALLY COMPLETED** | Core lifecycle/assignment/audit exists; arbitrary photo upload, cross-branch owner oversight and complete external notifications are not implemented. |
| Inventory and wastage | **PARTIALLY COMPLETED** | Stock ledger, recipes, purchase and wastage exist; transfers and some reconciliation/cancellation policies remain. |
| Staff HR and handover | **PARTIALLY COMPLETED** | Scheduling, attendance, leave and handover source/tests exist; external delivery and full operational acceptance remain. |
| Reservations and walk-in waitlist | **PARTIALLY COMPLETED** | Capacity and branch constraints are tested; email/SMS reminders and real venue acceptance remain. |
| Group ordering | **PARTIALLY COMPLETED** | Shared cart, server validation and one-order submission are implemented/tested in source; live migration and real multi-device acceptance remain. Split billing and guest-level settlement are excluded. |
| Tic-Tac-Toe, Memory Match and Ludo | **PARTIALLY COMPLETED** | Multiplayer server validation/reconnect is implemented; owner controls, seat release and advanced game modes remain. |
| Loyalty, coupons and rewards | **PARTIALLY COMPLETED** | Points/reward ledgers and refund reversals exist; live migration and real customer settlement acceptance remain. |
| Analytics | **PARTIALLY COMPLETED** | Source metrics are based on recorded events; historical prep-time data starts only after its migration is deployed. |
| Notifications | **PARTIALLY COMPLETED** | In-app/browser/local voice and retryable transactional email source exist; email configuration and background push are absent. |
| Offline resilience | **PARTIALLY COMPLETED** | Cart persistence and idempotent explicit retry are tested in source; real device/offline acceptance remains. Offline order/payment submission and background sync are deliberately not supported. |
| Super Admin | **REQUIRES EXTERNAL CONFIGURATION** | Separate source console exists; out-of-band bootstrap, live migration and production identity verification are required. |
| Subscription plans and usage limits | **PARTIALLY COMPLETED** | Plan definitions, trial, quota guards and manual upgrades exist; prices and recurring payment collection are not configured. |
| QR security | **PARTIALLY COMPLETED** | Secure token source and tests exist; migration `0036` must be applied and physical QR workflows verified on release. |
| Data export/recovery | **PARTIALLY COMPLETED** | Owner business-data export exists; no scheduled/off-site full D1 backup or tested restore process exists. |
| Privacy/security hardening | **PARTIALLY COMPLETED** | Session, OTP, tenant isolation and response-header controls are tested; retention/deletion, upload controls and external security review remain. |
| Performance/scalability | **PARTIALLY COMPLETED** | Polling/backoff, bounded queries and complaint pagination exist; measured production load testing/telemetry remain. |
| Automated QA | **PARTIALLY COMPLETED** | Bun suite passes 129 tests; no Playwright browser E2E, real device viewport automation, live D1, SMTP inbox or Razorpay sandbox run. |

## 6. Release checklist (must be completed before production sign-off)

- [ ] Product owner approves the exact release scope; split billing remains excluded.
- [ ] Confirm live D1 identity and schema; compare migrations `0001`–`0038` with applied migrations.
- [ ] Create and verify an independent database backup and rollback plan before schema changes.
- [ ] Obtain explicit approval for any live D1 migration or deployment.
- [ ] Configure and test `AUTH_SECRET` and verified email provider/sender.
- [ ] Bootstrap Super Admin out-of-band and verify separate admin session/revocation.
- [ ] Configure tenant-specific Razorpay credentials only where a merchant is ready; verify sandbox events first.
- [ ] Verify secure QR token issue, rotate, revoke and expiry with printed/scanned QR codes.
- [ ] Complete browser E2E on desktop and narrow mobile viewports for restaurant and hotel workflows.
- [ ] Verify tenant isolation and role denial with two separate test tenants.
- [ ] Verify backup/export retention, restore drill and data reconciliation.
- [ ] Verify production deployment and health checks; only then report deployment as successful.

## 7. Current QA baseline

At Part 29 commit `222db4e`: **129 tests passed, 0 failed, 828 assertions across 28 test files**. TypeScript, 35-file UI contract, focused ESLint and production build passed. Tests use Bun and migration-backed in-memory SQLite. This is repository-level validation only; it does not certify live D1, production email, payment provider, real browser or mobile-device behavior.

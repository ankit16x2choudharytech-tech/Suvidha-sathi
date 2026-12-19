# Suvidha Sathi

Suvidha Sathi is a multi-tenant hospitality platform for restaurants, cafes, hotels and resorts. The current codebase uses React 19, TanStack Start, TypeScript, Cloudflare Workers and Cloudflare D1. It is being extended as a modular monolith; the existing public marketing and QR-ordering routes are being preserved.

## Current implementation status

See [PHASE-1-IMPLEMENTATION.md](./PHASE-1-IMPLEMENTATION.md) for the detailed implementation log and [PDR-ROADMAP-AND-DOD.md](./PDR-ROADMAP-AND-DOD.md) for the Part 30 roadmap, Part 31 Definition of Done, module status and production release gates. Do not treat a schema or UI placeholder as a completed workflow.
- [P0 Release Readiness Audit](P0-RELEASE-READINESS-AUDIT.md) — read-only production D1, secrets, backup and local validation findings.
- [D1 Backup and Rollback Runbook](D1-BACKUP-AND-ROLLBACK-RUNBOOK.md) — safe export, Time Travel verification and rollback procedure; not yet executed.
- [Worker Secrets and Super Admin Bootstrap](WORKER-SECRETS-AND-ADMIN-BOOTSTRAP.md) — required bindings, stable-key warning, email smoke tests and out-of-band admin provisioning.

## Database migrations

Apply migrations in numeric order:

1. `app/migrations/0001_init.sql`
2. `app/migrations/0002_suvidha_sathi.sql`
3. `app/migrations/0003_saas_foundation.sql`
4. `app/migrations/0004_auth_email_foundation.sql`
5. `app/migrations/0005_order_reliability.sql`
6. `app/migrations/0006_service_request_reliability.sql`
7. `app/migrations/0007_branch_manager_permissions.sql`
8. `app/migrations/0008_business_type.sql`
9. `app/migrations/0009_staff_access.sql`
10. `app/migrations/0010_kitchen_waiter_operations.sql`
11. `app/migrations/0011_waiter_order_handoff.sql`
12. `app/migrations/0012_kitchen_order_assignment.sql`
13. `app/migrations/0013_cashier_pos_ledger.sql`
14. `app/migrations/0014_discount_approval.sql`
15. `app/migrations/0015_hotel_pms.sql`
16. `app/migrations/0016_department_workflows.sql`
17. `app/migrations/0017_guest_folio.sql`
18. `app/migrations/0018_customer_complaints.sql`
19. `app/migrations/0019_inventory_wastage.sql`
20. `app/migrations/0020_staff_hr_shifts.sql`
21. `app/migrations/0021_restaurant_reservations_waitlist.sql`
22. `app/migrations/0022_group_ordering.sql`
23. `app/migrations/0023_multiplayer_tic_tac_toe.sql`
24. `app/migrations/0024_multiplayer_memory_match.sql`
25. `app/migrations/0025_multiplayer_ludo.sql`
26. `app/migrations/0026_customer_loyalty_offers.sql`
27. `app/migrations/0027_billing_invoices_tax.sql`
28. `app/migrations/0028_multi_method_payments.sql`
29. `app/migrations/0029_razorpay_gateway.sql`
30. `app/migrations/0030_razorpay_refunds.sql`
31. `app/migrations/0031_razorpay_settlement_reconciliation.sql`
32. `app/migrations/0032_service_delivery_charges.sql`
33. `app/migrations/0033_order_lifecycle_analytics.sql`
34. `app/migrations/0034_platform_admin_console.sql`
35. `app/migrations/0035_subscription_system.sql`
36. `app/migrations/0036_secure_qr_tokens.sql`
37. `app/migrations/0037_notifications.sql`
38. `app/migrations/0038_database_integrity_indexes.sql`

The later migrations are additive. Migration `0038` adds tenant-integrity triggers and query indexes without a destructive rebuild. All migrations are repository source until explicitly approved and applied to the correct live D1 database; do not infer deployment from a successful local build. Migration `0005` adds tenant-scoped order idempotency and atomic order-number counters; existing order numbers are preserved and each counter starts after the current maximum. Migration `0006` adds tenant-scoped service-request idempotency so retrying a waiter/housekeeping request does not create duplicate alerts. Migration `0007` grants branch managers the branch-management capability, which remains limited to their assigned branch by server-side RBAC checks. Migration `0008` preserves the detailed onboarding choice (`restaurant`, `cafe`, `hotel`, `resort`, or `both`) while retaining the legacy restaurant/hotel operational grouping. Migration `0009` adds membership-bound staff sessions and preserves existing owner/customer sessions during the table rebuild. Migration `0010` adds staff assignment and update timestamps to service requests for the waiter operations board. Migration `0011` separates kitchen production permissions from waiter order handoff, allowing waiters to mark ready orders as served without granting them kitchen workflow write access. Migration `0012` adds optional kitchen membership assignment to active orders without changing existing order state or checkout behavior. Migration `0013` adds the branch-bound cash payment/refund ledger, cashier shifts and POS permissions; online payments remain provider-confirmed and read-only in the cashier screen. Migration `0014` adds cashier discount requests and branch-manager approval permissions; discounts can only be approved against unpaid orders before any payment ledger entry exists. The owner dashboard also includes a trailing 30-day POS report grouped by branch and payment method, with cash ledger collections separated from online/room-charge order payment status. Migration `0015` adds branch-scoped hotel rooms, reservations and guest stays, a unique active-stay-per-room constraint, composite tenant/branch foreign keys and hotel read/manage permissions for reception and hotel managers. The `/staff/hotel` front desk supports room inventory, housekeeping readiness, date-overlap guarded reservations, walk-in/reservation check-in and checkout. Migration `0016` adds department task queues and event history, routes QR housekeeping/laundry/maintenance requests, tracks laundry garments/collection/delivery and maintenance costs, and applies tenant-configured department SLA defaults. `/staff/departments` provides manager assignment and department staff claim/acknowledge/start/complete workflows with overdue escalation. Migration `0017` adds an append-only guest folio charge/payment ledger with source idempotency and room tariff posting at checkout; `/staff/hotel` supports guest folio, room orders, delivered laundry charges and manual payment records. Migration `0018` adds QR-originated customer complaints, branch-scoped assignment and resolution lifecycle, guest status tracking, immutable complaint event history and complaint RBAC. Migration `0019` adds tenant ingredients and unit conversion, branch stock ledger, suppliers and purchase receipts, opening stock, wastage/adjustment history, low-stock thresholds, menu recipes, order-time recipe snapshots and configurable accepted/prepared/completed stock deduction. Kitchen users can record wastage but cannot make manager stock adjustments. Failed order attempts can leave number gaps, which is preferable to reusing a number. Migration `0020` adds branch-bound staff shift schedules, attendance clock-in/out, leave requests and approvals, shift handover records with pending-order/service/task counts and a cashier cash snapshot, immutable HR events and explicit employee/manager permissions. Database constraints reject overlapping shifts/leave, duplicate open attendance and duplicate pending handovers. The `/staff/hr` workspace is linked from the owner and staff dashboards; employee actions remain bound to their assigned branch, while owners select a branch for roster administration. Migration `0021` adds QR-originated restaurant table reservations with verified guest email, party size, requested time, preferred seating, instructions, status events and guest cancellation; staff can confirm, seat, cancel, mark no-show and complete. It separately adds branch-local walk-in queue tokens, queue estimates based on configurable average wait, configurable reservation slot capacity, waiter/manager RBAC and event history. Slot capacity and one-seated-party-per-table rules are database-enforced. Hotel room reservations remain in the separate hotel PMS tables. Migration `0022` adds table-scoped group ordering with hashed participants, a consolidated order submission and no split-bill or guest-wise payment feature. Migration `0023` adds cross-device Tic-Tac-Toe rooms and immutable move history. Migration `0024` adds cross-device Memory Match with a server-held deck and privacy-safe card reveals. Migration `0025` adds table-scoped 2/3/4-player Ludo rooms, hashed reconnect tokens, color seats, secure server-generated dice, server-validated token movement, capture/home rules, turn timeout and append-only version-bound events. Migration `0026` adds HMAC-keyed customer loyalty accounts, immutable point ledger and refund/cancellation reversals, owner-managed rewards and coupons (percentage, fixed, item-specific), minimum order, expiry, total-use and per-customer duplicate protection, branch restrictions, group/individual QR checkout redemption, recent visit/reward history and separately stored marketing consent. Points are earned only when eligible non-room-charge orders transition to paid; room-charge loyalty accrual awaits a verified folio-settlement integration. Production/preview D1 is a shared live database; test migrations against an isolated SQLite database before deploying. Deployment is the operation that applies migrations to the live D1 database.

## Server environment

Configure secrets through the hosted website's secret settings, never in source code or client-side variables:

| Name | Type | Purpose |
|---|---|---|
| `EMAIL_PROVIDER` | Non-secret setting | `resend` or `brevo` |
| `EMAIL_API_KEY` | Secret | API key for the selected HTTPS email provider |
| `EMAIL_FROM` | Non-secret setting | Verified sender address/domain for the provider |
| `AUTH_SECRET` | Secret | At least 32 random characters; HMAC key for OTP challenge hashes and keyed customer identity pseudonyms used by loyalty |

Keep `AUTH_SECRET` stable after customer loyalty accounts are created: rotating it without a planned identity re-key migration makes existing HMAC-keyed loyalty accounts unreachable. No email provider is currently configured. Owner registration email verification, staff invitations and customer OTP delivery therefore cannot complete until the sender domain and credentials are configured and verified. The adapter uses fixed HTTPS provider endpoints; it does not accept a user-controlled URL and does not expose credentials to the browser.

Owner and staff registration/sign-in use `argon2-wasm-edge` with Argon2id (16-byte random salt, 19 MiB memory, 2 iterations, parallelism 1, 32-byte output). Verification bounds the accepted PHC parameters and compares derived digest bytes in constant time. The two precompiled WASM modules are preserved as Cloudflare Worker module imports by the Vite build plugin and copied beside `dist/server/server.js`. The package is used with its precompiled `WebAssembly.Module` objects in production Workers; the Node-based Vite development runtime uses the package’s built-in Node-compatible path. Do not replace this with a weaker hash.

## Development

Run project commands from `app/`. Existing scripts include `bun run typecheck`, `bun run check:ui`, `bun run check:adapted`, `bun run build` and `bun run test`. Do not add paid services or dependencies without approval.


## PDR roadmap status (working source, not live deployment)

- Core SaaS, customer QR/OTP, restaurant kitchen/waiter/POS and hotel PMS/department workflows: implemented in source; deployment/migrations remain owner-controlled.
- Guest folio and billing: implemented as an initial ledger workflow; gateway verification, tax-compliant invoicing and automated source linking remain incomplete.
- Customer complaints: partially implemented in source with guest QR submission, OTP-gated tracking, branch-scoped staff assignment, resolution/closure and event history. Owner-wide cross-branch oversight, optional photo evidence (object storage not enabled) and outbound notifications remain pending.
- Phase 5 is in progress: the initial inventory/recipes/wastage ledger, staff HR and restaurant reservations/walk-in waitlist are implemented in source; owner analytics now include real order revenue trends (daily/weekly/monthly), branch comparisons, order counts/AOV, popular and slow-moving menu items, peak order hours and measured department acknowledgement time; hotel occupancy/reservation/check-in/check-out metrics, room-service revenue, housekeeping turnaround, maintenance requests, inventory consumption/wastage, complaint-based customer feedback, department-task staff performance and forward-looking kitchen preparation-time analytics are now included. Preparation history begins only after migration `0033` is deployed; existing historical durations are not fabricated. Customer loyalty, coupons and rewards are implemented in source by migration `0026`. Inventory low-stock alerts are currently in-app only; automatic cancellation reversal and inter-branch stock transfers remain future work. Split-bill, guest-wise balances and item/quantity allocation are intentionally excluded per product-owner instruction.
- Phase 6 games now include local games, Quiz/Word/Trivia, multiplayer Tic-Tac-Toe, multiplayer Memory Match and multiplayer Ludo in source. Owner game controls, short-game configuration, additional game modes and game analytics remain pending. Phase 7 now has a separate, provisioned Super Admin console in source (migration `0034`) for tenant counts, branch/user metadata, email delivery, audit logs and confirmation-gated tenant suspension/reactivation. PDR Part 21 now has configurable Starter/Growth/Professional/Enterprise plans, grandfathered existing tenants, a 14-day Starter trial for new signups, server-enforced feature/usage limits, owner usage/renewal views and audited manual upgrade approvals (migration `0035`). PDR Part 22 now uses 256-bit random QR bearer tokens stored only as SHA-256 hashes, owner-managed table/room location creation, issuance/rotation/revocation, optional expiry, and tenant/branch/table/room validation across guest ordering, OTP, service, reservations, billing, loyalty, complaints and games (migration `0036`). PDR Part 23 now provides branch/role-scoped in-app notifications, live browser alerts and optional on-device voice announcements, plus opt-in transactional email with a deduplicated outbox, three attempts and retry/failure tracking (migration `0037`). All ten PDR business events are wired into their successful state changes. PDR Part 24 now persists guest QR carts locally (menu IDs and quantities only), restores server-current prices, shows network status, preserves the exact checkout payload/idempotency key after an ambiguous failure, and pauses guest checkout and cashier ledger mutations while offline. Reconnection requires an explicit safe retry; no offline order submission, payment success or automatic background replay is performed. Prices are deliberately unset and recurring billing is not connected; D1/storage telemetry, system-error aggregation and audited support access remain pending. Super Admin bootstrap is deliberately out-of-band.

### Group ordering (migration 0022)
Restaurant table QR pages support shared group sessions. A verified table guest can create a six-hour session and share its eight-digit joining code; up to 20 participants can join with separate random participant tokens. Each participant edits only their own quantities while all participants can see the shared cart and contributor display names. Emails are never included in group participant responses. The owner submits one consolidated order; matching menu items are aggregated for kitchen and contributor names are retained on order lines. Session submission is serialized, menu availability/prices are revalidated, and order creation is idempotent. Joining attempts are throttled per table/minute. This module deliberately does not implement split bills, guest-wise invoices, or participant payment states. Migration 0022 is source-only until explicitly approved for live D1 application.

### QR guest games — Entertainment starter increment
- Restaurant QR pages with an active table now show a responsive Games corner with two playable games: two-player pass-and-play Tic-Tac-Toe and solo Memory Match.
- Tic-Tac-Toe validates all eight winning lines and tracks round wins/draws for the current page session. Memory Match shuffles eight fruit pairs, counts moves, tracks matched pairs and shows a completion score.
- This is intentionally a local-device starter experience. Cross-device multiplayer/lobby, persisted player identity and game history, reconnect handling, Quiz/Word Challenge/Restaurant Trivia and Ludo remain planned. No betting, paid entry or prizes are implemented.

### Multiplayer Tic-Tac-Toe (migration 0023)
- Active restaurant table QR guests can create an eight-digit room code or join a tablemate's room from another phone. Rooms are bound to the exact tenant, branch and service point; each room admits exactly two players.
- Each player receives a random per-device token; only its SHA-256 hash is stored. Player display names and X/O marks are visible to room members, but no guest email or other account data is exposed.
- The server validates room membership, turn ownership, cell range/occupancy, room expiry and current board version. Board updates and move-history writes are batched atomically; database triggers independently reject invalid turns, occupied cells, duplicate move numbers, and moves after a game ends.
- The board refreshes across devices every 1.8 seconds. Room state and move history persist in D1; reconnect credentials are saved locally on the device.
- Tic-Tac-Toe is now cross-device multiplayer. Memory Match remains local-device only. Ludo, cross-device Memory Match, game leaderboards, persistent player profiles and other games remain planned. No betting, paid entry or cash prizes.
- Migration 0023 is source-only until explicitly approved for live D1 application.

### Memory Match score history
- The table-QR Memory Match game now records completed rounds on the current device, including moves, score and completion date. It shows games played, best moves, best score and average moves, plus the five most recent rounds.
- The latest 20 records are stored in browser local storage under a key scoped to the restaurant slug and table QR code. No email, guest account, or server-side profile is created for this feature.
- Clearing browser storage or switching devices clears/changes the locally available history. Cross-device Memory Match history and multiplayer Memory Match are not included in this increment.

### Guest Quiz, Word Challenge and Restaurant Trivia
- Added three additional no-cost table-QR games: a five-question general knowledge quiz, a five-question food/hospitality trivia round, and a five-word unscramble challenge.
- Multiple-choice answers are checked locally and include a short explanation; rounds show score and allow replay. Word Challenge keeps the scrambled letters stable while typing, accepts case/spacing-insensitive answers, and offers a clue.
- These games run locally in the guest's browser. No guest login, email, customer profile, database write, paid entry, prizes or betting are involved. Question banks are currently static app content; owner-managed question authoring and cross-device multiplayer are not included.

### Multiplayer Memory Match
- Added a separate table-QR room flow for two guests on different devices. A host creates an eight-digit code; a second guest joins with that code. Both devices reconnect using a random per-device token stored locally; only its SHA-256 hash is stored server-side.
- The server generates and retains the shuffled 16-card deck. Guests receive only already-matched or currently-revealed card faces; hidden card identities are never sent to the browser.
- Server validates turn ownership, card indexes, repeated/matched cards and room state. Matching pairs award one point and let the same player continue; a mismatch stays visible briefly, then the server clears it and passes the turn. The server determines the final score and completion state.
- Game events are append-only, tenant/table scoped and contain player marks rather than guest email. Room state is polled for synchronization; reconnect is supported through the stored device token. This increment supports two players and a fixed classic 4×4 board; owner-configurable game modes, spectators, push/WebSocket transport and room-seat release are not included.
- Migration `0024_multiplayer_memory_match.sql` is source-only until an explicitly approved live migration.

### Multiplayer Ludo (migration 0025)
- Added a table-QR room flow for 2, 3 or 4 guests, with an eight-digit code, player display names, selectable color seats, a host start action and per-device reconnect tokens. A joining player is assigned a free valid color if their requested color was already taken. No guest registration or email is required.
- Server owns the random dice roll (rejection-sampled cryptographic randomness), current turn, token positions, captures, safe-square checks, home lane, exact-finish rule, extra turns, three-consecutive-six penalty and winner detection. Client-submitted dice or final state are never accepted.
- The room board synchronizes by polling. Player heartbeats expose online/reconnecting status; a turn idle for the default 120 seconds is skipped and recorded. The timeout is stored per room and constrained to 30–600 seconds for future owner configuration.
- Added an original SVG track/yard board, token movement transitions, dice sound toggle and reduced-motion toggle. No betting, real-money stakes, paid entry or prizes.
- Regression tests cover all supported player counts, yard entry, exact home movement, invalid overshoot, captures, safe squares, three sixes, room capacity, immutable events, version binding, timeout heartbeat guard and foreign-key integrity.
- Remaining limitations: no owner-facing game enable/disable or shorter-game settings UI, no computer opponent, no explicit seat-release/leave action, no spectator mode, and no WebSocket transport. A disconnected seat remains reserved until room expiry; the current timeout only skips an inactive turn.
- Migration `0025_multiplayer_ludo.sql` and source are committed to the repository only after review; no live D1 migration or deployment is performed without explicit approval.

### Billing & tax foundation (PDR Part 18 — migration 0027)

- Added `0027_billing_invoices_tax.sql` with additive menu-item tax category/rate overrides, explicit order subtotal/tax fields, independent tenant invoice counters, immutable invoice snapshots and tenant-scoped invoice indexes. Existing order totals are backfilled as their historical subtotal and existing invoices/receipts are not rewritten.
- `/billing` is an owner-only workspace for enabling/disabling tax calculation, configuring a business default rate and tax-inclusive/exclusive menu pricing, invoice prefix and seller legal name/GSTIN/address/state code, plus per-menu-item tax category/rate overrides. Tax is disabled by default; no tax slab is silently imposed on a business.
- New individual and consolidated group QR orders calculate tax on the server after proportional discount allocation, support tax-inclusive or tax-exclusive menu prices and persist a complete immutable seller/pricing/item/tax snapshot with a separate invoice number. POS print view uses the saved invoice snapshot and shows seller tax identity and category-wise tax details.
- Loyalty points now accrue on pre-tax discounted spend, not tax collected for government. The existing cash POS/refund ledger and cashier shift workflow remain in place.
- Part 18 Razorpay checkout foundation is implemented in source: each tenant can configure its own merchant Key ID, Key Secret and Webhook Secret in `/billing`; secrets are AES-GCM encrypted using the stable `AUTH_SECRET` and never returned to the browser. QR and group orders can open Razorpay Checkout. A checkout response is accepted only after HMAC signature validation and a server-to-server Razorpay payment fetch confirms `captured`; signed `payment.captured` and `payment.failed` webhooks are tenant-routed and event-deduplicated. Gateway ledger rows are system-attributed, immutable and idempotent by provider payment ID.
- Still outstanding in Part 18: richer tax/receipt workflows and direct bank-statement import/matching. Razorpay provider refunds, daily settlement-report reconciliation and configurable table/room-service charges are implemented in source migrations `0030`–`0032`. Staff-entered UPI/card entries are not bank-settlement proof. Never mark a frontend redirect as paid.
- Migrations `0027`–`0029` and the Razorpay integration are repository-only. No live D1 migration or deployment has been performed. Razorpay is disabled until each tenant configures its own credentials; `AUTH_SECRET` must be present and kept stable to decrypt saved credentials.

- Migration `0028_multi_method_payments.sql` adds a separate immutable non-cash tender ledger while leaving the existing cash/refund ledger untouched. It supports manually confirmed UPI/card/bank-transfer/other tenders, payment-method-linked partial refunds and gateway-verification metadata. The POS permits partial collections across multiple methods against the same single invoice; this is tender allocation only, not guest-wise billing or separate invoices. Cash drawer closeout continues to count cash only. Owner billing workspace includes a monthly summary of immutable invoice subtotal, discount, tax and total values.
- Migration `0029_razorpay_gateway.sql` adds tenant gateway configuration, encrypted credential storage, checkout attempt tracking and webhook event deduplication. The webhook endpoint is `/api/webhooks/razorpay`; configure `payment.captured` and `payment.failed` in each merchant's Razorpay dashboard. The owner workspace displays the endpoint and never reveals stored secrets. Checkout is INR-only in this increment and requires a branch-linked QR point.
- `/staff/pos` now shows a 30-day branch ledger reconciliation by tender method and outstanding unpaid balances. It explicitly labels staff-entered UPI/card/bank transfers as manual operational records, not verified bank/gateway settlement. Online gateway payments remain pending until a future server-verified provider callback; no frontend redirect can mark an order paid.

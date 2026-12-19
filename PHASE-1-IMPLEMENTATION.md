# Suvidha Sathi implementation progress

## Phase 0 — Existing project audit

Completed before implementation. The audit inspected the existing React/TanStack Start/Cloudflare Worker/D1 project, live schema and current workflows. Existing public landing, QR menu, cart, order submission and service-request behavior must remain intact.

## Phase 1 — SaaS foundation

### Step 1: additive tenant and RBAC database foundation — COMPLETED LOCALLY

- Added `app/migrations/0003_saas_foundation.sql`.
- Adds branches, users, tenant memberships, role templates, permissions, staff profiles, audit logs and business settings.
- Adds tenant status/update timestamp and a nullable branch reference to service points.
- Creates a default branch for each existing tenant and assigns existing service points to it.
- Seeds explicit permission keys and global role templates.
- Preserves existing tenant, menu, order and service-request identities and rows.

### Step 2: email, OTP and Argon2id authentication foundation — OWNER/CUSTOMER FLOWS IMPLEMENTED, DELIVERY REQUIRES CONFIGURATION

- Added `app/migrations/0004_auth_email_foundation.sql` for OTP challenges, hashed-token sessions, rate-limit counters and privacy-conscious email delivery logs.
- Added a Worker-compatible HTTPS email adapter for Resend and Brevo. Provider endpoints are fixed in server code; API keys remain server-side.
- Added six-digit cryptographically random OTP generation and HMAC-SHA-256 challenge hashing/verification. The OTP itself is never written to the database or delivery logs.
- Added reusable server-only session creation/lookup/revocation, strict HttpOnly/Secure/SameSite cookie formatting, same-origin request validation, tenant-scoped permission checks and audit-log writing helpers. Owner registration/login/logout and customer OTP workflows now use the session and origin helpers; branch administration uses server-side permission checks and audit logging.
- Added required server environment names to `README.md`.
- Added `argon2-wasm-edge` and a build adapter that keeps the two precompiled Argon2 WASM modules as Cloudflare Worker `WebAssembly.Module` imports. The production server bundle references `./argon2.wasm` and `./blake2b.wasm`; the build copies both modules beside `dist/server/server.js`.
- Added Argon2id password hashing and verification (19 MiB memory, 2 iterations, parallelism 1, 32-byte output) with bounded PHC parameters and constant-time digest comparison. Passwords are never stored in plaintext or hashed with a weaker fallback.
- Added owner registration OTP request/verification, password setup, tenant + first branch + owner membership + business settings creation, owner sign-in, multi-business selection, session profile and sign-out server functions. Registration OTP claims and account creation are guarded against replay and duplicate email creation.
- Added `/login` with sign-in/business registration screens and `/dashboard` with the initial owner workspace and branch list/create UI. The public marketing page now links to owner sign-in and business registration.
- Wired customer OTP request/verification into the QR ordering page. A customer is asked for email only after the first protected order/service action; returning customers with a valid point-bound session are not asked again.
- Customer sessions use a random 256-bit token, SHA-256 token hash in D1, an HttpOnly/Secure/SameSite=Strict cookie, a 12-hour default lifetime, and tenant/service-point binding. Order and service-request writes reject missing/expired sessions.
- OTP requests use a 5-minute expiry, five maximum verification attempts, a 60-second resend cooldown, email and Cloudflare-IP rate-limit counters, and same-origin checks.
- Email sending is not active: no provider secrets are configured. The complete send/verify workflow therefore cannot be end-to-end tested until provider settings and `AUTH_SECRET` are configured.

### Security blockers and decisions

- **Argon2id is mandatory in the PDR.** A Worker-compatible implementation is now integrated and tested in a local Cloudflare Worker using both the isolated package smoke test and the Vite-built artifact. Production authentication still requires the new source migration and configured secrets/provider before it can be used live.
- The approved email direction is a Worker-compatible HTTPS provider adapter rather than direct Nodemailer/Gmail SMTP. Configure `EMAIL_PROVIDER`, `EMAIL_API_KEY`, `EMAIL_FROM` and `AUTH_SECRET` through hosted secret/settings controls before enabling delivery.
- The hosted project is a standalone website product, not a Higgsfield-integrated app. Authenticated SaaS pages can be added as bespoke React routes, but must not wire in the inert `/app` scaffold or import Quanta/fnf packages. Preserve the public landing and QR routes.

### Not yet implemented

Password recovery, cashier/reception/housekeeping workflows, kitchen station routing, waiter push notifications, branch editing/deactivation/assignment UI, Super Admin UI, full browser/API integration tests, and production secret configuration. Owner registration/login UI and core server functions exist but are not production-enabled until migrations and email secrets are deployed. The schema and primitives are not completed features.


### Step 3: QR order reliability — IMPLEMENTED LOCALLY

- Added `app/migrations/0005_order_reliability.sql` with a tenant-scoped atomic order counter and a unique per-tenant idempotency key.
- Migrates each existing tenant's counter to `MAX(order_number) + 1`; existing order numbers and records are unchanged.
- QR checkout creates one idempotency key per unchanged cart/payment/notes payload and reuses it after retryable network failures.
- Server fingerprints the order payload. A retry with the same key and same payload returns the original order instead of creating another; reusing the key with a different payload is rejected.
- Order numbers are allocated with one atomic `UPDATE ... RETURNING`, removing the `MAX(order_number) + 1` concurrency race. A failed write may leave a gap; numbers are never reused.


### Step 4: customer order tracking — IMPLEMENTED LOCALLY

- Added a server-side order status lookup that requires the active tenant, exact service point, and valid guest session; the order ID alone cannot expose an order.
- The order confirmation screen now displays the current state and refreshes every 15 seconds while the order is active. Polling stops after `served` or `cancelled`.
- A temporary network failure leaves the last known status visible.


### Step 5: service-request reliability — IMPLEMENTED LOCALLY

- Added `app/migrations/0006_service_request_reliability.sql` with a unique tenant-scoped idempotency key and request fingerprint.
- Repeated network attempts with the same key and payload return the original request; reusing the key with a different request is rejected.
- Quick service-request controls are disabled while a request is in flight, and retry keys are retained after uncertain failures.


### Step 6: branch administration API — IMPLEMENTED LOCALLY; INITIAL OWNER UI ADDED

- Added protected server functions to list branches, create branches, update branch details, activate/deactivate branches, and assign tables/rooms to branches.
- Every write requires a valid server-side session, same-origin validation, tenant permission and audit logging. Branch managers see/manage only their assigned branch; only tenant-wide memberships can create branches.
- Branch deactivation is blocked while active tables or rooms remain assigned. Service points must first be moved or deactivated.
- Added migration `0007_branch_manager_permissions.sql` to grant branch managers `branch.manage` while preserving branch scoping.
- The owner dashboard now lists branches and can create a new branch. Branch editing, activation/deactivation and service-point reassignment still need UI workflows.


### Step 7: owner access and initial workspace — IMPLEMENTED LOCALLY

- Added `/login` with separate owner sign-in and business registration flows. Registration verifies email before password setup; supported business types are restaurant, cafe, hotel, resort and restaurant + hotel.
- Added `/dashboard`, which checks the owner session, displays the selected business and lists branches. Owners can create additional branches; branch update, activation and table/room reassignment controls remain pending.
- Multi-business owner accounts are asked to choose the business context after password verification.

### Step 8: staff invitations and role-based access — IMPLEMENTED LOCALLY; EMAIL CONFIGURATION PENDING

- Added migration `0009_staff_access.sql`, extending hashed sessions with a staff subject and a required membership reference. Existing owner and customer sessions are copied and preserved.
- Added owner/authorized-manager staff directory APIs to list staff, invite staff to an active branch, resend or cancel pending invitations, suspend/reactivate staff and revoke memberships. Every operation checks the caller's current role and branch scope and writes an audit event.
- Staff invitation email uses the approved replaceable HTTPS provider adapter. It contains a 24-hour, single-use, six-digit HMAC-protected activation code and a branch-specific activation link. Resend cooldowns, per-user/IP rate limits and five verification attempts are enforced.
- Staff activation verifies the invited email, activates the exact tenant/branch membership, sets an Argon2id password for first-time accounts, preserves an existing account password, and creates a membership-bound staff session.
- Staff sign-in supports multiple active business/branch memberships. Session lookup checks current user, tenant, branch and membership state; suspending or revoking staff invalidates existing sessions. Reactivated users must sign in again.
- Added `/staff-management`, `/staff-login`, `/staff/activate` and `/staff` role workspace routes. Owners can manage all branches; branch/restaurant/hotel managers with `staff.manage` can manage only their assigned branch and cannot assign or alter manager accounts.
- Added a role-specific staff workspace showing the active business, branch, role and permissions. The role workspace now links to the live branch-scoped kitchen and guest-service operations board.


### Step 9: kitchen and waiter operations — IMPLEMENTED LOCALLY

- Added additive migration `0010_kitchen_waiter_operations.sql` with waiter-request assignment to an active staff membership and an update timestamp. Existing requests remain intact.
- Added `/staff/operations`, a real branch-scoped work board. Kitchen-capable roles see active QR orders with item quantities, table/room, elapsed time, notes and totals. Waiter/service roles see open and in-progress guest requests and their assignee.
- Kitchen transitions are guarded in the database: `received → preparing → ready`; a waiter with the separate `orders.serve` permission completes the handoff as `served`. A stale or out-of-order update is rejected rather than silently overwriting a newer status. Migration `0011_waiter_order_handoff.sql` grants that handoff permission to waiters and managers without granting waiters kitchen production write access.
- Waiters can take an unassigned request and complete their own assigned request. Managers can resolve requests within their assigned branch. Requests assigned to another waiter cannot be taken over by an ordinary waiter.
- Every queue query and mutation is tenant- and branch-scoped; each successful state change writes an audit event. The board refreshes every 15 seconds and supports manual refresh.
- Role visibility is permission-driven: a waiter/service-only role does not receive kitchen order data. No WebSocket service or additional dependency was introduced.
- This is the branch staff operations board. Waiter notifications beyond the polling board, kitchen station routing, POS/billing and a true multi-branch kitchen dispatch/assignment console remain future work.


### Step 10: owner central operations dashboard — IMPLEMENTED LOCALLY

- Expanded the existing `/dashboard` owner workspace with one tenant-wide operations view across all active branches; the existing branch creation and staff-management entry points remain in place.
- Added business-wide counters for active orders, open/in-progress guest requests, orders today (UTC), active staff, active branches and active tables/rooms. Inactive branches are excluded from live totals.
- Added per-branch operational summaries and a central kitchen monitor showing active order number, branch, table/room, item quantities, elapsed time, amount in that branch's currency and payment state.
- Added a central waiter/service desk showing open and in-progress requests from every active branch. The owner can assign/reassign a request only to an active staff membership with `service.manage` in that same branch; assignment moves the request to `in_progress` and is audit-logged.
- Added a 30-second refresh cycle and manual refresh. The owner endpoints now re-check that the current user still has an active owner membership; revoked owner access is rejected.
- Money is not summed across branches because branch currencies may differ. Order amounts are rendered using the originating branch currency. “Orders today” is explicitly labelled UTC to avoid implying a branch-local business day.
- This is an owner monitoring and service-request assignment console with membership-level kitchen assignment, not yet a station-level ticket dispatch system. Branch-local business-day reporting, push notifications, POS/reconciliation and branch-wide live order controls remain future work.

## Validation performed

- TypeScript `tsc --noEmit`: passed.
- `check:ui`: passed.
- Isolated SQLite checks: OTP attempt ceiling, resend cooldown, rate-limit threshold, owner permission scope, cross-tenant denial, branch boundary, legacy counter migration, atomic number allocation, duplicate order idempotency rejection, service-request idempotency uniqueness, order-tracking tenant/service-point isolation, branch list scoping, cross-tenant branch denial, branch-manager branch-only permission and active-service-point deactivation guard passed.
- SQLite migration chain `0001` through `0016`: passed against isolated in-memory databases. Existing owner/customer sessions survive the `0009` session-table migration.
- Owner onboarding SQL test: creates verified user, tenant with detailed business type, first branch, owner membership and settings; OTP replay/duplicate owner prevention passed. Staff invitation and activation SQL, membership-bound staff session, role least-privilege and branch manager isolation checks passed. Migration `0010` request assignment, branch-scoped waiter updates and cross-branch denial passed. Owner central assignment to eligible staff in the request branch passed; cross-branch assignment was rejected. Kitchen order assignment to active same-branch kitchen staff passed; cross-branch and non-kitchen assignments were rejected. Owner endpoints verify the active owner membership.
- Argon2id runtime test in Wrangler: correct password verifies and incorrect password is rejected. Vite-built Worker artifact with both WASM module imports also passed under Wrangler.
- Full Vite SSR Worker bundle loaded in Wrangler and served `/`, `/login?mode=register` and `/dashboard` successfully. Vite route smoke tests returned HTTP 200 for `/staff-login`, `/staff`, `/staff/activate` and `/staff-management`.
- `PRAGMA foreign_key_check`: clean.
- `git diff --check`: passed.
- Bun unit suite: the staff-auth suite passed all 6 tests, including kitchen/waiter branch isolation, owner central assignment, kitchen assignment ownership and POS ledger/shift invariants. The current full suite has 16 passing tests and one existing landing-contract assertion fails because it expects a `ScrollScrub` component in the homepage, while the current Suvidha Sathi marketing page is a custom hospitality landing page. The failing test file was not changed.

## Deployment status

Source changes through migration `0016` are committed and pushed to the `main` branch. No deployment has been triggered, and migrations `0003` through `0016` have not been applied to the shared live D1 database. Email provider secrets are still unconfigured, so owner registration, staff invitations and customer OTP delivery are not yet live. Do not deploy until email secrets are configured and the owner-authentication/security workflow is ready for production.


### Step 11: owner-led kitchen work assignment — IMPLEMENTED LOCALLY

- Added additive migration `0012_kitchen_order_assignment.sql`, which adds `orders.assigned_to_membership_id` and an index for tenant/assignee/status queue reads. Existing orders remain unassigned and unchanged.
- Extended the owner central kitchen monitor with branch-specific assignment controls. Each order can be assigned/reassigned only to an active kitchen-role membership with an active staff profile in the order's originating branch.
- The server re-checks the active owner session, active order state (`received` or `preparing`), active branch, tenant, branch match, kitchen role, user and staff-profile status before writing. Cross-branch, non-kitchen, inactive and stale-order assignments are rejected.
- Every successful assignment writes `order.kitchen_assigned` to the audit log. Assignment does not change order status, payment state or customer QR checkout/idempotency behavior.
- The branch operations board displays the assignee. Kitchen staff see unassigned orders and orders assigned to their membership; the status-update API independently enforces the same ownership rule so another cook cannot bypass the UI. Branch managers continue to see the full branch queue. Owner/manager assignment remains centralized in the owner dashboard.
- Kitchen station routing, item-level station tickets, preparation targets/timing intelligence, delay/reject reasons, push notifications and POS/billing are not included in this step.


### Step 12: cashier POS and cash ledger — IMPLEMENTED LOCALLY

- Added migration `0013_cashier_pos_ledger.sql` with branch-bound cashier shifts, an append-only payment/refund transaction ledger, idempotency keys, and payment permissions for owners, branch/restaurant/hotel managers and cashiers.
- Added `/staff/pos` for authorized staff: branch pending bills, order line details, balance due, cash collection (including partial collection), payment history, cash refund capture, printable invoice/receipt and shift opening/closing.
- Cash collection requires an open shift and rechecks tenant, branch, active service point, non-cancelled order, remaining balance and idempotency key on the server. Overpayment and duplicate retries are rejected.
- Cash refunds must reference an original cash payment, include a reason, require an open shift and cannot exceed the unrefunded amount. Online refunds are not represented as completed by this workflow.
- Shift close calculates expected drawer cash from opening float plus cash payments minus cash refunds, stores counted cash and variance, and writes audit events for opening, closing, collection and refunds.
- Existing externally verified `payment_status='paid'` orders remain paid in POS even when they predate the new ledger. Online status is read-only; this implementation does not connect a payment gateway or create online payment confirmations.
- Tax/GST invoice compliance, statutory invoice numbering/sequence, online gateway reconciliation, split bills, multi-tender payments, manager override remains future work.

### Step 13: discount approval — IMPLEMENTED LOCALLY
- Added migration `0014_discount_approval.sql` with branch-scoped discount request records, idempotency keys, one pending request per order and separate request/approval permissions.
- Cashiers can request a discount with a reason; they cannot directly mutate the order discount. Branch/restaurant/hotel managers with `discount.approve` can approve or reject from the POS workspace.
- Approval is allowed only while the order is unpaid and has no payment ledger entries; the discount cannot exceed the remaining bill total. This avoids changing the balance after cash collection and preserves refund/ledger consistency.
- Decisions are audited, branch-scoped and guarded against duplicate concurrent approval. Pending requests are visible in the manager queue; cashier sees the pending state on the bill.
- GST/statutory invoice compliance, split bills and multi-tender payments remain future work.


### Step 14: owner-wide POS financial reporting — IMPLEMENTED LOCALLY
- Added owner-only `getOwnerPosReport`, limited to active branches and the trailing 30 days.
- Reports order count, gross bill value, discounts, net bill value, collected amount and outstanding amount grouped by branch and payment method.
- Cash/counter collection totals use the append-only cash payment/refund ledger; online and room-charge totals use the existing order payment status. Branch currency is shown per row; totals are never combined across currencies.
- Dashboard explicitly labels online/room-charge figures as payment-status based, not gateway settlement or bank reconciliation. No gateway credentials or provider integration are assumed.
- Split bills, guest-wise balances, quantity allocation, statutory GST invoice compliance and gateway settlement reconciliation remain unimplemented.


### Step 15: hotel reception and room management — IMPLEMENTED LOCALLY; MIGRATION NOT APPLIED

- Added additive migration `0015_hotel_pms.sql`: branch-scoped `hotel_rooms`, `hotel_reservations` and `guest_stays`; tenant/branch composite foreign keys; indexes for room status and reservation date searches; and a unique constraint allowing only one active stay per room. Existing `service_points`, room QR ordering and historical orders are not rewritten.
- Added `hotel.read` and `hotel.manage` RBAC permissions for reception, hotel managers and branch managers. Hotel APIs independently verify the active staff session, current membership, assigned branch, business type and permission on every request. Cross-tenant and cross-branch records are rejected.
- Added `/staff/hotel`, a mobile-responsive reception workspace with room inventory (room number/type/floor/capacity/nightly base rate), housekeeping readiness, room availability/maintenance states, reservations, in-house guests, arrivals and departures.
- Added room creation, reservation creation with guest contact and occupancy capacity validation, walk-in check-in, reservation check-in and guest checkout. Reservation overlap is checked both before insert and in the insert statement; the database prevents concurrent active stays in one room. Reservation check-in uses guest identity and rate stored on the reservation rather than trusting modified browser values.
- Checkout marks the room dirty and sends it to housekeeping readiness workflow; authorized reception/management staff must mark it clean or inspected before it can be available again. No guest email or personal details are exposed through public room QR URLs.
- The hotel module is a first PMS slice, not the complete hotel roadmap: owner-wide PMS screens, reservation edits/cancellation/no-show handling, room transfer, QR/service-point binding, guest folio/charges/payments/invoices, department task assignment, laundry and maintenance queues are covered by Step 16; guest folios and charges/payments remain future steps. No gateway payment or guest-wise/split-bill feature was added.
- Database regression test `tests/hotel-pms.test.ts` verifies migration chain, room defaults, reception permissions, overlapping reservation rejection, single active stay, room reuse after checkout, composite branch foreign keys and `PRAGMA foreign_key_check`.

## Latest validation

- TypeScript `bun run typecheck`: passed after adding the hotel route and APIs.
- `bun run check:ui`: passed.
- Production `bun run build`: passed.
- Hotel PMS SQLite regression: 1 test passed, 7 assertions. Staff/auth/operations/POS SQLite regression: 6 tests passed, 47 assertions.
- Full Bun suite: 12 tests passed; 1 pre-existing landing-contract test failed because it expects `ScrollScrub` on the current custom Suvidha Sathi homepage. This unrelated test and homepage were not changed.
- Migration chain through `0015` is exercised against isolated in-memory SQLite. No live D1 migration or deployment has been run.

## Current deployment status

The hotel PMS source and migration `0015` are local changes at this stage. Do not deploy or apply `0015` to shared live D1 until the owner explicitly approves deployment/migration. Existing public QR ordering, kitchen operations and POS workflows have not been intentionally changed.


### Step 16: housekeeping, laundry and maintenance — IMPLEMENTED LOCALLY; MIGRATION NOT APPLIED

- Added migration `0016_department_workflows.sql`: branch/tenant-scoped department tasks, immutable event history, task/assignee/queue indexes, room composite foreign key, unique source-request linkage and a tenant-configurable `department_sla_json` setting (safe defaults: housekeeping 30 min, laundry 90 min, maintenance 120 min; allowed configured range 5–1,440 min).
- Existing open guest requests of type cleaning, towels, laundry and maintenance are backfilled into the matching department queues. New QR service requests are inserted atomically with their department task and initial event. Hotel rooms can now be linked to an existing active room QR during creation or later; a QR point can only be linked to one room in its tenant and cannot be rebound while the room is occupied. A retry using the same idempotency key cannot create a second request/task.
- Hotel QR now exposes fresh towels/housekeeping, laundry (garment count + service type), maintenance, reception and checkout requests. The customer must still use the existing first-protected-action email OTP session. Added private service-request status lookup tied to the exact tenant and QR service point; guest view refreshes every 15 seconds. Restaurant QR actions remain unchanged.
- Added `/staff/departments`: department-role staff see only their own department and unassigned/their assigned work; managers see all three department queues for their assigned branch. Staff can claim, acknowledge, start and complete assigned work. Managers can create, assign/reassign, cancel and manually escalate tasks. Active membership, role, profile, tenant and branch are checked server-side for every write.
- Housekeeping task types include room/table cleaning, deep cleaning, linen change, towel replacement and restocking. Room housekeeping state follows work progress; a completed cleaning task can only return a vacant room to available when no active stay exists. Maintenance tasks can set a room to maintenance, collect completion notes and record cost; a room is not returned to service while a guest stay remains active.
- Laundry tasks capture garment count, service type, collection and delivery status and charge. Collection/delivery status cannot move backwards; laundry cannot be completed until the delivery status is delivered and collection is ready. Charges are recorded on the task only; they are not posted to a guest folio or treated as paid.
- Overdue pending/assigned/acknowledged tasks are automatically escalated on the next department-board refresh, priority is raised, and the event is recorded. The dashboard refreshes every 20 seconds. This is polling-based escalation; there is no background cron or outbound manager notification delivery configured yet.
- Photo attachments are not enabled: the current app manifest has R2/object storage disabled. No paid storage or external photo service was enabled. Guest folio linking, invoice/payment posting, laundry charge collection, configurable SLA editor UI, room QR binding, and manager email/push notifications remain future work.
- Database regression test `tests/department-workflows.test.ts` verifies migration/backfill, initial task events, department permissions, laundry state persistence, duplicate request linkage, cross-branch room isolation, matching-role staff selection and due-time escalation.

## Latest validation

- TypeScript `bun run typecheck`: passed.
- UI contract `bun run check:ui`: passed (20 route/UI files checked).
- Focused SQLite regression: 3 department workflow tests, 1 hotel PMS test and 6 staff/auth/operations/POS tests passed (10 tests total, 70 assertions).
- Production `bun run build`: passed (client and Worker SSR bundles).
- Full Bun suite: 16 passed, 1 pre-existing landing-contract failure (legacy `ScrollScrub` expectation).
- Migration chain through `0016` runs against isolated in-memory SQLite. No live D1 migration or deployment has been run.

## Current deployment status

Department workflow source and migration `0016` are committed and pushed to `main`, but not deployed. Do not deploy or apply `0016` to shared live D1 until the owner explicitly approves deployment/migration. Existing public QR ordering, kitchen operations, POS and hotel reception flows have not been intentionally removed.


### Step 17: hotel guest folio and billing ledger — PARTIALLY IMPLEMENTED IN SOURCE; MIGRATION NOT APPLIED

- Added migration `0017_guest_folio.sql` with branch/tenant-scoped folio charges and payments, source-level idempotency, immutable payment/charge history, correction/refund records and balance guards.
- Added `/staff/hotel` guest folio view for in-house and recent checked-out stays: room tariff posting at checkout, authorized manual charges/tax, room-service order posting, delivered laundry charges, payment history, outstanding balance and printable invoice view.
- Room-service posting only accepts `room_charge` orders belonging to the exact active stay and marks the order paid in the same batch after folio posting, preventing cashier double collection. Laundry posting requires completed + delivered tasks and the exact active stay.
- UPI/card payment methods are manual staff-entered records only; no gateway confirmation is implied. GST tax calculation/statutory invoice numbering, payment refunds, photo evidence and automated folio source linking beyond currently available room-order/laundry selectors remain incomplete.

### Step 18: customer complaint management — PARTIALLY IMPLEMENTED IN SOURCE; MIGRATION NOT APPLIED

- Added migration `0018_customer_complaints.sql` with branch/tenant-scoped complaint records, unique idempotency keys and request fingerprints, complaint numbers, immutable event history, composite service-point/branch scope and `complaints.read` / `complaints.manage` role permissions.
- Customer can report wrong order, missing item, delayed service, food quality, room issue, billing or other complaint from the QR page. Submission uses the existing customer email OTP session; a guest can only track a complaint created by the same tenant, service point and customer session. No customer email is exposed in the staff board.
- Added `/staff/complaints` for authorized branch staff: managers/reception review, assign/reassign to active same-branch staff, add guest-facing response, record mandatory resolution and close only after resolution. Assigned employees can start work and resolve only their own assigned complaint.
- Status transitions are validated server-side; complaint updates and immutable event insertion use one D1 batch. Submission retries are fingerprinted and idempotent. Queue and assignment queries are branch-scoped and all staff writes are audited.
- Optional image attachments are not enabled because object storage/R2 is not configured in the current app manifest. Outbound email/browser/push notifications are not configured; guest tracking polls while the QR page remains open and the guest session remains valid. A tenant-owner cross-branch complaint overview/response surface is still pending; this slice exposes branch manager, restaurant/hotel manager and reception workflows.
- SQLite regression verifies migration chain, complaint tenant/branch isolation, idempotency uniqueness, event history and reception permission grants.

## Latest validation

- `bun run typecheck`: passed.
- `bun run check:ui`: passed (21 route/UI files checked).
- `bun run build`: passed (client and Worker SSR bundles).
- Hotel PMS + folio + complaint SQLite tests: 3 passed, 17 assertions.
- Full Bun suite: 18 passed, 1 pre-existing landing-contract failure (`ScrollScrub` expectation on the current custom Suvidha Sathi homepage).
- Migrations `0001` through `0018` run against isolated in-memory SQLite. No live D1 migration or deployment has been run.

## Current deployment status

Guest folio and complaint source/migrations are local until committed and pushed. Do not deploy or apply migrations `0017`/`0018` to shared live D1 until the owner explicitly approves deployment/migration.

### Step 19: inventory, recipes and wastage — IMPLEMENTED IN SOURCE; MIGRATION NOT APPLIED

- Added additive migration `0019_inventory_wastage.sql`: global base units (g/kg/mg, ml/l, pieces/each), tenant custom units with conversion factors, tenant ingredient catalogue, supplier directory, branch stock thresholds, purchase headers/lines, append-only stock movement ledger, menu-item recipes, per-order recipe snapshots and tenant deduction-stage settings.
- Added `/staff/inventory`, accessible to the business owner and authorized branch staff. Owners can select a branch; staff sessions are locked to their assigned branch. The workspace shows stock on hand, low-stock alerts, recent movements and purchases, recipe mappings and supplier records.
- Added ingredient creation, SKU/description, canonical base units, custom conversion units, supplier records, one-time opening stock, purchase receipts, branch-specific low-stock thresholds, reasoned wastage, positive/negative stock corrections and recipe mapping per menu item. Purchase API supports multiple ingredient lines; the current workspace purchase form records one ingredient line per receipt.
- Stock is represented by an append-only movement ledger. Purchases/opening/positive adjustments add stock; wastage/negative adjustments subtract stock; recipe consumption subtracts stock. Wastage and negative adjustments cannot exceed available stock. Opening stock is accepted only before any prior movement for that ingredient and branch. Automatic order consumption may take stock negative rather than blocking a valid customer order; the low-stock panel then flags the shortage.
- Owner configures the tenant-wide deduction point: `accepted` (QR order creation), `prepared` (kitchen marks ready), or `completed` (waiter marks served). Recipe requirements and the selected deduction stage are snapshotted in the same transaction as order creation, so later recipe edits or owner setting changes do not rewrite stock usage/timing for in-flight orders. Stock movement insertion is idempotent per order/ingredient and is batched with the order status transition.
- RBAC: owner, branch manager, restaurant manager and hotel manager can manage inventory; kitchen can read stock and record wastage but cannot make opening-stock or manual stock corrections. Tenant/branch scope is checked server-side for all inventory reads and writes. Custom unit codes cannot shadow system units; conversion dimensions must match the ingredient.
- SQLite regression `tests/inventory.test.ts` covers migration chain, purchase/wastage stock totals, low-stock threshold, branch isolation, movement idempotency, kitchen/owner permissions, recipe snapshot stability and prepared-stage deduction timing.
- Remaining limitations: low-stock alerts are displayed in the inventory workspace only (no push/email delivery); there is no inter-branch stock transfer; no stock reversal is wired to an order cancellation endpoint (the current order workflow does not expose a cancellation action); supplier edit/archive and purchase invoice attachments are not included; the UI records one purchase line per receipt although the API supports multiple lines.

## Latest validation

- `bun run typecheck`: passed.
- `bun run check:ui`: passed (22 route/UI files checked).
- `bun run build`: passed (client and Worker SSR bundles).
- Focused regression: 17 tests passed, 104 assertions across inventory, department workflows, hotel PMS/folios/complaints, staff auth/operations/POS and security headers. Inventory-only: 3 tests passed, 15 assertions.
- Full Bun suite is not green in this environment: 360 passed, 289 failed and 13 errors. Failures are concentrated in the legacy landing-contract (`ScrollScrub`) expectation and component-rendering test files; focused server/database regression suites pass.
- Migrations `0001` through `0019` apply in isolated SQLite with no foreign-key violations. No live D1 migration or deployment has been run.

## Current deployment status

Complaint migration `0018`, inventory migration `0019` and their source are committed and pushed but not deployed. Do not deploy or apply `0019` to shared live D1 until the owner explicitly approves deployment/migration.


### Step 20: staff HR, shift management and handover — IMPLEMENTED IN SOURCE; MIGRATION NOT APPLIED

- Added additive migration `0020_staff_hr_shifts.sql`: branch-bound work shifts, attendance punches, leave requests, handover records and immutable HR event history. Membership composite foreign keys prevent cross-branch staff/shift/handover associations.
- Added explicit `hr.read`, `hr.manage`, `hr.attendance`, `hr.handover` and `hr.leave` permissions. Owner and branch/restaurant/hotel managers can manage branch rosters and approve leave; employees can clock in/out, request leave and create/acknowledge handovers without access to other staff records. Owner sessions select a branch for administration; employee sessions remain locked to their membership branch.
- Added `/staff/hr`, linked from the owner dashboard and authorized staff workspace. Manager functions include employee shift scheduling, overlap prevention, cancellation, branch attendance review and leave approval/rejection. Employee functions include scheduled or unscheduled clock-in, clock-out, personal shift/attendance history and leave requests.
- Added shift handover creation with optional incoming employee, notes and inventory/equipment issue field. Creation snapshots active branch pending orders, open service requests, open department tasks and the outgoing employee's cashier shift opening float, cash payments, refunds and expected cash. The incoming employee (or authorized manager for unassigned handovers) acknowledges with a timestamp and optional note.
- Attendance is append-only in normal employee workflows: only one open punch per employee/branch is permitted; clock-out cannot precede clock-in. The cashier POS shift remains a separate cash-control workflow; HR handover snapshots it but does not silently close or reconcile the cash drawer.
- Database triggers reject overlapping scheduled shifts and overlapping pending/approved leave even under concurrent requests. A partial unique index prevents multiple pending handovers from the same employee. Server-side RBAC and branch checks protect every read/write; owner accounts cannot clock in/out or create employee leave/handover records as if they were staff.
- SQLite regression `tests/staff-hr.test.ts` covers role grants, branch-bound schedules/attendance/leave, single open attendance, overlap rejection, branch foreign keys, pending handover uniqueness and acknowledgement requirements.
- Remaining limitations: no payroll/wage calculations, overtime rules, biometric/GPS attendance, automatic shift reminders, roster calendar drag/drop, leave balance accrual, attendance correction approval or performance scoring. Staff task history is represented in existing department/order workflows but not yet consolidated into a dedicated HR performance timeline.

## Latest validation

- `bun run typecheck`: passed.
- `bun run check:ui`: passed (23 route/UI files checked).
- `bun run build`: passed (client and Worker SSR bundles).
- Focused regression: 19 tests passed, 113 assertions across HR, staff auth/POS, department workflows, hotel PMS/folios/complaints and inventory.
- `bun run check:adapted`: still fails on existing custom-template adaptation issues in `landing-content.ts`, `routes/index.tsx`, `layouts/custom.tsx` and `app-meta.json`; these are unrelated to the HR changes and remain documented project-wide blockers.
- Migrations `0001` through `0020` apply in isolated SQLite; HR migration tests report no foreign-key violations. No live D1 migration or deployment has been run.

## Current deployment status

Complaint migration `0018`, inventory migration `0019` and HR migration `0020` with their source are committed and pushed but not deployed. Do not deploy or apply `0020` to shared live D1 until the owner explicitly approves deployment/migration.


### Step 21: restaurant reservations and walk-in waitlist — IMPLEMENTED IN SOURCE; MIGRATION NOT APPLIED

- Added additive migration `0021_restaurant_reservations_waitlist.sql`: separate restaurant booking settings, guest reservations, reservation event history, branch-local daily queue counters, walk-in queue entries and immutable waitlist events. Hotel reservations continue to use the separate hotel PMS tables.
- Customer can request a restaurant table reservation from an active table QR. The form captures customer name, requested date/time, party size, preferred seating and special instructions. It reuses the existing point-bound email OTP session; the verified email is taken from the server session and never displayed to other guests. The customer can track booking status and cancel a pending/confirmed reservation. Verified email addresses are limited to five active booking requests per rolling day; idempotent retries are resolved before the rate limit is evaluated.
- Reservations start as `pending`; authorized staff can confirm, seat at a branch table, cancel, mark no-show or complete. The API validates status transitions and same-branch table assignment. A booking slot has configurable capacity (default 6 requests per exact 15-minute slot); a database trigger prevents concurrent submissions from exceeding capacity.
- Walk-in staff can add a party with a generated daily branch token (`W001`, `W002`, etc.), name, optional phone, party size and notes. Queue position and approximate wait are recalculated from active waiting parties and the branch's configurable average wait per party (default 15 minutes). The UI explicitly states estimates are not guaranteed. Staff can seat, cancel/remove or mark no-show.
- Branch managers can configure maximum reservations per slot, slot interval (15/30/60 minutes) and average wait per party (5–120 minutes). Daily queue dates use the branch timezone. Counter allocation is atomic; idempotency prevents duplicate walk-in entries.
- Database constraints prevent seating two active parties at the same table across reservations and walk-ins. Reservation and waitlist events are immutable; writes are audited. Owners can select a branch; manager and reception sessions are branch-bound. Waiters can view/manage the walk-in queue but are not granted access to reservation customer email addresses.
- Added `/staff/reservations`, linked from owner and staff dashboards. The workspace polls for new bookings/queue entries every 20 seconds. No push/email notifications are configured yet; live staff notification is currently the refreshed in-app queue.
- SQLite regression `tests/restaurant-reservations.test.ts` covers role separation, concurrent slot-capacity trigger, branch-safe table assignment, seated-table conflict, daily queue tokens, waitlist idempotency and foreign-key integrity.
- Remaining limitations: customer reservation is currently entered from a table QR rather than a separate public website booking URL; no SMS/email confirmation or reminder delivery; no deposits/prepayment; no automatic no-show expiry; no table-duration/turnover model; wait-time estimate uses a configurable simple average rather than live historical service data.

## Latest validation

- `bun run typecheck`: passed.
- `bun run check:ui`: passed (24 route/UI files checked).
- `bun run build`: passed (client and Worker SSR bundles).
- Focused regression: 23 tests passed, 132 assertions across restaurant reservations/waitlist, staff HR, staff auth/POS, department workflows, hotel PMS/folios/complaints and inventory.
- Migrations `0001` through `0021` apply in isolated SQLite with no foreign-key violations. No live D1 migration or deployment has been run.

## Current deployment status

Complaint migration `0018`, inventory migration `0019`, HR migration `0020` and restaurant booking migration `0021` with their source are committed and pushed to `main`; none have been deployed to shared live D1. Do not deploy or apply `0021` until the owner explicitly approves deployment/migration.

## Group ordering — Phase 5 increment
- Added `0022_group_ordering.sql` with table-bound group sessions, hashed participant tokens, short joining codes, shared item contributions, join throttling, participant cap, and one-order-per-session constraint.
- QR customer page can create/join a group, poll the shared cart, show contributors, and submit one consolidated kitchen order through the session owner.
- Server revalidates active menu items and current prices; submission locks the cart, aggregates matching items, and preserves contributor display names. Customer emails are not exposed.
- Explicitly excluded per user: split billing, item/quantity split invoices, guest-wise payment status, and individual guest payment collection.
- Migration 0022 is not applied to live D1; deployment remains unapproved.

## Entertainment starter increment
- Added QR-table Games corner with responsive Tic-Tac-Toe (two players sharing one device) and Memory Match (single device).
- Added game state, round scores, move counting, match completion feedback and a reset flow.
- This increment is **PARTIALLY COMPLETED** by design: no cross-device lobby, server persistence/game history, reconnect handling, quiz/word/trivia games or Ludo yet. Ludo will require authoritative server-side dice, turns, legal moves, event history and reconnection before it can be called complete.

## Multiplayer Tic-Tac-Toe increment
- Added migration `0023_multiplayer_tic_tac_toe.sql` with branch/table-scoped game rooms, two hashed-token players, persistent move history, joining-attempt throttling and database validation triggers.
- Added server functions for room creation, code-based join, authenticated room snapshots and turn-validated moves. The server is authoritative for whose turn it is, legal cells, win/draw detection and final status.
- Board and move history are written atomically; clients poll room state for cross-device updates and retain a per-device reconnect token locally.
- Added online play lobby to the existing QR Games section; local Tic-Tac-Toe and Memory Match remain available.
- Automated coverage includes legal moves, wrong-turn/occupied-cell rejection, player cap, win finalization and post-win move rejection. Migration 0023 is not applied to live D1.

## Memory Match score-history increment
- Completed rounds now save moves, score and completion timestamp to local storage scoped by restaurant and table QR.
- The game displays games played, best moves, best score, average moves and the five latest rounds; it retains at most 20 records.
- History is device-local and does not create guest accounts or expose customer email. Cross-device history and multiplayer Memory Match remain future work.
- Added unit tests for score calculation, safe move bounds, rolling history limit and performance statistics.

## Guest quiz and word games increment
- Added a five-question general knowledge Quiz, a five-question Restaurant Trivia set (food and hospitality basics), and a five-word Word Challenge.
- Quiz/trivia validate selected answers, show explanations, maintain round scores and support replay. Word Challenge scrambles letters, accepts normalized answers, provides a hint and optional clue.
- Games run locally in the browser without requiring customer registration or collecting personal information. Question banks are code-managed for this increment; owner question management and multiplayer variants remain future work.
- Added tests to validate question-bank answer indices, explanations, word-bank clues, scrambling integrity and answer normalization.

## Multiplayer Memory Match increment
- Added migration `0024_multiplayer_memory_match.sql` with table-scoped rooms, two player seats, hashed reconnect tokens, server-held deck state, scores, optimistic versioning and append-only event history.
- Added create/join/snapshot/flip server functions. The backend owns deck randomization, validates whose turn it is and which cards may be flipped, awards pairs, temporarily reveals mismatches, advances turns after the reveal window, and calculates completion.
- Guest UI adds a separate Multiplayer Memory mode with eight-digit room code, player labels, live score, 4×4 board and polling-based cross-device synchronization. Reconnect credentials are stored on the device; no customer email is exposed to the opponent.
- Added deterministic rules and SQLite migration tests for matches, mismatches, invalid flips, completion, room capacity, event sequencing and immutable event updates.
- Limitations: fixed two-player 4×4 rules, polling rather than WebSockets, no spectator mode, no owner-managed game settings and no server-side player-seat release. No live D1 migration or deployment performed.


## Multiplayer Ludo increment — migration 0025

- Added `0025_multiplayer_ludo.sql` with tenant/branch/table-scoped rooms, 2/3/4-player capacity, unique color seats, hashed device-token players, per-player heartbeat timestamps, room state/version, configurable-per-room timeout bounds and immutable event history. Events are version-bound by a database trigger so stale concurrent actions cannot append a valid event against an outdated room state.
- Added `guest-ludo.rules.ts` as a pure server-side rules engine: four tokens per player, six to exit the yard, 52-square shared track, safe squares, opponent capture, six-cell home lane, exact roll to finish, extra turns for six/capture/home, three consecutive sixes forfeiting the turn, and winner detection.
- Added `guest-ludo.functions.ts`: create/join by eight-digit code, idempotent reconnect by hashed token, color selection with free-seat fallback, host-only start, room snapshot/heartbeat, cryptographically secure rejection-sampled dice, legal token movement, turn validation, optimistic room versioning and append-only turn events. The backend never accepts a client-provided dice value or game state.
- Integrated Multiplayer Ludo in the existing table-QR Games lobby. Guests choose 2/3/4-player mode and color, share/join a room code, wait for all seats, and the host starts the match. The SVG board displays player tokens; dice and token controls are enabled only for the authenticated current player. The interface polls every 1.8 seconds and persists reconnect credentials on that device.
- Player heartbeat shows online/reconnecting status. The room defaults to a 120-second inactive-turn timeout (database bounded to 30–600 seconds); a timeout skip is recorded only if the current player's heartbeat is still stale at event insertion, preventing a concurrent reconnect from being skipped.
- Added sound and reduced-motion toggles, plus CSS token transitions and system `prefers-reduced-motion` support. Game remains free; no betting, stakes, paid entry or prizes.
- Added `tests/guest-ludo.test.ts` for 2/3/4 player setup, six entry, extra turns, exact home and overshoot, three-six penalty, capture, safe squares, room seat constraints, event immutability/version checks, timeout freshness guard and foreign-key integrity.
- Remaining limitations: owner-facing game enable/disable and shorter-game configuration are not wired to settings yet; no AI opponent or spectators; no explicit leave/seat-release action (seats remain reserved until room expiry); no WebSocket transport. Timeout skips an inactive turn but does not release the seat.

## Latest validation

- `bun run typecheck`: passed.
- `bun run check:ui`: passed (24 route/UI files checked).
- ESLint on the changed Ludo component, API, rules and tests: passed.
- Production `bun run build`: passed (client and Cloudflare Worker SSR bundles).
- Focused game regression: 18 tests passed, 63 assertions across Ludo, multiplayer Tic-Tac-Toe and multiplayer Memory Match.
- Application test files: 57 passed, 1 failed. The remaining failure is the existing unrelated landing-page contract expecting `ScrollScrub` in `app/src/routes/index.tsx`; this predates Ludo. The broad workspace-wide test command also executes component tests without browser globals and reports environment failures such as missing `localStorage`; it is not a clean full-workspace signal.
- Migrations `0001` through `0025` are exercised in isolated SQLite by the Ludo migration test, with no foreign-key violations. `0025` is source-only; no live D1 migration or deployment has been run.

## Current deployment status

Migrations `0022` through `0025` and their source changes remain committed-source candidates only; none have been applied to shared live D1. Do not deploy or apply any of these migrations until the owner explicitly approves deployment/migration.


## Customer Loyalty & Offers — PDR Part 17 (migration 0026)

- Added `0026_customer_loyalty_offers.sql`: tenant-scoped customer accounts keyed by HMAC-SHA-256 of the verified normalized email using `AUTH_SECRET` (raw email is not copied into loyalty tables); immutable points ledger; rewards; coupons; branch restrictions; redemption records; and separate marketing-consent records. The order stores only the keyed customer identity hash, coupon/reward references and discount/points amounts.
- Server-side points policy is configurable by the owner: enable/disable, rupees required per point and minimum eligible order. Default is 1 point per ₹100 and minimum eligible spend ₹100. Points are floored to whole units from the final bill after discounts and are awarded by a database trigger only when an eligible non-room-charge order becomes paid.
- Refund/payment reversal and order cancellation reverse the corresponding earned points. Reward points are reserved atomically when a reward is selected; cancelling the order appends a compensating ledger entry and restores points. Ledger updates/deletes are blocked. A balance guard prevents concurrent reward redemptions from spending the same points twice.
- Added owner-only `/loyalty`: create percentage, fixed-amount and item-specific percentage coupons; set minimum order, expiry and maximum total redemptions; optionally restrict coupons to selected branches; enable/disable coupons; create fixed-discount rewards with points cost; enable/disable rewards; and configure earning rules. Mutations are audited.
- Added guest QR checkout support for coupon codes and reward redemption on both individual and shared group orders. Server revalidates active/expiry/usage/minimum-order/branch/item rules, computes discounts from current server menu prices, prevents the same verified customer redeeming the same coupon more than once, and records coupon reservation and reward points deduction in the same atomic order batch. Coupon reservations become redeemed on payment and are released if the order is cancelled.
- Customer loyalty profile is available only after the existing point-bound email OTP session. It displays current points, available rewards, recent paid visits and immutable points activity. Customer identity is HMAC-keyed and no raw email is returned in profile APIs. Profile endpoints are private/no-store.
- Marketing messages are not enabled by default. An optional, separate checkbox saves explicit opt-in/opt-out consent; order/service updates do not imply marketing consent. No marketing campaign sender or third-party messaging provider was added.
- Database guards validate coupon/order/customer/tenant ownership, branch tenancy, coupon usage caps, one active redemption per customer/coupon, and loyalty account/order identity. Tests cover percentage/fixed/item discounts, rounding, HMAC identity, paid-only awards, refund/cancel reversals, room-charge exclusion, reward reservations, duplicate and capped coupons, branch restrictions, consent storage, ledger immutability and owner-only RBAC.
- Limitations: room-charge orders do not earn points because the existing folio posting marks a room account charge paid before actual folio settlement; add accrual when folio settlement is verified. No points expiry, automatic repeat-visit campaign scheduler, marketing message delivery, owner customer-level PII view, or edit-in-place coupon/reward workflow. Customers can see their own recent paid visits and points history.
- No split bills, per-item guest invoices, guest-wise payment statuses or participant-level reward deductions were added. Group orders remain one consolidated bill; the verified submitting guest receives the loyalty credit and owns any coupon/reward selection.

## Latest validation — Part 17

- `bun run typecheck`: passed.
- `bun run check:ui`: passed (25 route/UI files checked).
- ESLint on changed loyalty, checkout, group-order, rules and test files: passed with no warnings.
- Focused regression: 31 tests passed, 111 assertions across loyalty, group ordering, reservations, HR and multiplayer games.
- Application test files: 68 passed, 1 failed, 341 assertions across 17 files. The single failure is the existing unrelated landing-page `ScrollScrub` contract; it predates Part 17.
- Production `bun run build`: passed (client and Cloudflare Worker SSR bundles).
- Migration tests execute `0001` through `0026` in isolated SQLite with no foreign-key violations. No live D1 migration or deployment has been run.

## Current deployment status

Migrations `0022` through `0026` and their application changes are source-only until explicit owner approval. None have been applied to shared live D1. Do not deploy or apply migration `0026` without that approval.

## Billing & tax foundation — PDR Part 18 (migration 0027)

- Added `app/migrations/0027_billing_invoices_tax.sql`: per-menu-item tax category/rate overrides, explicit pre-tax order subtotal and tax fields, independent tenant invoice counters, immutable invoice snapshot records, explicit taxable-base amounts and historical subtotal/taxable-base backfill. Existing order amounts remain unchanged.
- Added `billing.rules.ts` for validated tax policy parsing, integer-paise inclusive/exclusive tax calculation, proportional discount allocation with deterministic remainder distribution, category-wise tax breakdown and invoice number formatting.
- Added `billing.server.ts` for tenant tax policy reads and immutable invoice snapshot allocation. Individual and consolidated group QR order creation now computes tax server-side and persists invoice number, seller identity, line pricing, discount, tax and total in the same D1 batch as the order. No guest-level billing or split-bill functionality was added.
- Added owner-only `/billing` workspace and APIs for tax enablement, default rate, tax-inclusive/exclusive prices, invoice prefix, GSTIN/legal seller details and per-item tax category/rate override. Tax remains disabled by default; tax settings apply only to new orders.
- Updated cashier invoice print view to use immutable invoice number and saved seller/tax snapshot. Updated loyalty award trigger so points are earned on pre-tax discounted spend.
- Added `tests/billing.test.ts` for safe defaults, inclusive/exclusive math, discount allocation, item overrides, invoice number formatting, immutable invoice records, migration integrity and pre-tax loyalty accrual. Billing, loyalty and group-order focused tests pass.
- Migration `0029_razorpay_gateway.sql` adds tenant-scoped gateway accounts, payment attempts and webhook event deduplication. Each tenant enters its own Razorpay Key ID, Key Secret and Webhook Secret in `/billing`; the secrets are AES-GCM encrypted with the stable `AUTH_SECRET` and never returned to the browser.
- QR and consolidated group orders can launch Razorpay Checkout. The server validates the checkout HMAC signature and fetches the payment from Razorpay; only a matching `captured` payment settles the order. `/api/webhooks/razorpay` verifies the raw-body HMAC for `payment.captured` and `payment.failed`, routes by provider order ID and deduplicates event IDs. Frontend redirects alone never settle payment.
- Remaining Part 18 work: configurable delivery/service charges, richer receipt/tax workflows and direct bank-statement import/matching. Manual UPI/card entries are not settlement proof. Razorpay is disabled until a tenant configures credentials; `AUTH_SECRET` must be configured and remain stable.
- Migration `0027` is source-only; no live D1 migration or deployment has been run.

## Multi-method cashier payments — PDR Part 18 (migration 0028)

- Added `0028_multi_method_payments.sql` with a separate `manual_payment_transactions` table for non-cash tenders. The original self-referencing cash/refund ledger is left untouched, avoiding any table rebuild or historical cash-row rewrite. The new ledger supports UPI, card, bank transfer, other manual tender and a separate online method with provider verification metadata; immutable triggers prevent editing or deleting non-cash financial entries.
- Extended cashier collection to record partial payments under cash, manually confirmed UPI, card, bank transfer or other tender. Multiple entries/methods can settle one invoice; the order still has one consolidated bill and one invoice number. No guest-wise or item-wise split bill was implemented.
- Refund records remain linked to the original payment and inherit its tender method. Only manually recorded tenders can be refunded in the cashier UI; gateway refunds are blocked from manual entry and must be provider-completed/verified.
- Cash shift closeout continues to include cash payments/refunds only. `/staff/pos` now provides a 30-day method-wise ledger summary, refund totals, gateway-verified totals when present and branch outstanding balances. Owner `/billing` also reports monthly invoice subtotal, discount, tax and total from immutable invoice records. Manual UPI/card records are explicitly not represented as bank settlement proof.
- `tests/billing.test.ts` verifies multi-method collection against one invoice, method-bound partial refunds, cash-only drawer reconciliation, gateway flag constraints, non-cash ledger immutability and that migration 0028 leaves legacy cash payments/refunds intact.
- Razorpay order creation, checkout UI, signature/webhook verification and gateway ledger settlement are implemented in source. Provider refunds and Razorpay settlement-report reconciliation are implemented in migrations `0030` and `0031`. Migrations `0027`–`0031` are source-only; no live D1 migration or deployment has been run.


## Razorpay checkout and webhook foundation — PDR Part 18 (migration 0029)

- Added tenant-specific Razorpay configuration to `/billing`. Key ID is displayed; Key Secret and Webhook Secret are write-only and encrypted using AES-GCM with HKDF-derived tenant keys from the stable `AUTH_SECRET`. Audit records contain only enablement and key mode, never credentials.
- Added `/api/webhooks/razorpay`. It verifies HMAC against the exact raw request body, resolves the tenant through the original provider order ID, accepts captured payments only when amount/currency/order match, handles payment-failed events and deduplicates provider event IDs.
- Customer QR checkout and consolidated group-order checkout launch Razorpay Checkout. The success callback is not trusted: the server verifies `razorpay_order_id|razorpay_payment_id` HMAC, then fetches the payment directly from Razorpay and settles only `captured` payments. Guest payment status refreshes from the database.
- Gateway payments are recorded in the append-only non-cash ledger with a null staff actor and an explicit system/webhook attribution; they are idempotent by provider payment ID. POS history labels system-originated captures as Razorpay webhook.
- Tests cover AES-GCM encryption/decryption, tenant-bound associated data, tamper detection, HMAC validation, verified capture schema and webhook event deduplication.
- Activation prerequisites: configure the stable `AUTH_SECRET`; each tenant must enter its own Razorpay test/live keys and webhook secret in Billing, then configure the displayed webhook URL for `payment.captured` and `payment.failed`. No credentials have been entered or activated by this implementation.
- Limitations: INR only, branch-linked QR points only; direct bank-statement import/matching is not implemented. Provider refund requests use Razorpay idempotency keys; ambiguous requests remain reserved until a provider response/webhook resolves them. Daily provider settlement reports are imported through migration `0031`.


## Razorpay provider refunds — PDR Part 18 (migration 0030)

- Added `0030_razorpay_refunds.sql` for tenant/branch/order-bound refund requests, original captured payment linkage, provider refund IDs, immutable request identity, terminal-state guards and delete prevention. Pending/submitting refunds reserve the captured balance so concurrent requests cannot over-refund.
- Added owner-only full/partial refund submission in `/billing`. Only server-verified Razorpay captures can be refunded; amount is limited to the remaining captured balance and at least ₹1. Provider refunds remain separate from staff-entered cash/manual refunds.
- Razorpay requests include the documented `X-Refund-Idempotency` header and a stable receipt/reference. A request that times out can be retried with the same idempotency key and exact payload; it is not blindly resubmitted as a new refund. Provider failures release the reserved balance.
- Added signed webhook handling for `refund.created`, `refund.processed` and `refund.failed`. A refund is written to the append-only payment ledger and order payment state/loyalty reversal is updated only after provider processing is confirmed. Pending refunds remain pending; frontend state is never treated as proof of payout.
- Billing displays provider refund references, amounts, reasons and statuses. Audit events record submission/outcome metadata without credentials or card/bank data.
- Tests cover balance reservation, over-refund prevention, processed refund ledger linkage, immutable refund identity/final states and foreign-key integrity.
- Remaining Part 18 work: configurable delivery/service charges, richer receipt/tax workflows and direct bank-statement import/matching. Refund webhooks must be enabled in each tenant's Razorpay dashboard. No live D1 migration or deployment has been run; migration `0030` is source-only.

## Razorpay settlement reconciliation — PDR Part 18 (migration 0031)

- Added migration `0031_razorpay_settlement_reconciliation.sql` for immutable imported settlement report rows and tenant-scoped import runs. Stored fields include transaction type/entity ID, gross amount, debit/credit, fee, fee tax, settled/on-hold flags, settlement ID, UTR, provider timestamps and local match status. No customer contact, VPA, card or raw provider payload is stored.
- Owner `/billing` can import a daily Razorpay Settlement Recon report for a selected date using the documented `/v1/settlements/recon/combined` endpoint. Imports are capped at 1,000 rows per day and persist an explicit potentially-truncated flag when the provider returns the full page.
- Payment rows match only server-verified local Razorpay payment IDs; refund rows match only processed local Razorpay refund IDs. Amount mismatches, unmatched provider rows, adjustments and transfers remain visible for review; no automatic journal posting or fabricated match is performed.
- Reports show provider credits/debits, fees, tax, settlement IDs and UTRs. Provider `settled=true` is not treated as bank-statement confirmation; the owner must verify UTR and net credit against the merchant bank statement separately.
- Tests cover imported row schema, settlement/UTR retention, immutable rows and foreign-key integrity. This uses the merchant's existing Razorpay API credentials; no paid service or additional integration was added. Migration `0031` is source-only; no live D1 migration or deployment has been run.

## Configurable service and room-delivery charges — PDR Part 18 (migration 0032)

- Added tenant-level optional table service charge and hotel room-service/delivery charge rules in the existing business billing policy. Each rule supports a fixed INR amount or a percentage (up to 28%); both default to disabled. The current QR product supports table and room service points, not a separate home-delivery fulfilment channel, so the delivery-style charge is applied to room QR orders.
- Charges are calculated server-side from the current menu subtotal after coupon/reward discounts. The client cannot submit or override a charge amount. The public QR menu discloses the applicable rule before submission; the server recomputes the exact amount when creating an order.
- Charges are separately persisted in `orders.charges_paise` and `invoices.charges_paise`, and included in the immutable billing/invoice snapshot with charge kind, label, amount and tax details. Migration `0032` extends the order billing immutability trigger to protect the charge total.
- When tax is enabled, the business default tax rate is applied to the service/delivery charge. Inclusive-price mode extracts the tax from the charge; exclusive-price mode adds it to the bill. Existing menu item tax overrides and discount allocation remain intact.
- Cashier pending bills and printable invoice/receipt itemize the charge separately. Monthly invoice reporting now totals service/delivery charges separately. Customer order confirmation states the charge and final payable amount.
- Tests cover fixed and percentage rules, disabled rules, discount-aware calculation, inclusive/exclusive charge taxation, immutable charge fields and migration integrity. No guest-wise billing or split-bill feature was added.
- Limitations: no standalone home-delivery fulfilment workflow exists yet, so the room-service/delivery charge applies only to hotel room QR orders; branch-specific fee overrides, per-order waivers and fee-specific tax categories are not implemented. New settings affect new orders only. Migration `0032` is source-only; no live D1 migration or deployment has been run.


## Owner analytics — PDR Part 19 (source-only, no migration)

- Added an owner-only `/analytics` workspace linked from the owner dashboard. The server function reuses the authenticated owner/tenant context, validates a 7/30/90/365-day window, returns private no-store responses and scopes every report query to the current tenant.
- Actual non-cancelled orders drive daily, weekly and monthly billed-sales aggregates, order counts, branch comparison, net billed value after discounts and average order value. Branch currencies remain separate and are never summed together.
- Menu analytics show the most-ordered items and active slow-moving items (including zero-sale items). Peak order hours are based on recorded order creation timestamps. Department response time is measured from task creation to first acknowledgement and includes only tasks with a recorded acknowledgement.
- Added a branch-comparison CSV export. All time buckets currently use UTC because branch-specific timezone conversion is not yet configured.
- No kitchen preparation-time estimate, inventory consumption, customer feedback score, staff performance, room occupancy/reservation, check-in/check-out, housekeeping turnaround or maintenance analytics are fabricated; those require additional trustworthy source events/aggregates and remain future Part 19 work. Daily, weekly and monthly sales trends are all shown; chart scales are normalized within each currency so different currencies are not visually compared as equivalent values.
- Validation: TypeScript passed; custom UI contract passed (28 files); focused ESLint passed; production build passed; all eight analytics SQL statements executed against a representative SQLite schema. Full test suite: 85 passed, 1 failed on the pre-existing landing-page `ScrollScrub` contract. No database migration, live D1 change or deployment was performed.


### Owner analytics expansion — PDR Part 19 (source-only, migration 0033)

- Added hotel branch analytics: active room count, current occupied-room ratio, active stays, reservation creation count, check-ins/check-outs, room-QR order revenue, maintenance request volume and measured housekeeping start-to-completion time. Occupancy is explicitly a current snapshot, not reconstructed historical occupancy. Reservation counts use reservation creation time.
- Added inventory consumption and wastage from the append-only stock movement ledger, grouped by ingredient and branch in the ingredient base unit. No estimated recipe consumption is substituted for actual stock movements.
- Added customer feedback trends from actual complaint records: category, branch, resolved count and resolution duration. The PDR currently has no star-rating/NPS source, so no rating is inferred.
- Added department-task staff performance: assigned/completed task counts and recorded start-to-completion duration. This is not a global employee ranking and excludes work without an assignee.
- Added order lifecycle status events via migration `0033`. Existing orders receive only a known `received` baseline at their creation timestamp; subsequent preparing/ready/served transitions are recorded by the application only after successful updates, preserving existing affected-row semantics. Average preparation time is measured from `preparing` to the next recorded `ready` transition. Existing orders are not assigned inferred preparing/ready timestamps; historic preparation duration cannot be reconstructed. The page explains that reliable timing begins after migration deployment.
- Validation: analytics migration regression tests 3 passed; all 13 analytics SQL queries executed against the full migration schema; TypeScript, UI contract (28 files), focused ESLint and production build passed. Full app suite: 88 passed, 1 failed on the pre-existing landing-page `ScrollScrub` contract. Migration `0033` is source-only; no live D1 migration or deployment.

## Platform administration — PDR Part 20 (source-only, migration 0034)

- Added a separate `platform_admins` identity registry and `platform_admin_sessions` table. Platform access is not inferred from tenant-owner access or from the global `role.super_admin` template; the explicit active platform-admin mapping is authoritative. Sessions use a separate `ss_admin_session` cookie, SHA-256 token hashes, a four-hour lifetime, verified active user checks and independent revocation.
- Added `/super-admin/login` with password verification plus email OTP, rate limits on email/IP, five-minute one-time challenges, resend cooldown and failed-delivery challenge invalidation. Public owner registration cannot grant platform-admin access.
- Added `/super-admin` with live tenant counts, active/suspended business counts, branches, active tenant users, email delivery status, tenant metadata/usage counts and the latest 100 audit events. Tenant content and guest personal data are not exposed.
- Seeded demo tenants are marked using `tenants.is_demo` and excluded from live business/branch/user totals. They remain labelled in the directory and cannot be suspended through the platform console.
- Tenant suspension/reactivation requires a browser confirmation, an exact server-side confirmation phrase, a reason and a tenant-scoped audit log; the audit feed displays the recorded reason for platform tenant actions. Closed tenants cannot be reactivated through this action. Platform sign-in/sign-out are recorded as platform-level audit entries.
- Subscription status and plan assignments are now available in the separate Part 21 console. Database/storage usage and system-error counts remain unavailable: the current D1 binding does not expose storage usage; object storage and central error telemetry are not configured. Direct support access to tenant content is disabled rather than silently granted.
- Bootstrap is intentionally out-of-band: an operator must first provision a verified active `users` record, then insert its `user_id` into `platform_admins` through a controlled D1 administrative session. No public endpoint or tenant owner UI can grant this privilege. Example provisioning SQL after the user has been created and verified:
  `INSERT OR IGNORE INTO platform_admins(id,user_id,reason) SELECT lower(hex(randomblob(16))),id,'Initial platform administrator provisioned out-of-band' FROM users WHERE email_normalized=lower('ADMIN_EMAIL') AND status='active' AND email_verified_at IS NOT NULL;`
  Admin removal is performed by setting `platform_admins.status='suspended'`; existing sessions immediately stop authenticating.
- Validation: platform-admin migration tests 2 passed; all 5 overview SQL queries and the status/audit SQL executed against the full migration schema; TypeScript, UI contract (30 files), focused ESLint and production build passed. Full app suite: 90 passed, 1 failed on the pre-existing landing-page `ScrollScrub` contract. No live D1 migration or deployment.


## Subscription system — PDR Part 21 (source-only, migration 0035)

- Added configurable `STARTER`, `GROWTH`, `PROFESSIONAL` and `ENTERPRISE` plan records. The initial editable limits are Starter (1 branch / 20 tables / 10 rooms / 5 employees), Growth (3 / 100 / 50 / 30), Professional (10 / 500 / 250 / 150) and Enterprise (unlimited). `-1` means unlimited. These are editable starting limits, not hardcoded commercial policy. Analytics, loyalty, inventory and advanced-report entitlements are stored on each plan and can be changed by a platform administrator.
- No plan price is seeded. `price_paise` is nullable and stored in the database; the application contains no fixed subscription price. Currency and monthly/yearly/custom billing interval are plan configuration.
- Existing tenants are assigned a hidden `Legacy` grandfathered plan with unlimited limits and all current modules enabled. This avoids unexpectedly restricting existing businesses when the migration is first applied. Demo tenants also retain a separate legacy assignment and are excluded from commercial subscription totals.
- New business registrations receive a 14-day Starter trial as part of the same D1 registration batch. Trial expiry is calculated from the database timestamp; expired trials lose premium-feature access and cannot provision additional resources. Core ordering/operations are not automatically shut down by this increment.
- `/subscription` shows the owner's current plan/status, start/trial/renewal date, database-backed active branch/table/room/employee usage, feature entitlements, available public plans and a single pending upgrade request. Owners can request a plan; they cannot assign themselves a paid plan.
- `/super-admin/subscriptions` allows platform admins to edit plan name/description, optional price, billing interval, all four quotas and feature flags; it also displays tenant assignments and subscription status totals, and reviews owner upgrade requests. Plan edits and upgrade approve/reject actions require an audit reason, typed confirmation phrase and browser confirmation. Approval records the previous/new plan and status in `subscription_events`; an optional renewal date can be set.
- Approval is a manual entitlement decision only. The application does not collect or verify money during approval. No recurring billing provider, checkout, webhook, automatic renewal, payment retry, subscription invoice, tax invoice or automatic dunning is implemented. Until a billing provider is selected, the platform operator must handle any commercial settlement outside this application; plan price metadata must not be treated as a payment receipt.
- Enforced quotas: branch creation is checked in the owner API and a database trigger; active tables and rooms have database insert/reactivation guards; employee invitations/reactivations are checked in the staff API and database triggers. Counts exclude inactive service points/branches and owner/super-admin memberships. Lowering a plan below existing usage does not delete data; it blocks additional provisioning until usage is within the new limit or the plan is raised.
- Enforced features: analytics API requires analytics; 365-day analytics additionally requires advanced reports; inventory server functions require inventory; owner/guest loyalty APIs and normal/group checkout coupon/reward redemption require loyalty. Feature checks are server-side, not just UI visibility.
- Validation: subscription migration tests 5 passed; all subscription overview SQL statements executed against a full migrated SQLite schema; manual approval/history SQL and duplicate-review guards executed successfully; TypeScript, UI contract (32 files), focused ESLint and production build passed. Full app suite: 95 passed, 1 failed on the pre-existing landing-page `ScrollScrub` contract. Migration `0035` is repository-only; no live D1 migration or deployment.


## QR security — PDR Part 22 (source-only, migration 0036)

- Added `service_points.qr_token_hash`, `qr_expires_at`, `qr_activated_at`, `qr_revoked_at` and `qr_rotated_at`; a partial unique index prevents token-hash reuse. Raw QR tokens are never persisted.
- Tokens are generated from 32 cryptographically random bytes (256 bits), encoded as 64 lowercase hex characters and stored only as SHA-256 hashes. Token lookup is constant-shape, tenant-scoped and rejects malformed tokens before database access.
- Shared `resolveActiveQrPoint` validates tenant slug/status, token hash, explicit activation, QR revocation, QR expiry, service-point active state, active branch belonging to the same tenant, tenant business type, and (for rooms) an active `hotel_rooms` row linked to that exact service point and branch. Table-only features such as group ordering, restaurant reservations and multiplayer games additionally require a table token.
- All guest QR endpoints now resolve the token: public menu/order, customer OTP/session, order and service tracking, service requests, complaints, reservations, Razorpay checkout/verification, loyalty/consent, group ordering and Tic-Tac-Toe/Memory Match/Ludo. No guest endpoint accepts the old sequential service-point code as a credential.
- Public menu response no longer exposes tenant or service-point database IDs or the complete tenant's service-point directory. The page displays only the scanned location label/type. The QR token URL response is no-store and sets `Referrer-Policy: no-referrer` to reduce bearer-token leakage.
- Owner `/qr-management` can create table/room locations under an active branch (room creation also creates the linked hotel room record), lists QR status and expiry, and can issue/activate a QR, regenerate it (old token immediately invalidated), choose 30/90/180/365-day or no expiry, and deactivate/revoke it. Each sensitive action requires typed confirmation, a reason and browser confirmation; actions are written to tenant audit logs.
- QR images are generated locally with the `qrcode` package; token URLs are not sent to third-party QR image services. The full QR URL is returned only once at issuance and is not retrievable from the stored hash. Owners should download/print it immediately; if lost, regenerate it.
- Existing QR codes based on public table/room codes stop working once migration `0036` is applied. After deployment and migration, owners must issue new QR codes from Dashboard → QR security and replace old printed codes. Existing service-point rows start with no token and show as `Not issued`; no insecure legacy-code fallback is retained.
- Migration links the seeded demo hotel room QR to a normalized hotel room record so it follows the same room validation rules. Existing real room QR points must likewise be linked to an active `hotel_rooms` row before issuing a token.
- Validation: QR security tests 7 passed, covering random token/hash storage, sequential-code rejection, malformed/wrong-tenant tokens, expiry, revocation, inactive point/branch, room linking/type checks, rotation, audit guards and tenant business-type checks; TypeScript, UI contract (33 files), focused ESLint and production build passed. Full app suite: 102 passed, 1 failed on the pre-existing landing-page `ScrollScrub` contract. Migration `0036` is repository-only; no live D1 migration or deployment.


## Notifications — PDR Part 23 (source-only, migration 0037)

- Added tenant- and membership-scoped `notifications` inbox records, unique `(tenant_id,event_key,recipient_membership_id)` deduplication, read/unread timestamps, `notification_preferences`, and a separate `notification_email_outbox`. All records are tenant-bound; staff receive only their branch events plus events targeted to global owner memberships, filtered by role or an exact assigned recipient.
- Wired notifications after successful commits for: new standard and shared-group orders; kitchen order-ready; order-delay; guest waiter calls; cleaning/housekeeping and laundry requests; maintenance requests/tasks; new restaurant reservations; new guest complaints; fully paid POS and server-verified Razorpay invoices; and new shift handovers. Duplicate idempotent guest submissions do not create duplicate inbox items.
- Order-delay policy: an order still in `received` or `preparing` for more than 30 minutes is marked as delayed when an authorized order operations board is loaded. The unique event key prevents repeat alerts. There is no configured scheduled Worker/cron in this project, so delay detection is not a background timer.
- Added `/notifications` for owner and staff: latest 100 items, unread count, mark one/all read, mark unread, per-membership email/browser/voice preferences, and real email outbox status counts. Owner and staff landing dashboards link to the inbox.
- Browser alerts use the native Notification API only after the user explicitly grants browser permission. Authenticated owner/staff workspaces poll every 30 seconds while the app is open; browser notifications are not Web Push and will not arrive after the app/browser is fully closed. The inbox itself polls while open.
- Optional voice uses the device's built-in `speechSynthesis` API and speaks only the notification title. It is off by default and requires an explicit per-membership opt-in. No audio is uploaded or sent to a third-party voice service.
- Transactional email is opt-in per membership and uses the existing Resend/Brevo email adapter. Recipients are resolved from active tenant memberships at send time; email addresses are not copied into the notification or outbox tables. Delivery attempts are deduplicated per notification, capped at three, and retried with increasing 1- and 5-minute delays. Interrupted processing claims are recoverable after five minutes; terminal failures and generic failure codes are retained. Existing `email_delivery_logs` records each provider attempt without exposing recipient addresses.
- Retry processing is driven by authenticated workspace polling (every 30 seconds while a business workspace is open, or when the inbox is opened); the project has no scheduled Worker trigger configured. If no owner/staff workspace is active, pending email retries resume on the next authenticated poll. In-app delivery is immediate after the business write; notification failures are isolated and do not turn a successful order/request/payment into a reported failure.
- Notification delivery preferences default to in-app enabled, browser preference enabled (actual browser delivery still requires browser permission), email disabled and voice disabled. Email requires existing EMAIL_PROVIDER, EMAIL_API_KEY and EMAIL_FROM configuration. Voice/browser are local device features.
- Optional voice is implemented locally. No external push provider, background Web Push subscription, SMS, WhatsApp, guest-facing email notification, or voice call is configured. Customer email remains used only for the existing verified transactional customer flows, not reused for marketing.
- Validation: notification tests 3 passed for migration/schema, recipient role/branch scoping, event deduplication/read state, email opt-in, retry-state constraints and voice default; TypeScript, UI contract (34 files), focused ESLint and production build passed. Full app suite: 105 passed, 1 failed on the pre-existing landing-page `ScrollScrub` contract. Migration `0037` is repository-only; no live D1 migration or deployment.


## Offline and network resilience — PDR Part 24 (source-only; no migration)

- Guest QR carts now persist per business slug and QR service point in versioned browser storage. Only menu item IDs and quantities are saved; display names and prices are rehydrated from the current server menu, and removed/unavailable items or invalid quantities are discarded.
- A checkout attempt stores its idempotency key and exact retry fields locally before the network request. If the browser closes or the response is lost after the server accepted the order, the guest can reopen the same QR page and retry with the same key and payload; the existing server-side tenant/idempotency-key plus request-hash check returns the original order instead of creating another. Editing cart lines, notes, payment choice, coupon or reward invalidates the prior attempt key.
- QR ordering listens for browser online/offline events, displays connection state, disables order submission while offline, and shows a manual fallback to ask staff at the counter. A failed/ambiguous request is explicitly unconfirmed; the cart remains available and the guest must retry after reconnect. No automatic order submission or background replay occurs.
- Cashier POS now displays offline state and blocks payment/refund/shift/discount mutations when the browser reports offline. Each cashier tender and refund stores its retry key and exact request fields in local browser storage. The server now replays the original cash/manual payment or refund ledger row only when tenant, branch, original payment/order, amount, method/reference or reason match; a mismatched retry key is rejected. POS success notices still appear only after the server action resolves and the workspace refreshes. Existing Razorpay signature/webhook verification remains authoritative.
- Offline storage contains no customer email, OTP, session cookie/token, payment credential, cached price or payment status. Browser navigator.onLine is only a connectivity hint; a failed request can still occur while it reports online. The server remains the final authority.
- No service worker/background sync, offline payment, SMS/WhatsApp fallback, or auto-submit queue was added. Manual fallback means asking on-site staff; it does not create an order in the backend.
- Validation: offline cart unit tests 3 passed (identifier-only serialization, current-menu restoration, stale/corrupt/invalid line rejection); TypeScript passed; UI contract passed (34 files); focused ESLint passed; production build passed. Full app suite: 108 passed, 1 failed on the same pre-existing landing-page ScrollScrub contract. No database migration was required. Source-only; no live D1 migration or deployment.


## Privacy and security hardening — PDR Part 25 (source-only; no migration)

- Authentication audit confirms owner/staff passwords use Argon2id with a fixed, bounded parameter set (memory 19 MiB, two iterations, one lane), random 16-byte salts and 32-byte hashes. Verification rejects malformed PHC values and unsupported cost parameters before invoking WASM, preventing corrupted stored hashes from requesting unbounded Worker resources.
- Owner, staff, platform-admin and guest sessions use cryptographically random 256-bit bearer tokens. Only SHA-256 token hashes are stored in D1. Session cookies are `HttpOnly`, `Secure`, `SameSite=Strict`, path-scoped and have bounded lifetimes. Staff sessions are membership/tenant-bound and check active user, membership, tenant, branch and role on each lookup; platform-admin sessions require a separate active platform-admin record. Revocation is persisted server-side.
- State-changing TanStack server functions were scanned for same-origin enforcement. All application POST handlers use `assertSameOriginHeaders`; the only exception is the non-mutating sample `example.functions.ts`. Customer OTP and owner/staff/admin authentication handlers apply the same check. The Razorpay webhook is intentionally exempt from browser-origin checks and instead requires provider HMAC signature verification over the exact raw request body, bounded payload size and event/payment idempotency.
- OTP challenges store keyed hashes, not plaintext codes; codes expire, are single-use, have bounded verification attempts and resend cooldowns, and requests are rate-limited by hashed identity plus IP where available. Customer email is stored only for required transactional identity/session flows; marketing consent is separate and no marketing sender is wired.
- Tenant and role isolation is enforced through session-bound membership checks, tenant-scoped SQL, branch constraints, role-permission joins, QR tenant/branch validation and payment webhook matching against the tenant's gateway account and local invoice/payment attempt. Existing QR and Razorpay security tests cover token and signature-adjacent workflows.
- Global Worker responses now add `object-src 'none'`, same-origin manifest and worker restrictions, `X-Permitted-Cross-Domain-Policies: none`, `X-Download-Options: noopen`, `Origin-Agent-Cluster: ?1` and `Cross-Origin-Opener-Policy: same-origin-allow-popups`. Existing host approval iframe and Razorpay checkout allowlists are preserved. HSTS, `nosniff`, referrer and permissions policies remain enabled. `frame-ancestors` remains controlled by the hosting platform to avoid breaking the required host preview/approval iframe.
- Upload audit: there is currently no customer/staff arbitrary file-upload endpoint or R2 object-write workflow in the application. Complaint attachment/upload is not silently treated as complete; no unsafe generic upload endpoint was introduced. If uploads are added later, they must enforce MIME sniffing, byte limits, generated object keys, authorization and malware/content handling before release.
- Privacy/data lifecycle audit: no dedicated tenant-wide personal-data deletion/retention workflow or automated secure-backup scheduler is currently implemented. Existing owner/platform CSV exports and operational audit logs are not a substitute for a complete GDPR-style deletion/retention policy or independent backup/restore verification. These remain explicit follow-up requirements for the data-recovery phase; no data is deleted automatically.
- No new database migration, third-party security scanner, paid service or secret was added. No live D1 migration or deployment has been run.


## Database normalization and integrity — PDR Part 26 (source-only, migration 0038)

- Audited the complete ordered migration chain `0001`–`0038` by applying it to a fresh SQLite database with foreign-key enforcement enabled. The reconstructed schema contains 94 application tables; `PRAGMA foreign_key_check` reports zero violations. This is a repository-schema test, not a claim about the live D1 database, which was not modified or inspected for this phase.
- The PDR's logical entities are represented by the existing modular schema rather than duplicated into parallel tables: restaurant tables and QR credentials are represented by branch-scoped `service_points` plus secure QR token fields; menu variants/add-ons/allergens are not falsely claimed as complete separate modules; payment, refund, folio and loyalty ledgers have dedicated normalized tables. `roles` and `permissions` are shared platform reference data; `subscription_plans` are platform-wide plan definitions; `tenants` and `users` are identity roots; rate-limit buckets and provider delivery logs are intentionally cross-tenant operational records. Platform-admin sessions/identities are separate global security identities. These intentionally global tables do not need a tenant_id column.
- Found and closed a database-level isolation gap: several legacy single-column foreign keys could prove that a related row existed without proving it belonged to the same tenant. New insert/update guards reject cross-tenant service-point/branch links, menu-item/category links, order/service-point and order assignment/group/coupon/reward links, order-item/order/menu-item links, and service-request/service-point/assignee links. Branch-scoped staff assignments must match the service point's branch; global owner memberships remain permitted.
- Added query indexes for `(tenant_id,order_id)` on order items, tenant menu-category sorting, tenant/service-point/order-status/time order queues, and tenant/service-point/service-status/time request queues. These target actual API access patterns; SQLite `EXPLAIN QUERY PLAN` confirms the order-item lookup uses its new composite index instead of a full table scan.
- No destructive table rebuild, column rename, data rewrite, duplicate table, or speculative table was introduced. Existing application APIs and tenant model remain unchanged. The migration is additive and guarded by `IF NOT EXISTS` for indexes/triggers.
- Validation: migration-chain/foreign-key check, cross-tenant insert rejection and index-presence/query-plan tests: 3 passed; billing and analytics regression tests: 20 passed; combined focused run: 23 passed. TypeScript and UI contract passed (34 files). Full suite: 111 passed, 1 failed on the pre-existing landing-page `ScrollScrub` contract. Production build and final lint are recorded with this phase's commit checks below. Migration `0038` is repository-only; no live D1 migration or deployment.


## Performance and scalability — PDR Part 27 (source-only)

- Added a shared visible/connectivity-aware polling scheduler. Customer QR group/order/service/complaint/reservation tracking, owner dashboard, staff operations/complaints/departments/hotel/inventory/POS/reservations, and notification inbox/background watcher now pause network polling while the tab is hidden or the browser reports offline; they resume when the tab becomes visible or connectivity returns. The scheduler prevents overlapping requests, cleans up listeners/timers and applies capped exponential backoff when a callback rejects. Group-order refresh moved from 5 seconds to 8 seconds; other workflow intervals remain unchanged to preserve operational freshness.
- Added complaint desk pagination: 50 complaints per request, stable tie-break ordering, offset/hasMore response and a Load more action. Activity history is now queried only for the complaint IDs in the requested page (bounded to 500 events) rather than loading the branch's latest 300 events on every refresh. The endpoint is private/no-store. Existing complaint and activity indexes were inspected and reused; no redundant index was added.
- Optimized the operations board's independent permission lookups and delayed-order notification fan-out with parallel execution. The board response is explicitly private/no-store. Its order and service queues already have hard caps of 100 and use correlated aggregation rather than one client query per order item; no N+1 client/server round-trip was added.
- Audited the existing API result limits: operational queues, POS, billing, reservations, analytics and platform directories already use bounded result sets. Complaint pagination is now the first incremental Load more flow; other bounded boards still show their configured latest/active window rather than claiming full historical pagination.
- Public QR menu data remains `private, no-store`: its request includes a bearer QR token, and menu price/availability must be fresh at checkout. Caching this response at a shared CDN could leak tenant/service-point data or serve stale prices. Authenticated operational data also remains private/no-store. No unsafe shared cache was introduced.
- Image compression/lazy loading was not added because this application currently has no general customer/staff image-upload or image-gallery pipeline to optimize. No Redis, microservices, new paid infrastructure or scheduled archival was introduced. Automated archival remains deferred until the privacy/retention policy is approved; deleting old operational or financial records without that policy would be unsafe. OTP/auth throttles remain in place; a platform-wide edge rate limiter requires hosting-level configuration and is not represented as completed by this code change.
- Validation: adaptive polling and pagination contract tests: 4 passed; targeted staff/security tests: 6 passed; TypeScript, UI contract (34 files), focused ESLint and production build passed. Full suite: 115 passed, 1 failed on the pre-existing unrelated landing-page `ScrollScrub` contract. No migration was required; no live D1 migration or deployment.


## Backups and data recovery — PDR Part 28 (source-only)

- Added an owner-only `/data-recovery` workspace and dashboard navigation. It reports actual deployment capability: manual export is available in the application, while scheduled backups and a separate off-site copy are explicitly marked **not configured**. The app manifest currently has `r2: false`; no scheduled backup Worker/cron binding exists. No backup is claimed to be running and a free hosting plan is not treated as a backup guarantee.
- Manual export downloads a versioned `suvidha-sathi-<tenant>-export-YYYY-MM-DD.json` archive. It reads only an explicit allowlist of tenant-scoped tables, verifies every allowlisted table has a `tenant_id` column, pages each table in batches of 250 and rechecks the active owner session and tenant for every page. It never accepts a caller-supplied SQL table identifier outside the allowlist.
- Authentication sessions, OTP challenges, payment gateway credential ciphertext, participant bearer-token tables, QR token hashes, token hashes, customer-key hashes, OTP hashes, idempotency/request hashes and join codes are excluded. Exported data is therefore a business data portability archive, not a byte-for-byte D1 backup or a credentials recovery image. QR credentials and payment gateway secrets must be reissued/reconfigured after a controlled restore.
- Export start/completion/failure events are recorded in the tenant audit log with export ID, row count, table count and failure reason. Export APIs use private/no-store headers and same-origin checks on state-changing requests. The export history shows the latest 30 audit events.
- Added restore guidance: retain separate copies, verify the JSON and tenant identity, match schema/migration versions, restore only into a controlled environment, and reconcile financial/operational ledgers before reopening. No direct production restore button or destructive import is exposed.
- This is a best-effort logical export assembled across multiple paginated D1 reads, not a point-in-time transactional snapshot. Changes made while an export is running may be reflected in later pages. Very large exports require adequate browser memory. Owners should export during a quiet period and retain original files unchanged.
- Validation: migration-backed export policy tests verify every allowlisted table exists, has tenant scope and accepts the paginated query; tests also verify sensitive tables/columns are excluded and owner/audit/session checks are present. No schema migration was required. No R2 provisioning, live D1 migration or deployment was performed.


## Testing and quality assurance — PDR Part 29 (source-only)

### Test tooling and execution

- The checked-in application test runner is Bun's `bun:test` (`bun test tests/*.test.ts`). Vitest and Playwright are not direct project dependencies and no Playwright browser binary is installed in the app workspace. No browser E2E run is claimed. Adding a second test runner without a browser/deployment harness would not create meaningful end-to-end coverage; the existing migration-backed SQLite integration approach is retained for this phase.
- Added `tests/quality-assurance.test.ts` with 10 new focused scenarios: owner session subject/expiry/revocation, customer OTP resend cooldown, OTP expiry and five-attempt cap, OTP rate limiting and window reset, cross-tenant menu isolation, same-tenant order idempotency, cross-tenant idempotency-key isolation, waiter-call idempotency/tenant scope, Ludo reconnect via hashed player token and heartbeat, responsive mobile navigation/layout contract, and order request fingerprint mismatch protection. (The new file contains 10 tests; the landing contract correction is an existing test.)
- Corrected a stale landing-page contract assertion that still expected the retired `ScrollScrub` component even though the current root route is the custom hospitality marketing page and `/app` is the separate workspace. This removed the previously persistent unrelated test failure without changing application behavior.

### PDR mandatory scenario coverage matrix

| PDR scenario | Current test coverage |
| --- | --- |
| Tenant isolation | `database-integrity`, `qr-security`, `inventory`, `quality-assurance` |
| Owner authentication | `quality-assurance` (active, expired, revoked and wrong-subject sessions) |
| Staff permissions | `staff-auth`, `staff-hr`, `department-workflows`, `restaurant-reservations` |
| Customer OTP | `quality-assurance` (cooldown, resend invalidation, tenant scope) |
| OTP expiry | `quality-assurance` |
| OTP resend limits | `quality-assurance` (60-second cooldown and 15-minute rate window) |
| QR validation | `qr-security` |
| Menu loading | `quality-assurance` (active menu restricted to resolved tenant) |
| Cart calculation | `billing`, `offline-resilience`, `customer-loyalty` |
| Order creation | `billing`, `database-integrity`, `quality-assurance` (order row/idempotency constraints; API handler contract) |
| Duplicate order prevention | `quality-assurance`, `offline-resilience`, `group-ordering` |
| Kitchen updates | `staff-auth`, `analytics`, `inventory` |
| Waiter calls | `staff-auth`, `quality-assurance`, `notifications` |
| Split billing | **Intentionally excluded** at the user's explicit request; no split-bill feature or tests added. |
| Reservation | `restaurant-reservations` |
| Room service | `hotel-pms`, `department-workflows`, `billing` |
| Guest folio | `hotel-pms` |
| Inventory | `inventory`, `analytics` |
| Payment verification | `billing`, `staff-auth`, `security-headers` |
| Ludo turn validation | `guest-ludo` |
| Ludo reconnection | `quality-assurance` (hashed player token and heartbeat) |
| Complaint workflow | `hotel-pms` (complaint tenant/branch scope, idempotency and audit) |
| Data export | `data-recovery` |
| Mobile responsiveness | `quality-assurance` responsive CSS/navigation contract; no real browser viewport automation yet. |

### Validation results

- Full regression suite: **129 passed, 0 failed, 828 assertions across 28 test files**.
- New Part 29 focused tests plus landing contract: 13 passed, 0 failed.
- Migration-backed tests apply the ordered application migrations to in-memory SQLite with foreign keys enabled. They do not mutate or certify the live D1 database.
- Remaining QA limitations: no Playwright browser E2E, no Vitest runner, no live Cloudflare D1 integration environment, no actual SMTP inbox delivery test, and no real Razorpay sandbox transaction. Razorpay HMAC and ledger/idempotency logic are covered locally, but provider end-to-end settlement still needs an approved sandbox account and test credentials. Mobile coverage is a responsive source/CSS contract rather than device/browser screenshots.
- No feature migration or live deployment was required for this QA phase. The split-billing scenario remains excluded by user instruction.


## Implementation roadmap — PDR Part 30

- Audited the master PDR phases against the current route tree, API modules, migrations `0001`–`0038`, README, phase history, test suite, Worker manifest and external secret configuration.
- Phase 0 existing project audit is complete. Phases 1–7 have substantial source implementations but remain partial or externally gated as listed in `PDR-ROADMAP-AND-DOD.md`; none is promoted to production-complete solely because code and local tests exist.
- Critical release gates: controlled review/application of the full migration chain to the actual live D1 database, verified independent backup/rollback, configured email provider and stable `AUTH_SECRET`, out-of-band Super Admin bootstrap, tenant QR migration verification, Razorpay sandbox checkout/webhook/refund/reconciliation, and desktop/mobile browser workflow acceptance.
- Prioritized roadmap: P0 deployment/migration and external configuration; P1 browser E2E, observability and verified backup/restore; P2 pilot-driven hotel/complaint/inventory/notification/commercialization gaps; P3 game administration, measured scale testing and data lifecycle.
- Split billing, item/quantity bill allocation, separate guest invoices and guest payment states are explicitly excluded despite generic roadmap references in the original PDR.
- Full module status, estimates, exclusions and acceptance gates are maintained in `PDR-ROADMAP-AND-DOD.md`.

## Definition of Done — PDR Part 31

- Adopted the PDR's ten mandatory completion conditions: usable frontend; authoritative backend; persisted database state; validation; permissions; tenant isolation; safe error handling; verified mobile layout; passing automated tests; and a completed real workflow in a safe staging/test environment.
- Added a module-by-module status matrix using only `COMPLETED`, `PARTIALLY COMPLETED`, `PLANNED`, `BLOCKED` and `REQUIRES EXTERNAL CONFIGURATION`. Source-only implementation, local SQLite tests or an unconfigured provider do not qualify as production completion.
- Group ordering is complete only as one consolidated order; split billing is excluded. Offline resilience is complete only for cart persistence and explicit idempotent retry, not offline order/payment submission. Data recovery remains partial because scheduled/off-site full database backups and restore drills are not configured.
- Release checklist requires live D1 schema comparison, independent backup/rollback, explicit migration/deployment approval, secrets/provider setup, Super Admin bootstrap, QR/payment verification, browser E2E, two-tenant permission tests and production health checks.
- Detailed checklist and QA baseline are maintained in `PDR-ROADMAP-AND-DOD.md`.


## P0 release readiness audit — 2026-12-11 (read-only; release blocked)

- Live hosting reports a deployed production URL, but does not expose the deployed Git commit. Live D1 read-only inspection found only seven application tables and `d1_migrations` records only `0001_init.sql` and `0002_suvidha_sathi.sql`; repository migrations `0003`–`0038` (36 migrations) remain unapplied according to that ledger.
- Hosting secret metadata returned no configured secret names. `AUTH_SECRET`, `EMAIL_PROVIDER`, `EMAIL_API_KEY` and `EMAIL_FROM` are therefore unconfigured/unverified until explicitly set and tested. No secret values were accessed.
- Manifest confirms D1 enabled, R2/KV disabled and no Durable Object. No full independent D1 backup or restore drill was evidenced; tenant JSON export is not a complete D1 backup.
- Validation on this checkout: 129 tests passed, 0 failed, 828 assertions across 28 files; TypeScript, 35-file UI contract and local production build passed. Full ESLint reports 8 findings (3 set-state-in-effect and 5 explicit-any). SMTP inbox, Razorpay sandbox, browser/mobile E2E and live migration smoke tests remain outstanding.
- Detailed evidence and required release sequence: `P0-RELEASE-READINESS-AUDIT.md`. No live D1 write/migration, secret change, deployment, backup mutation, paid resource provisioning or community publication was performed. Production migration/deploy still requires explicit user approval.


## P0 incremental migration rehearsal — 2026-12-11 (source-only)

- Added a regression test that starts from the exact live migration baseline (`0001`–`0002`), creates representative existing tenant/menu/order/order-item/service-request rows, then applies `0003`–`0038` in order while recording the migration ledger and checking foreign keys after each migration. It verifies that original business records survive, existing cleaning requests are timestamp-backfilled and imported into the department queue, and new service requests receive `updated_at`.
- The rehearsal found that migration `0010` attempted to add `service_requests.updated_at` with a non-constant SQLite default. This does not work on a populated table. Changed it to a constant default, a backfill from `created_at`, and an insert trigger for future requests.
- Validation after the fix: full suite 130 passed, 0 failed, 874 assertions across 28 files; TypeScript, 35-file UI contract, production build and focused ESLint for the changed test passed. Full-project ESLint still has 8 pre-existing findings in unrelated files.
- This validates an isolated SQLite rehearsal only. Live D1 still records only `0001`–`0002`; no live migration, backup mutation, secret change or deployment was performed.


## P0 D1 backup and rollback preparation — 2026-12-11 (documentation only)

- Reviewed current official Cloudflare D1 documentation. D1 Time Travel is automatic and has no additional cost for databases on the production storage backend; retention is up to 7 days on Workers Free and 30 days on Workers Paid. The actual live database backend version and current bookmark are not exposed by the connected read-only website tools, so eligibility remains unverified.
- Documented the operator procedure to check `wrangler d1 info`, capture the current Time Travel bookmark, export a full remote SQL dump with `wrangler d1 export`, checksum/store it outside the repository, rehearse restore into an isolated database, and use Time Travel restore only with explicit approval because it overwrites the live DB. Cloudflare notes that a running export blocks other database requests.
- No export, restore, R2 provisioning, paid service, live migration or deployment was executed. Runbook: `D1-BACKUP-AND-ROLLBACK-RUNBOOK.md`.


## P0 Worker secrets and Super Admin bootstrap preparation — 2026-12-11 (documentation only)

- Added an operator runbook for `AUTH_SECRET`, `EMAIL_PROVIDER`, `EMAIL_API_KEY` and `EMAIL_FROM`, including provider endpoints, sender verification and test-mail acceptance. No secret values were generated/read/configured and no email was sent.
- Documented that `AUTH_SECRET` must be stable because it is used for OTP HMACs, customer identity/loyalty hashes and tenant Razorpay AES-GCM credential encryption. Unplanned rotation can break these flows.
- Documented the out-of-band Super Admin process: create a verified active user through owner registration, verify password hash, then insert that exact user into `platform_admins` only after migration `0034` is approved/applied. No admin was created.
- Runbook: `WORKER-SECRETS-AND-ADMIN-BOOTSTRAP.md`. Preview and production share the same D1 database in this hosting setup; do not use preview as a migration rehearsal environment.


## P0 lint and React subscription cleanup — 2026-12-11 (source-only)

- Cleared all eight repository ESLint errors. Carousel scroll availability is now derived from the Embla API and refreshed by select/reInit subscriptions; the mobile breakpoint hook uses `useSyncExternalStore`; staff directory initial async loading no longer invokes state updates synchronously from the effect; department workflow tests use explicit row types instead of `any`.
- Validation: full ESLint passed; full suite 130 passed, 0 failed, 874 assertions across 28 files; TypeScript passed; UI contract passed (35 files); production build passed locally. Build emitted existing Vite/Rolldown externalization warnings for Node built-ins but completed successfully.
- No business API/schema change, live D1 mutation, secret change or deployment.

### 2026-12-11 — P0 release-gate revalidation

- Re-ran the full automated suite: 130 passed, 0 failed, 874 assertions across 28 test files.
- Re-ran TypeScript, UI contract (35 files), and full ESLint: all passed.
- Re-ran the production build: completed successfully; Vite reported non-fatal Node built-in externalization warnings in TanStack SSR dependencies.
- Refreshed `P0-RELEASE-READINESS-AUDIT.md` to record the latest source verification baseline and build warning.
- No production D1 export, Time Travel inspection, migration, secret mutation, deployment, or paid resource provisioning was performed.

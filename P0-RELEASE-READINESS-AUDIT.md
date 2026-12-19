# P0 Release Readiness Audit

**Audit date:** 2026-12-11  
**Repository:** `main`; latest source verification baseline `037991e`
**Production URL:** `https://suvidha-sathi.higgsfield.app`  
**Decision:** **BLOCKED — do not run the current application against the live D1 database yet.**

This is a read-only release audit. No live D1 writes, migration, secret changes, deployment, public-feed publication, or paid-resource provisioning were performed.

## 1. Live hosting and database evidence

The hosting status endpoint reports the production site as `deployed` and `listed_in_community` as `false`. The status response does not identify the deployed Git commit, so it does not prove that production is running repository commit `3c4e08e` or the current source tree.

The live D1 read-only inspection returned these application tables:

- `tenants`
- `service_points`
- `menu_categories`
- `menu_items`
- `orders`
- `order_items`
- `service_requests`

The live `d1_migrations` ledger contains exactly:

| Applied ID | Migration | Applied at (UTC) |
|---:|---|---|
| 1 | `0001_init.sql` | 2026-12-09 21:46:14 |
| 2 | `0002_suvidha_sathi.sql` | 2026-12-09 21:46:14 |

The repository contains 38 ordered SQL migrations (`0001`–`0038`). Therefore migrations `0003`–`0038` (36 files) are not recorded as applied in the live database. The source migration chain's in-memory SQLite test reconstructs 94 application tables; that test schema must not be confused with the seven application tables currently observed in live D1.

The first populated-data incremental rehearsal exposed a defect in migration `0010`: SQLite cannot add `updated_at` to a non-empty `service_requests` table with a non-constant `datetime('now')` default. Migration `0010` has now been corrected in source to add a constant empty default, backfill existing requests from `created_at`, and initialize future inserts with a trigger. The rehearsal now applies `0003`–`0038` over a `0001`–`0002` baseline with representative tenant, menu, order, order-item and service-request records; it verifies preservation, department-task backfill, the 38-entry migration ledger and foreign-key integrity. This is isolated local validation only, not a live migration.

**Impact:** source features that depend on later tables/columns/triggers are not proven operational against this live database. Secure QR token storage (`0036`), notifications (`0037`), and integrity guards/indexes (`0038`) are among the unapplied changes. Do not treat source tests or a successful local build as live-schema acceptance.

## 2. Runtime configuration and secrets

The hosting secrets metadata endpoint returned an empty configured-secret-name list. No secret values were requested or exposed.

The source declares these required Worker environment bindings:

- `AUTH_SECRET` — minimum 32 characters; used for OTP/customer identity protection, sessions and payment credential encryption/signing flows.
- `EMAIL_PROVIDER` — `resend` or `brevo`.
- `EMAIL_API_KEY` — provider API key.
- `EMAIL_FROM` — verified sender identity.

No configured secret names were visible at audit time. Treat all four bindings as **not configured / unverified** until set through the hosting settings and tested after an approved deploy. Never paste secret values into source control or chat. `AUTH_SECRET` must remain stable: code uses it for OTP HMACs, customer identity hashes and tenant Razorpay AES-GCM credential encryption; casual rotation breaks outstanding OTP validation, loyalty identity linkage and decryption of stored gateway credentials. See `WORKER-SECRETS-AND-ADMIN-BOOTSTRAP.md`.

Razorpay merchant credentials are tenant-configured and encrypted in D1 using `AUTH_SECRET`; they are not a substitute for the Worker-level secret. Sandbox checkout, webhook, refund and reconciliation acceptance remain outstanding.

## 3. Infrastructure and backup posture

`app/app.manifest.json` currently declares:

- D1: enabled
- R2: disabled
- KV: disabled
- Durable Object: not configured

No scheduled backup Worker/cron or off-site backup destination is configured in the application manifest. Cloudflare D1 provides automatic Time Travel bookmarks without extra cost on its production storage backend (up to 7 days on Workers Free or 30 days on Workers Paid); this is always enabled when supported. The live database backend `version` and current bookmark have not yet been inspected, so Time Travel availability for this particular database is **not yet verified**. The owner-facing JSON export is a tenant business-data portability export, not a complete D1 snapshot: it excludes authentication, OTP, QR/payment secrets and other sensitive records, and it is not point-in-time transactional. It cannot serve as the pre-migration full-database backup or rollback artifact.

The available website database inspection interface is read-only; this audit did not find an approved backup/restore action in the connected website tools. A verified full D1 SQL export and isolated restore drill are therefore **not yet evidenced**. Cloudflare documents `wrangler d1 export <DB_NAME> --remote --output=<FILE>` for full schema/data export; the command should be run by an authorized operator after confirming the real DB name. Cloudflare also documents that an export blocks other database requests, so schedule it appropriately. The detailed steps and destructive rollback warnings are in `D1-BACKUP-AND-ROLLBACK-RUNBOOK.md`. Do not enable R2 or another paid resource for this immediate backup process.

## 4. Local validation

| Check | Result |
|---|---|
| Ordered migrations `0001`–`0038` in in-memory SQLite with foreign keys | Passed in `database-integrity.test.ts` |
| Incremental upgrade from the exact live `0001`–`0002` baseline with representative existing records | Passed; data preserved, historical request backfill verified, all 38 ledger entries recorded |
| Full automated suite | 130 passed, 0 failed, 874 assertions, 28 files |
| TypeScript | Passed |
| UI contract | Passed, 35 files |
| Production build | Passed locally on 2026-12-11; Vite emitted non-fatal Node built-in externalization warnings for TanStack SSR dependencies |
| Full ESLint | Passed after this audit's targeted cleanup of 8 findings (carousel state subscription, mobile media-query subscription, staff initial loading effect, and explicit department test row types) |
| Live SMTP/email delivery | Not tested |
| Razorpay sandbox end-to-end | Not tested |
| Browser E2E / real mobile device | Not tested |
| Live migration application / post-migration smoke test | Not performed |

Local SQLite migration tests do not validate the live D1 database. The local production build does not deploy the app. React cleanup replaces effect-driven initial state updates with derived carousel state and `useSyncExternalStore` for media-query subscription; staff directory initial load is deferred out of the synchronous effect phase. No business workflow or API contract was intentionally changed.

The complete local gate was re-run on 2026-12-11 after source commit `037991e`: 130 tests passed (874 assertions, 28 files), TypeScript passed, UI contract passed (35 files), full ESLint passed, and the production build completed. The build warnings are recorded above and did not fail the build. These results are source-level checks only.

## 5. Required release sequence

1. Confirm the intended production database identity and capture a full independent D1 backup. Record backup timestamp, location, checksum/verification and restore owner.
2. Review every migration `0003`–`0038` in order against the actual live schema and existing data. Resolve any drift before applying anything. Test the exact migration chain and rollback/recovery procedure in an isolated database first.
3. Configure stable `AUTH_SECRET`, verified email provider, API key and sender through hosting secret settings. Verify email delivery using test recipients.
4. Decide and document the out-of-band Super Admin bootstrap identity; do not create a default password or seed a production admin.
5. Configure tenant Razorpay test credentials through the owner settings and complete sandbox checkout, webhook signature/idempotency, refund and settlement reconciliation tests.
6. Verify QR issue/rotate/revoke/expiry after migration `0036`; run two-tenant and role/branch isolation tests against the deployed environment.
7. Run desktop/mobile browser workflows and health checks against the migrated deployment; record the deployed commit and migration ledger.
8. Only after explicit user approval, apply live migrations and deploy in a controlled window. Never assume preview has an isolated D1 database; this repository's Wrangler guidance says preview and production share one D1 database.

## 6. Approval boundary

This audit does **not** authorize live D1 migrations, deployment, secret changes, backup operations that alter production state, paid infrastructure, or community publication. Stop before those actions and obtain explicit approval. A generic request to continue development is not approval for production changes.

## 7. P0 status

- [x] Inspect repository and migration inventory.
- [x] Read live D1 table inventory and migration ledger (read-only).
- [x] Inspect hosting secret-name metadata without reading values.
- [x] Inspect app infrastructure manifest and deployment status.
- [x] Run local migration-backed tests, TypeScript, UI contract and production build.
- [x] Rehearse incremental upgrade from `0001`–`0002` with representative existing data; fix migration `0010` populated-table timestamp backfill defect.
- [x] Record current full-lint findings.
- [ ] Verify live D1 backend version and current Time Travel bookmark.
- [ ] Obtain and verify independent full D1 SQL export and isolated restore procedure.
- [ ] Resolve live schema/migration drift and complete isolated rehearsal.
- [ ] Configure and verify stable `AUTH_SECRET` and transactional email.
- [ ] Bootstrap and verify the intended Super Admin identity after the approved migration chain.
- [ ] Complete Razorpay sandbox and secure QR acceptance.
- [ ] Complete browser/mobile and deployed two-tenant acceptance.
- [ ] Obtain explicit approval before any production migration/deploy.

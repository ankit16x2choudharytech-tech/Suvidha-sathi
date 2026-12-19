# Suvidha Sathi — D1 backup and rollback runbook

**Purpose:** Safe preparation for the pending `0003`–`0038` live D1 migration chain.  
**Status:** Procedure prepared; no backup, restore, migration or production command has been run.

## 1. Important hosting facts

- The app manifest opts into one D1 database. The repository's `wrangler.jsonc` explicitly warns that preview and production share one D1 database; preview is not a safe isolated migration target.
- The live website inspection tool exposes read-only table/schema/SELECT access. It does not expose the database UUID/name, backend version, Time Travel bookmark or a backup/restore operation.
- Before using the commands below, obtain the real D1 database name/UUID and account access from the Cloudflare dashboard/authorized operator. Do not use the Wrangler placeholder name from `app/wrangler.jsonc`.

## 2. Confirm Time Travel support first

For this existing Wrangler-based project, run:

```bash
npx wrangler d1 info <REAL_DATABASE_NAME>
```

Check the returned `version` field:

- `production`: D1 Time Travel is supported. Cloudflare's current documentation says Time Travel is always enabled, creates bookmarks automatically, costs nothing extra, and retains up to 7 days on Workers Free or 30 days on Workers Paid.
- `alpha`: Time Travel is not supported; Cloudflare documents the legacy snapshot-backup path instead. Stop and use the backup process applicable to that backend.

Capture the current bookmark before any schema change:

```bash
npx wrangler d1 time-travel info <REAL_DATABASE_NAME>
```

Save the timestamp, bookmark, database identity and operator in the change record. A bookmark is a recovery point, not an exported off-site copy.

## 3. Create an independent SQL export

Use Wrangler's full remote export command:

```bash
mkdir -p ./secure-backups
npx wrangler d1 export <REAL_DATABASE_NAME> --remote --output=./secure-backups/suvidha-sathi-pre-migration-UTC.sql
```

Then:

1. Confirm the command completed successfully and the file is non-empty.
2. Record its SHA-256 checksum (`sha256sum <file>`).
3. Store a copy in a private, access-controlled location separate from the application repository and deployment workspace. Never commit the dump; it contains production data and personal/business records.
4. Test importing the dump into a separate, empty D1 database or isolated SQLite environment. Verify schema, table counts, key business records and `PRAGMA foreign_key_check` where supported.
5. Do not run the export during a critical traffic period: Cloudflare documents that a running export blocks other database requests.

The tenant JSON export at `/data-recovery` is not a substitute for this SQL export; it intentionally excludes sensitive tables/columns and is not a full database snapshot.

## 4. Pre-migration gates

Do not proceed until all are true:

- [ ] Correct production D1 identity is confirmed.
- [ ] Backend `version` and Time Travel eligibility are recorded.
- [ ] Current bookmark is captured and retained.
- [ ] Full SQL export exists outside the repository and checksum is recorded.
- [ ] SQL export was successfully restored into an isolated database.
- [ ] The exact `0003`–`0038` chain passed the repository's populated-data incremental rehearsal.
- [ ] Migration ledger and schema drift are reconciled.
- [ ] User explicitly approved the live migration and deployment window.

## 5. Rollback decision

If a live migration or deployment causes a schema/data failure:

1. Stop further application changes and record the incident time, affected release and latest known-good bookmark.
2. Determine whether the issue can be repaired forward without data loss. Do not restore automatically.
3. If Time Travel restore is required, obtain explicit authorization from the database owner. Restore is destructive and overwrites the live database in place; in-flight queries/transactions are cancelled.
4. Use the recorded pre-migration bookmark with the documented Wrangler command:

```bash
npx wrangler d1 time-travel restore <REAL_DATABASE_NAME> --bookmark=<PRE_MIGRATION_BOOKMARK>
```

5. Verify the returned previous bookmark and preserve it; Cloudflare documents it as the way to undo the restore if the wrong recovery point was selected.
6. Re-check the migration ledger, schema, tenant counts, order/payment/folio ledgers, foreign keys and critical workflows before reopening traffic.

A restore command is a destructive production operation. This runbook does not authorize running it.

## 6. Current status and limitations

- Live D1 migration ledger was observed with only `0001_init.sql` and `0002_suvidha_sathi.sql` applied; `0003`–`0038` are pending in the repository.
- Backend version, database identifier, Time Travel bookmark and independent SQL export have not yet been obtained or verified.
- No R2 bucket, scheduled backup Worker, extra paid service or new storage resource is required for the immediate Time Travel + manual export preparation.
- This runbook is procedural documentation, not proof that a backup exists.

## 7. Official Cloudflare references

- [D1 Time Travel and backups](https://developers.cloudflare.com/d1/reference/time-travel/)
- [D1 import and export data](https://developers.cloudflare.com/d1/best-practices/import-export-data/)
- [Wrangler D1 commands](https://developers.cloudflare.com/workers/wrangler/commands/d1/)

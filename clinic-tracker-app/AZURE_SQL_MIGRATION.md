# Azure SQL Migration — Assessment & Plan

Date: 2026-12-18
Driver: PCR compliance requirements document (Privacy Act 1988, Health Records Act 2001 (Vic), NDB scheme)
Target: Azure SQL Database, Australia Southeast

## 0. Where this app sits in the compliance picture

Clinic Tracker (tracker.akgmed.org) holds identifiable health data — drug & alcohol test results, patient event records, injury/WR logs — so the same obligations apply as the PCR system. The compliance doc's own caveat applies verbatim here: **moving the database to Azure Australia Southeast resolves data residency only.** Most of the checklist (MFA, audit log tamper-resistance, record locking, retention, breach plan, governance documents) is application/process work unaffected by the database engine.

One nuance worth flagging to whoever reviews it: the AOD dataset sits closer to *employee records* than patient records — but per the doc, the employee-records exemption covers only the employer's own handling, not a vendor/operator like Gillam Medical Consulting. Treat it as health information.

## 1. What a DB move actually buys (mapping to the checklist)

| Checklist item | Azure SQL helps? |
|---|---|
| #14 DB in Australia Southeast, backups+logs in AU | ✅ Directly — that's the whole point |
| #15 Azure tenant confirmed | Prerequisite |
| #11 Tamper-resistant audit log | Partially — Azure SQL auditing + Ledger tables available, but the app must still write the audit rows |
| Encryption at rest / TLS to DB | ✅ TDE on by default, TLS enforced |
| #16 cPanel web tier hardened | ❌ Unchanged — web tier stays the weak point |
| #10 MFA, RBAC, lockout | ❌ App-level work |
| #17–19 Record locking, retention, breach plan | ❌ App/process work |
| Shared-hosting risk note ("dedicated host for multi-org rollout") | ❌ DB move alone doesn't fix this |

**Bottom line:** Azure SQL is a hosting/residency fix. It doesn't reduce the app-level compliance backlog — and on shared cPanel it introduces a real connectivity problem (§4).

## 2. Current state — what's already built

The codebase already anticipated this move:

- `server/db.js` is a **dual-backend abstraction layer**: `DB_TYPE=sqlite|mssql`, env/`db-config.json` config, an `mssql` (tedious) connection pool (max 20), `?` → `@pN` parameter conversion, `OUTPUT INSERTED.*` injected into INSERTs for `lastInsertRowid`, `queryAsync/queryOneAsync/runAsync` exports, `testConnection()`, and a controller-visible `saveDbConfig`.
- `mssql ^10.0.4` already in package.json.
- `server/database/schema-mssql.sql` now covers all 45 post-migration tables plus the 27 application indexes with `IDENTITY`, `NVARCHAR`, `[User]` bracketing, sqlcmd/SSMS usage notes.
- SQLite has WAL, busy_timeout, better-sqlite3 with `node:sqlite` fallback.

## 3. What's missing — the actual work

### 3.1 Query layer port (the big one)

- **Done:** 705 runtime `query()/queryOne()/run()` call sites now use `await queryAsync/queryOneAsync/runAsync`; route handlers and dependent helpers are `async`, chained calls are correctly parenthesized, and an Express 4 wrapper forwards async rejections to error middleware.
- The remaining 51 synchronous calls are inside the SQLite-only startup schema/migration block and are skipped under `DB_TYPE=mssql`. `queryAsync` still falls through to SQLite, so the full Vitest suite remains executable before cutover.

### 3.2 SQL dialect gaps in `index.js`

Static scan of SQL passed to `query/queryOne/run/exec` found **54 incompatible call sites**:

| Pattern | Count | T-SQL equivalent |
|---|---|---|
| `LIMIT n` / `LIMIT ?` / `LIMIT ? OFFSET ?` | 21 | `TOP n` / `OFFSET … FETCH NEXT` |
| `CAST(x AS TEXT)` | 11 | `CAST(x AS NVARCHAR(max))` |
| `INSERT OR IGNORE` | 9 | `IF NOT EXISTS … INSERT` or `MERGE` |
| `date('now'[, modifier])` / `julianday(...)` | 9 | `CAST(GETDATE() AS date)` / `DATEDIFF` |
| `GROUP_CONCAT(...)` | 5 | `STRING_AGG(...)` |
| `strftime(...)` | 4 | `FORMAT()`/`DATEPART()`/`CONVERT` |
| `\|\|` string concat | 2 | `CONCAT(...)` |
| `substr(...)` | 1 | `SUBSTRING(...)` |

These can't be auto-translated safely — same strings run on SQLite today. Options: (a) translate statements so both dialects accept them (subset SQL), (b) per-statement dialect shim in `db.js`, or (c) accept that post-cutover the SQLite path is dev-only and rewrite outright. **(a) is least risky; (c) is cleanest long-term.**

### 3.3 Schema & startup

- `schema-mssql.sql` has been brought up to the live post-migration SQLite shape (45 tables, 27 indexes). It is a **fresh-target schema only**: it uses `IF OBJECT_ID(...) IS NULL`, so it does not alter an existing SQL Server database created from an older script.
- **Done:** startup schema-apply (`exec()`/`ensureColumn`/`getTableColumns`) is skipped under `DB_TYPE=mssql`; Azure SQL schema goes in via `schema-mssql.sql`.
- Startup seeding (Role/User admin creation, clinician→user migration) is now async, but its SQL still needs the §3.2 dialect pass before it will run on T-SQL.

### 3.4 SQLite-only feature paths

The runtime route port exposed several features that still bypass `queryAsync` and use `getRawDb()`/`prepare()`/`transaction()` directly. They will not run under `DB_TYPE=mssql` until ported or explicitly feature-gated:

- `server/importers.js` — AOD and patient workbook imports are SQLite-only.
- `server/reconciliation.js` — live-review staging uses raw SQLite DDL, `BEGIN IMMEDIATE`, `PRAGMA`, prepared statements, and transactions.
- `index.js` backup routes — `createDatabaseBackup()` copies `aod_tracker.db`; under Azure SQL, database backups should become Azure-native and this UI should be disabled/replaced.

### 3.5 Data migration

SQLite → Azure SQL one-time port: export per-table (bcp, Azure Data Studio, or a node script streaming through `mssql` bulk-load), respect FK order, `SET IDENTITY_INSERT ON` per table, then verify row counts + spot-check Unicode. The existing `_recon/` tooling and `reconciliation_staging.db` pipeline is proof this team can do careful data moves; reuse the approach (staging DB → plan → apply with backup).

## 4. The connectivity problem (shared cPanel ↔ Azure)

The compliance doc requires "firewall allows only the web tier's outbound IP". On **Namecheap shared hosting**:

- premium40's outbound IP is shared by other tenants — firewall rule can't isolate this app, and the IP can change without notice.
- Outbound TCP 1433 may not even be open on shared cPanel (common on shared hosting — verify before committing: `nc -zv <server>.database.windows.net 1433` from the host).
- Every query crosses the public internet; ~8k-line app issues many small sync-turned-async queries — latency per request rises (mitigate with the existing pool min:2 + keepalive).

**Three viable architectures:**

| Option | DB | Web tier | Verdict |
|---|---|---|---|
| A. Status quo | SQLite on premium40 | premium40 | Fails residency/#14 |
| B. Hybrid | Azure SQL AU-SE | premium40 | Works *if* 1433 outbound allowed; shared-IP firewall weakness; cheapest change |
| C. Full Azure | Azure SQL AU-SE | Azure App Service AU-SE (same VNet, private endpoint) | Best compliance posture; kills the shared-hosting item too; new infra to run |

**Recommendation: Option C for production, Option B as a stepping stone.** If the app is being moved anyway (the doc suggests it for multi-org rollout), App Service + Azure SQL in one region removes the firewall problem entirely — private endpoint means the DB never touches public internet. Note: App Service's filesystem is ephemeral, so staying on SQLite there isn't clean anyway — the DB port becomes effectively mandatory, which argues for doing the §3 work once rather than half-measures.

## 5. Suggested sequencing

1. **Verify connectivity** — can premium40 reach `*.database.windows.net:1433` at all? Decides B-viability. (5 min on the host)
2. **Validate `schema-mssql.sql` on a real SQL Server/Azure SQL instance** — it now contains the full post-migration table/index set; then add Azure-SQL-specific bits (auditing recommendations, `WITH (LEDGER = ON)` on AuditLog if desired, TDE is automatic).
3. **Async port** — done: runtime call sites use `queryAsync/queryOneAsync/runAsync`; `npm test` (423 tests), `node --test server/tests/reconciliation.node.mjs` (17 tests), and `npm run build` pass.
4. **Dialect pass** — fix `||`/`LIMIT`/`INSERT OR IGNORE`/`strftime`/`CAST AS TEXT` where they appear in SQL strings. Target: statements run on *both* engines until cutover.
5. **Startup split** — done for schema/migrations. Remaining: make startup seeding SQL dialect-clean before a real MSSQL boot.
6. **Provision Azure** — SQL server + db (AU Southeast), TDE on, firewall, least-privilege app login + separate admin login, auditing → Log Analytics (AU region), backups in-region.
7. **Data port dry-run** — copy `aod_tracker.db` backup → Azure via bulk load script; row-count + checksum verify; no production cutover.
8. **Cutover** — `DB_TYPE=mssql` + env creds on the web tier (or App Service), Passenger restart, health check, parallel-run period with SQLite as fallback snapshot.
9. **Post-cutover** — point the live-update installer at the mssql path too (`apply-live-review.py` patches index.js either way, but `server/database/aod_tracker.db` stops being the backup artifact — backups become Azure-native).

## 6. What this does NOT solve (unchanged backlog)

- Web tier on shared hosting (#16) — separate decision, Option C fixes it
- MFA/RBAC/session lockout (#10), tamper-resistant app audit log (#11), record locking/amendments (#17), retention/legal-hold/destruction register (#18), breach plan (#19), governance docs (#1–7) — all application/process work
- Secrets management — `DB_PASSWORD` must live in env/config outside web root (db.js already supports this) and in Azure Key Vault if App Service is used

## 6b. Azure Health Data Services — considered, not required

Raised as a possible component. **Verdict: skip for this migration.** AHDS is a managed **FHIR/DICOM/MedTech** interoperability suite — it standardizes health data for exchange between systems (SMART on FHIR apps, research cohorts, device ingestion). It is not a replacement database, and nothing in the compliance checklist requires FHIR-format interoperability.

It would only become relevant if the scope grows to: My Health Record / healthcare identifier integration (explicitly out of scope in the requirements doc — separate legal review), exposing records to external health systems via standard FHIR APIs, or de-identified research/analytics pipelines. Revisit only if one of those lands; otherwise it's an extra PHI store to secure, audit and pay for (storage + provisioned throughput) with no compliance benefit.

## 7. Open questions

- [ ] Is the Azure tenancy confirmed (the doc mentions unresolved gmr.net.au/unmanaged-tenant questions)? Blocks everything.
- [ ] Which tier of Azure SQL — vCore General Purpose vs serverless? AOD workload is small; a Basic/S0 or serverless DB is plenty (~AUD$5–30/mo).
- [ ] Is premium40 outbound-1433 allowed? (decides B vs C-first)
- [ ] Does the same migration apply to the PCR app, or is that a separate codebase?
- [ ] Production `node:sqlite`/better-sqlite3 currently in use — confirm which driver prod runs (affects the data-port script).

# Reconciliation verification

- Active web application: `clinic-tracker-app/`; production currently uses a flat application layout, so do not merge the repository's folder restructuring into the live deployment.
- Run reconciliation tests: `python -m unittest discover -s _recon -p "test_*.py"` (requires openpyxl).
- `_recon/recon.py` is disabled: its legacy replacement database is not approved for production.
- `_recon/stage_reconciliation.py` requires explicit `--master`, `--aod`, `--patient`, and a new `--output` directory. It creates review-only staging data, never an application database.
- Reconciliation outputs contain sensitive personnel and clinical data. Keep review directories, workbooks, databases, and archives out of Git and public web roots.
- Source Patient Tracker reports 16,384 columns; bound worksheet reads rather than materializing all columns.
- From `clinic-tracker-app/`, verify the live-review backend with `node --test server/tests/reconciliation.node.mjs`; build with `npm run build`, then verify the browser flow with `node --test server/tests/reconciliation-ui.node.mjs`.
- The live-review loader requires Node's `node:sqlite` support. It defaults to a read-only preview; `--apply` requires a fresh private SQLite backup path. `--publish-masters` adds non-conflicting master people, leaving conflicts for live review. `--link-exact` links unambiguous full-name/DOB identities to unique active patients without importing clinical events.
- Production updates use `_recon/build_live_update.py` to package an installer that patches the existing flat server entry point rather than overwriting unrelated server edits. Test installer apply/restore using `_recon/test_live_update.py`.
- Legacy `PatientEvent` and selection tables can contain PersonID/MatchedPersonID columns without foreign-key declarations. Patient merges must handle those references explicitly.
- Production `python3` is Python 3.6 and lacks sqlite3.Connection.backup, pathlib.Path.is_relative_to, and subprocess text/capture_output options. Prefer standalone Node 26 scripts with node:sqlite backup for database updates.
- December directory update tests: `node --test _recon/test_december_directory.node.mjs _recon/test_new_people.node.mjs`. Preview uses an explicitly named fresh private database copy; only `--apply` writes the target, after backing it up.
- December evacuation EmployeeID values can conflict or repeat across different names. Do not equate them to August Oracle IDs or use unverified values as unique identifiers. Preserve out-of-workgroup rows as excluded evidence.

# Multi-instance deployments

- The app is instance-agnostic: all state lives under per-instance paths. To run a second instance, deploy a separate app directory (or Passenger app) and set a distinct `PORT`, `DB_PATH`, and `JWT_SECRET`. Every other path defaults under the app directory, so instances do not collide.
- Optional per-instance overrides: `DB_PATH` (SQLite file), `UPLOAD_DIR` (test documents, SDS, document library), `BACKUP_DIR` (DB backups), `LOG_DIR` (rotated logs), `PORT`/`HOST`, `SERVE_FRONTEND`/`DIST_PATH`, `JWT_SECRET`, `ADMIN_PASSWORD`, `SECURE_LOGIN`.
- Shared-codebase mode (PM2/systemd): one checkout can serve multiple instances by pointing each process at different `DB_PATH`, `UPLOAD_DIR`, `BACKUP_DIR`, `LOG_DIR`, and `PORT` envs.
- Databases are plain SQLite files — seed a new instance by copying an empty schema DB or an existing `aod_tracker.db` backup, never by sharing the live file between running instances.

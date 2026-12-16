#!/usr/bin/env node
// Deactivates Person rows that are clearly not people (workgroups, companies,
// placeholders) — e.g. "Perdaman CeresPerdaman" imported from the directory feed.
//
// Usage:
//   Preview on a copy (default, never touches the live DB):
//     node deactivate_nonperson_patients.mjs --database ~/clinic-tracker-data/aod_tracker.db \
//       --preview-copy /tmp/preview.db
//   Apply (requires --backup):
//     node deactivate_nonperson_patients.mjs --database ~/clinic-tracker-data/aod_tracker.db \
//       --backup ~/backup.db --apply
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : null; };
const has = (name) => args.includes(`--${name}`);

const dbPath = flag('database');
const apply = has('apply');
const backup = flag('backup');
const previewCopy = flag('preview-copy');

if (!dbPath) { console.error('--database is required'); process.exit(1); }
if (apply && !backup) { console.error('--apply requires --backup <path>'); process.exit(1); }

const norm = (v) => String(v ?? '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const NON_PERSON_PATTERN = /\b(pty|ltd|limited|scjv|site notices|workgroup)\b/;
const NON_PERSON_EXACT = new Set(['pending', 'run test', 'dna', 'unknown', 'tbc']);
const isNonPersonName = (v) => {
  const n = norm(v);
  if (!n || n === '0') return true;
  return NON_PERSON_PATTERN.test(n) || n.startsWith('perdaman ceres') || NON_PERSON_EXACT.has(n);
};

let target = dbPath;
if (!apply) {
  if (!previewCopy) { console.error('preview mode requires --preview-copy <path>'); process.exit(1); }
  // Copy main db + wal/shm so preview sees committed-but-uncheckpointed rows
  copyFileSync(dbPath, previewCopy);
  for (const suffix of ['-wal', '-shm']) {
    if (existsSync(dbPath + suffix)) copyFileSync(dbPath + suffix, previewCopy + suffix);
  }
  target = previewCopy;
} else {
  copyFileSync(dbPath, backup);
}

const db = new DatabaseSync(target);
const people = db.prepare('SELECT PersonID, FullName, DateOfBirth, IsActive FROM Person WHERE IsActive = 1').all();
const flagged = people.filter(p => isNonPersonName(p.FullName));

// Imported random-selection lists can also carry non-person "employees"
// (e.g. "Perdaman CeresPerdaman" as EmployeeName) — flag pending entries too.
let flaggedEntries = [];
try {
  flaggedEntries = db.prepare("SELECT EntryID, EmployeeName, Status FROM RandomTestEntry WHERE Status IN ('Pending','Scheduled')").all()
    .filter(e => isNonPersonName(e.EmployeeName));
} catch { /* table may not exist */ }

console.log(JSON.stringify({
  mode: apply ? 'APPLIED' : 'PREVIEW_ON_COPY_ONLY',
  flaggedCount: flagged.length,
  flagged,
  flaggedEntriesCount: flaggedEntries.length,
  flaggedEntries,
}, null, 2));

if (apply && (flagged.length || flaggedEntries.length)) {
  const upd = db.prepare('UPDATE Person SET IsActive = 0 WHERE PersonID = ?');
  const entryCols = new Set(db.prepare('PRAGMA table_info(RandomTestEntry)').all().map(c => c.name));
  const updEntrySql = `UPDATE RandomTestEntry SET Status = 'Cancelled', StatusNote = 'Non-person label removed'` +
    (entryCols.has('StatusUpdatedAt') ? ', StatusUpdatedAt = CURRENT_TIMESTAMP' : '') + ' WHERE EntryID = ?';
  const updEntry = db.prepare(updEntrySql);
  const audit = db.prepare("INSERT INTO AuditLog (UserID, Action, RecordType, RecordID, Description) VALUES (NULL, 'DEACTIVATE', 'Person', ?, ?)");
  const auditEntry = db.prepare("INSERT INTO AuditLog (UserID, Action, RecordType, RecordID, Description) VALUES (NULL, 'CANCEL', 'RandomTestEntry', ?, ?)");
  db.exec('BEGIN');
  try {
    for (const p of flagged) {
      upd.run(p.PersonID);
      audit.run(p.PersonID, `Deactivated non-person label: ${p.FullName}`);
    }
    for (const e of flaggedEntries) {
      updEntry.run(e.EntryID);
      auditEntry.run(e.EntryID, `Cancelled non-person list entry: ${e.EmployeeName}`);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  console.log(`Deactivated ${flagged.length} patient rows, cancelled ${flaggedEntries.length} list entries.`);
}
db.close();

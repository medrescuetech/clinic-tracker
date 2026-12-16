import { DatabaseSync, backup } from 'node:sqlite';
import { existsSync, openSync, closeSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomic, initReconciliation } from './reconciliation.js';
import { createHash } from 'node:crypto';
import XLSX from 'xlsx';

export function loadStaging(db, source, excludedRows = []) {
  initReconciliation(db);
  return atomic(db, () => {
    const counts = {};
    const specs = [
      ['MasterPerson', 'ReconcileMaster', ['MasterKey','FullName','DOB','Workgroup','SourceRow','RawJSON']],
      ['Identity', 'ReconcileIdentity', ['IdentityKey','SourceName','DOB','Queue','MasterKey']],
      ['Candidate', 'ReconcileCandidate', ['IdentityKey','MasterKey','Score','Reason']],
      ['SourceRow', 'ReconcileSource', ['SourceKey','Source','Sheet','RowNumber','Disposition','Reason','IdentityKey','RawJSON']],
    ];
    for (const [from, to, columns] of specs) {
      const sql = from === 'Identity' ? 'SELECT IdentityKey,SourceName,DOB,Decision AS Queue,MasterKey FROM Identity' : `SELECT ${columns.join(',')} FROM ${from}`;
      const statement = db.prepare(`INSERT OR IGNORE INTO ${to}(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`);
      let added = 0;
      for (const row of source.prepare(sql).all()) {
        if (from === 'MasterPerson') {
          const raw = JSON.parse(row.RawJSON);
          if (!['45819 project traveler','45826 perdaman ceres','temp workgroup'].includes(String(row.Workgroup).trim().toLowerCase()) || (raw.CeasedOn !== null && raw.CeasedOn !== undefined && String(raw.CeasedOn).trim() !== '')) throw new Error('Master row violates the workgroup/cease-date filter');
        }
        if (from === 'MasterPerson') {
          const existing = db.prepare('SELECT RawJSON FROM ReconcileMaster WHERE MasterKey=?').get(row.MasterKey);
          if (existing && existing.RawJSON !== row.RawJSON) throw new Error('A previously loaded master row changed; a new reviewed batch is required');
        }
        added += Number(statement.run(...columns.map(c => row[c] ?? null)).changes);
      }
      counts[to] = added;
    }
    counts.excludedMasterRows = 0;
    for (const values of excludedRows) {
      if (values[0] !== 'master') continue;
      const raw = String(values[5] || '{}');
      JSON.parse(raw);
      const key = createHash('sha256').update(JSON.stringify(values)).digest('hex');
      counts.excludedMasterRows += Number(db.prepare('INSERT OR IGNORE INTO ReconcileSource(SourceKey,Source,Sheet,RowNumber,Disposition,Reason,RawJSON) VALUES(?,?,?,?,?,?,?)').run(key, 'MASTER_EXCLUDED', String(values[1]), Number(values[2]), 'EXCLUDED_REVIEW', String(values[4]), raw).changes);
    }
    db.prepare('INSERT INTO ReconcileAudit(Action,Details) VALUES(?,?)').run('LOAD_STAGING', JSON.stringify(counts));
    return counts;
  });
}

export function publishMasters(db) {
  return atomic(db, () => {
    const norm = value => String(value ?? '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const people = new Map();
    for (const person of db.prepare('SELECT PersonID,FullName,DateOfBirth,IsActive FROM Person').all()) {
      const key = norm(person.FullName);
      people.set(key, [...(people.get(key) || []), person]);
    }
    const employers = new Map(db.prepare('SELECT EmployerID,CompanyName FROM Employer').all().map(e => [norm(e.CompanyName), e.EmployerID]));
    const sexes = new Map(db.prepare('SELECT SexID,Name FROM Sex').all().map(s => [norm(s.Name), s.SexID]));
    const masters = db.prepare('SELECT * FROM ReconcileMaster').all();
    const groups = new Map();
    for (const master of masters) {
      const key = `${norm(master.FullName)}|${master.DOB || ''}`;
      groups.set(key, (groups.get(key) || 0) + 1);
    }
    const counts = { created: 0, reused: 0, conflictsLeftForLiveReview: 0 };
    for (const master of masters) {
      const name = norm(master.FullName);
      const matches = people.get(name) || [];
      if (groups.get(`${name}|${master.DOB || ''}`) > 1) { counts.conflictsLeftForLiveReview++; continue; }
      if (matches.length) {
        if (matches.length === 1 && matches[0].IsActive === 1 && master.DOB && matches[0].DateOfBirth === master.DOB) counts.reused++;
        else counts.conflictsLeftForLiveReview++;
        continue;
      }
      const raw = JSON.parse(master.RawJSON);
      let employerId = null;
      if (raw.Employer) {
        const employer = norm(raw.Employer);
        if (!employers.has(employer)) employers.set(employer, Number(db.prepare('INSERT INTO Employer(CompanyName,IsActive) VALUES(?,1)').run(String(raw.Employer)).lastInsertRowid));
        employerId = employers.get(employer);
      }
      const personId = Number(db.prepare('INSERT INTO Person(FullName,DateOfBirth,SexID,EmployerID,EmployeeNumber,Department,Position,Email,Phone,IsActive) VALUES(?,?,?,?,?,?,?,?,?,1)').run(master.FullName, master.DOB, sexes.get(norm(raw.Gender)) ?? null, employerId, raw['Oracle ID'] == null ? null : String(raw['Oracle ID']), master.Workgroup, raw['Project Position'] || raw.Role || null, raw.Email || null, raw.Mobile == null ? null : String(raw.Mobile)).lastInsertRowid);
      people.set(name, [{ PersonID: personId, FullName: master.FullName, DateOfBirth: master.DOB, IsActive: 1 }]);
      db.prepare('INSERT INTO ReconcileAudit(Action,Details) VALUES(?,?)').run('PUBLISH_MASTER', JSON.stringify({ masterKey: master.MasterKey, personId }));
      counts.created++;
    }
    return counts;
  });
}

export function linkExactIdentities(db) {
  return atomic(db, () => {
    const norm = value => String(value ?? '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const people = new Map();
    for (const person of db.prepare('SELECT PersonID,FullName,DateOfBirth FROM Person WHERE IsActive=1').all()) {
      const key = `${norm(person.FullName)}|${person.DateOfBirth || ''}`;
      people.set(key, [...(people.get(key) || []), person.PersonID]);
    }
    let linked = 0;
    for (const row of db.prepare("SELECT i.IdentityKey,i.DOB,m.FullName,m.DOB AS MasterDOB,m.MasterKey FROM ReconcileIdentity i JOIN ReconcileMaster m ON m.MasterKey=i.MasterKey WHERE i.Queue='AUTO_EXACT_NAME_DOB' AND i.Status='PENDING'").all()) {
      const matches = people.get(`${norm(row.FullName)}|${row.MasterDOB || ''}`) || [];
      if (!row.DOB || row.DOB !== row.MasterDOB || matches.length !== 1) continue;
      db.prepare("UPDATE ReconcileIdentity SET PersonID=?,Status='RESOLVED',Version=Version+1 WHERE IdentityKey=?").run(matches[0], row.IdentityKey);
      db.prepare('INSERT INTO ReconcileAudit(IdentityKey,Action,Details) VALUES(?,?,?)').run(row.IdentityKey, 'AUTO_EXACT_LINK', JSON.stringify({ personId: matches[0], masterKey: row.MasterKey, reason: 'Unique full-name/DOB master match and unique active application person' }));
      linked++;
    }
    return linked;
  });
}

async function main() {
  const args = process.argv.slice(2);
  const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
  const target = option('--database');
  const input = option('--source');
  const backupPath = option('--backup');
  if (!target || !input || !existsSync(target) || !existsSync(input) || resolve(target) === resolve(input)) throw new Error('Provide distinct existing --database and --source paths');
  const source = new DatabaseSync(input, { readOnly: true });
  let db;
  try {
    if (source.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' || source.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Staging integrity check failed');
    if (!args.includes('--apply')) {
      console.log(JSON.stringify({ mode: 'DRY_RUN', masters: source.prepare('SELECT COUNT(*) AS n FROM MasterPerson').get().n, identities: source.prepare('SELECT COUNT(*) AS n FROM Identity').get().n, sourceRows: source.prepare('SELECT COUNT(*) AS n FROM SourceRow').get().n, message: 'No database changes. Add --apply and a new private --backup path to load review queues.' }, null, 2));
      return;
    }
    if (!backupPath || existsSync(backupPath)) throw new Error('--apply requires a new, non-existing --backup file');
    db = new DatabaseSync(target);
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='Person'").get()) throw new Error('Target is not a Clinic Tracker database');
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Target integrity check failed');
    closeSync(openSync(backupPath, 'wx', 0o600));
    await backup(db, backupPath);
    const excludedPath = option('--excluded');
    const excludedBook = excludedPath ? XLSX.readFile(excludedPath) : null;
    const excludedRows = excludedBook ? XLSX.utils.sheet_to_json(excludedBook.Sheets[excludedBook.SheetNames[0]], { header: 1, defval: null }).slice(1) : [];
    const added = loadStaging(db, source, excludedRows);
    const masterPatients = args.includes('--publish-masters') ? publishMasters(db) : null;
    const exactLinks = args.includes('--link-exact') ? linkExactIdentities(db) : null;
    console.log(JSON.stringify({ mode: 'STAGING_LOADED_NO_CLINICAL_HISTORY_REPLACED', added, masterPatients, exactLinks }, null, 2));
  } finally { source.close(); db?.close(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { console.error(error.message); process.exitCode = 1; });

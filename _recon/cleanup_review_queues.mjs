import { DatabaseSync, backup } from 'node:sqlite';
import { openSync, closeSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const norm = value => String(value ?? '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function cleanupQueues(db, { decideIdentity, decideEvent }) {
  const counts = { exactRelinked: 0, exactPublished: 0, exactFilled: 0, exactPublishHeld: 0, possibleSameNameDOB: 0, eventsImported: 0, eventsHeldConflict: 0, eventsHeldOther: 0 };
  // Pass 1: pending identities that now have a unique active person with identical name+DOB
  const people = db.prepare('SELECT PersonID,FullName,DateOfBirth,IsActive FROM Person WHERE IsActive=1').all();
  const byNameDob = new Map();
  for (const p of people) {
    const key = `${norm(p.FullName)}|${p.DateOfBirth || ''}`;
    byNameDob.set(key, [...(byNameDob.get(key) || []), p.PersonID]);
  }
  const masterByKey = new Map(db.prepare('SELECT MasterKey,FullName,DOB FROM ReconcileMaster').all().map(m => [m.MasterKey, m]));
  for (const i of db.prepare("SELECT * FROM ReconcileIdentity WHERE Status='PENDING' AND DOB IS NOT NULL").all()) {
    const personMatches = byNameDob.get(`${norm(i.SourceName)}|${i.DOB}`) || [];
    const masterMatch = i.MasterKey && masterByKey.get(i.MasterKey);
    if (personMatches.length === 1 && (!masterMatch || !masterMatch.DOB || masterMatch.DOB === i.DOB)) {
      db.prepare("UPDATE ReconcileIdentity SET PersonID=?,Status='RESOLVED',Version=Version+1 WHERE IdentityKey=? AND Version=?").run(personMatches[0], i.IdentityKey, i.Version);
      db.prepare('INSERT INTO ReconcileAudit(IdentityKey,Action,Details) VALUES(?,?,?)').run(i.IdentityKey, 'CLEANUP_EXACT_NAME_DOB', JSON.stringify({ personId: personMatches[0], reason: 'Unique active patient with identical normalised name and DOB' }));
      counts.exactRelinked++;
    }
  }
  // Pass 1b: exact-queue identities whose authoritative person was never created
  for (const i of db.prepare("SELECT * FROM ReconcileIdentity WHERE Status='PENDING' AND Queue='AUTO_EXACT_NAME_DOB' AND MasterKey IS NOT NULL").all()) {
    try {
      decideIdentity(db, i.IdentityKey, { version: i.Version, action: 'LINK_MASTER', masterKey: i.MasterKey, note: 'Cleanup: publish authoritative person for the exact name+DOB match' }, null);
      counts.exactPublished++;
      continue;
    } catch { /* fall through to the DOB fill-in attempt */ }
    const master = i.MasterKey && masterByKey.get(i.MasterKey);
    const sameName = master ? people.filter(p => norm(p.FullName) === norm(master.FullName)) : [];
    if (master?.DOB && sameName.length === 1 && sameName[0].IsActive === 1 && !sameName[0].DateOfBirth) {
      const fresh = db.prepare('SELECT Version FROM ReconcileIdentity WHERE IdentityKey=?').get(i.IdentityKey);
      try {
        decideIdentity(db, i.IdentityKey, { version: fresh.Version, action: 'LINK_MASTER', masterKey: i.MasterKey, existingPersonId: sameName[0].PersonID, note: 'Cleanup: fill authoritative name and DOB onto the existing same-name patient with no recorded DOB' }, null);
        counts.exactFilled++;
        continue;
      } catch { /* leave pending */ }
    }
    counts.exactPublishHeld++;
  }
  // Pass 2: REVIEW_MATCH rows whose own DOB pins exactly one same-name master
  for (const i of db.prepare("SELECT * FROM ReconcileIdentity WHERE Status='PENDING' AND Queue='REVIEW_MATCH' AND DOB IS NOT NULL").all()) {
    const candidates = db.prepare('SELECT c.MasterKey,m.FullName,m.DOB FROM ReconcileCandidate c JOIN ReconcileMaster m ON m.MasterKey=c.MasterKey WHERE c.IdentityKey=?').all(i.IdentityKey);
    const exact = candidates.filter(c => norm(c.FullName) === norm(i.SourceName) && c.DOB === i.DOB);
    if (exact.length !== 1) continue;
    try {
      decideIdentity(db, i.IdentityKey, { version: i.Version, action: 'LINK_MASTER', masterKey: exact[0].MasterKey, note: 'Cleanup: identical name and DOB uniquely identifies this authoritative person' }, null);
      counts.possibleSameNameDOB++;
    } catch { /* leave pending — conflict recorded by manual review */ }
  }
  // Pass 3: push staged events for resolved identities; conflicts stay pending
  for (const row of db.prepare("SELECT s.SourceKey,s.Version FROM ReconcileSource s JOIN ReconcileIdentity i ON i.IdentityKey=s.IdentityKey WHERE s.Status='PENDING' AND s.Disposition='STAGED' AND s.Source IN ('AOD','PATIENT') AND i.Status='RESOLVED'").all()) {
    try {
      decideEvent(db, row.SourceKey, { version: row.Version, action: 'IMPORT', note: 'Bulk import after identity resolution' }, null);
      counts.eventsImported++;
    } catch (e) {
      if (e.status === 409) counts.eventsHeldConflict++; else counts.eventsHeldOther++;
    }
  }
  const remaining = {
    possibleQueue: db.prepare("SELECT COUNT(*) AS n FROM ReconcileIdentity WHERE Queue='REVIEW_MATCH' AND Status='PENDING'").get().n,
    newQueue: db.prepare("SELECT COUNT(*) AS n FROM ReconcileIdentity WHERE Queue='REVIEW_NEW' AND Status='PENDING'").get().n,
    exactQueue: db.prepare("SELECT COUNT(*) AS n FROM ReconcileIdentity WHERE Queue='AUTO_EXACT_NAME_DOB' AND Status='PENDING'").get().n,
    pendingEvents: db.prepare("SELECT COUNT(*) AS n FROM ReconcileSource WHERE Status='PENDING' AND Disposition='STAGED'").get().n
  };
  const reasons = { noCandidate: 0, masterHasNoDOB: 0, nameMatchesButDOBConflicts: 0, nameVariantOnly: 0 };
  for (const i of db.prepare("SELECT IdentityKey,SourceName,DOB FROM ReconcileIdentity WHERE Queue='REVIEW_MATCH' AND Status='PENDING'").all()) {
    const c = db.prepare('SELECT m.FullName,m.DOB FROM ReconcileCandidate c JOIN ReconcileMaster m ON m.MasterKey=c.MasterKey WHERE c.IdentityKey=?').all(i.IdentityKey);
    if (!c.length) reasons.noCandidate++;
    else if (c.every(m => !m.DOB)) reasons.masterHasNoDOB++;
    else if (c.some(m => norm(m.FullName) === norm(i.SourceName))) reasons.nameMatchesButDOBConflicts++;
    else reasons.nameVariantOnly++;
  }
  remaining.possibleByReason = reasons;
  return { counts, remaining };
}

async function main() {
  const args = process.argv.slice(2);
  const option = name => args[args.indexOf(name) + 1];
  if (!args.includes('--database')) throw new Error('Provide --database');
  const serverDir = option('--server-dir') || join(process.env.HOME || '', 'clinic-tracker');
  const mod = await import(pathToFileURL(resolve(join(serverDir, 'server', 'reconciliation.js'))).href);
  const apply = args.includes('--apply');
  const source = new DatabaseSync(option('--database'), { readOnly: true });
  let db;
  try {
    if (source.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('Database integrity check failed');
    if (apply) {
      if (!args.includes('--backup')) throw new Error('--apply requires a fresh --backup filename');
      closeSync(openSync(option('--backup'), 'wx', 0o600));
      await backup(source, option('--backup'));
      const saved = new DatabaseSync(option('--backup'), { readOnly: true });
      try { if (saved.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('Backup failed integrity check'); } finally { saved.close(); }
      db = new DatabaseSync(option('--database'));
    } else {
      if (!args.includes('--preview-copy')) throw new Error('Preview requires --preview-copy with a new private filename');
      closeSync(openSync(option('--preview-copy'), 'wx', 0o600));
      await backup(source, option('--preview-copy'));
      db = new DatabaseSync(option('--preview-copy'));
    }
    db.exec('PRAGMA busy_timeout=15000; PRAGMA foreign_keys=ON;');
    const result = cleanupQueues(db, mod);
    console.log(JSON.stringify({ mode: apply ? 'APPLIED' : 'PREVIEW_ON_COPY_ONLY', ...result }, null, 2));
  } finally { source.close(); db?.close(); }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) main().catch(e => { console.error(e.message); process.exitCode = 1; });

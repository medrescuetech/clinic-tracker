import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { initReconciliation, decideIdentity, decideEvent } from '../clinic-tracker-app/server/reconciliation.js';
import { cleanupQueues } from './cleanup_review_queues.mjs';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../clinic-tracker-app/server/database/schema.sql', import.meta.url), 'utf8'));
  // Mirror production: the live DB carries the legacy PatientEvent import shape (with PatientName), not the canonical schema
  db.exec('DROP TABLE PatientEvent; CREATE TABLE PatientEvent(EventID INTEGER PRIMARY KEY,EventDate TEXT NOT NULL,EventTime TEXT,PersonID INTEGER,PatientName TEXT,Workgroup TEXT,WrNwr TEXT,BodyLocation TEXT,InjuryType TEXT,Classification TEXT,RtwPlan TEXT,DrConsult INTEGER,Referral TEXT,ClinicianID INTEGER,Comment TEXT,EndOfWeekTracker INTEGER,CreatedBy INTEGER)');
  initReconciliation(db);
  return db;
}
const ident = (db, key, name, dob, queue, master = null) =>
  db.prepare('INSERT INTO ReconcileIdentity(IdentityKey,SourceName,DOB,Queue,MasterKey) VALUES(?,?,?,?,?)').run(key, name, dob, queue, master);
const src = (db, key, identity, source = 'AOD', date = '16/12/2026') =>
  db.prepare('INSERT INTO ReconcileSource(SourceKey,Source,Sheet,RowNumber,Disposition,IdentityKey,RawJSON) VALUES(?,?,?,?,?,?,?)').run(key, source, 'S', 1, 'STAGED', identity, JSON.stringify({ Date: date, 'Type of test': 'Random', BAC: 0 }));
const master = (db, key, name, dob) =>
  db.prepare('INSERT INTO ReconcileMaster VALUES(?,?,?,?,?,?)').run(key, name, dob, '45826 Perdaman Ceres', 1, '{}');

test('relinks exact identities blocked earlier and pushes their staged events', () => {
  const db = fixture();
  try {
    master(db, 'm1', 'SMITH, Mary Ann', '1990-01-01');
    ident(db, 'i1', 'SMITH, Mary Ann', '1990-01-01', 'AUTO_EXACT_NAME_DOB', 'm1');
    src(db, 's1', 'i1');
    // No person existed at load time — identity stayed pending. Person created later (e.g. master publish).
    db.prepare('INSERT INTO Person(FullName,DateOfBirth,IsActive) VALUES(?,?,1)').run('SMITH, Mary Ann', '1990-01-01');
    const r = cleanupQueues(db, { decideIdentity, decideEvent });
    assert.equal(r.counts.exactRelinked, 1);
    assert.equal(r.counts.eventsImported, 1);
    assert.equal(db.prepare('SELECT Status FROM ReconcileIdentity').get().Status, 'RESOLVED');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM AODTest').get().n, 1);
  } finally { db.close(); }
});

test('same-name same-DOB candidate resolves; same-name different-DOB stays pending', () => {
  const db = fixture();
  try {
    master(db, 'm1', 'JONES, Alex', '1990-01-01');
    master(db, 'm2', 'JONES, Alex', '1975-05-05');
    ident(db, 'i1', 'JONES, Alex', '1990-01-01', 'REVIEW_MATCH');
    ident(db, 'i2', 'JONES, Alex', '1980-01-01', 'REVIEW_MATCH'); // no master with this DOB
    db.prepare('INSERT INTO ReconcileCandidate VALUES(?,?,?,?)').run('i1', 'm1', 1, 'name match');
    db.prepare('INSERT INTO ReconcileCandidate VALUES(?,?,?,?)').run('i1', 'm2', .9, 'name match');
    db.prepare('INSERT INTO ReconcileCandidate VALUES(?,?,?,?)').run('i2', 'm1', .9, 'name match');
    const r = cleanupQueues(db, { decideIdentity, decideEvent });
    assert.equal(r.counts.possibleSameNameDOB, 1);
    assert.equal(db.prepare("SELECT Status FROM ReconcileIdentity WHERE IdentityKey='i1'").get().Status, 'RESOLVED');
    assert.equal(db.prepare("SELECT Status FROM ReconcileIdentity WHERE IdentityKey='i2'").get().Status, 'PENDING');
    assert.equal(r.remaining.possibleQueue, 1);
    assert.equal(r.remaining.possibleByReason.nameMatchesButDOBConflicts, 1);
  } finally { db.close(); }
});

test('exact-queue identities publish their authoritative person when none exists', () => {
  const db = fixture();
  try {
    master(db, 'm1', 'NAPIER, Anil', '1970-04-01');
    ident(db, 'i1', 'NAPIER, Anil', '1970-04-01', 'AUTO_EXACT_NAME_DOB', 'm1');
    src(db, 's1', 'i1');
    const r = cleanupQueues(db, { decideIdentity, decideEvent });
    assert.equal(r.counts.exactPublished, 1);
    assert.equal(r.counts.eventsImported, 1);
    assert.equal(db.prepare('SELECT Status FROM ReconcileIdentity').get().Status, 'RESOLVED');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM Person WHERE IsActive=1').get().n, 1);
  } finally { db.close(); }
});

test('exact identity fills authoritative DOB onto the only same-name patient', () => {
  const db = fixture();
  try {
    master(db, 'm1', 'PANDYA, Chintankumar', '1994-02-14');
    ident(db, 'i1', 'PANDYA, Chintankumar', '1994-02-14', 'AUTO_EXACT_NAME_DOB', 'm1');
    src(db, 's1', 'i1');
    const pid = Number(db.prepare('INSERT INTO Person(FullName,DateOfBirth,IsActive) VALUES(?,?,1)').run('PANDYA, Chintankumar', null).lastInsertRowid);
    const r = cleanupQueues(db, { decideIdentity, decideEvent });
    assert.equal(r.counts.exactFilled, 1);
    assert.equal(r.counts.exactPublishHeld, 0);
    assert.equal(r.counts.eventsImported, 1);
    assert.equal(db.prepare('SELECT DateOfBirth FROM Person WHERE PersonID=?').get(pid).DateOfBirth, '1994-02-14');
    assert.equal(db.prepare("SELECT Status FROM ReconcileIdentity").get().Status, 'RESOLVED');
  } finally { db.close(); }
});

test('DOB fill-in is refused when multiple same-name patients exist', () => {
  const db = fixture();
  try {
    master(db, 'm1', 'LHOTSKY, Tomas', '1978-06-21');
    ident(db, 'i1', 'LHOTSKY, Tomas', '1978-06-21', 'AUTO_EXACT_NAME_DOB', 'm1');
    // Mirror production: two patients exactly match the master plus one with no DOB
    db.prepare('INSERT INTO Person(FullName,DateOfBirth,IsActive) VALUES(?,?,1)').run('LHOTSKY, Tomas', '1978-06-21');
    db.prepare('INSERT INTO Person(FullName,DateOfBirth,IsActive) VALUES(?,?,1)').run('LHOTSKY Tomas', '1978-06-21');
    db.prepare('INSERT INTO Person(FullName,DateOfBirth,IsActive) VALUES(?,?,1)').run('LHOTSKY, Tomas', null);
    const r = cleanupQueues(db, { decideIdentity, decideEvent });
    assert.equal(r.counts.exactFilled, 0);
    assert.equal(r.counts.exactPublished, 0);
    assert.equal(r.counts.exactPublishHeld, 1);
    assert.equal(db.prepare("SELECT Status FROM ReconcileIdentity").get().Status, 'PENDING');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM Person WHERE DateOfBirth IS NULL").get().n, 1);
  } finally { db.close(); }
});

test('same-day conflict events stay pending for explicit comparison', () => {
  const db = fixture();
  try {
    master(db, 'm1', 'LEE, Sam', '1990-01-01');
    ident(db, 'i1', 'LEE, Sam', '1990-01-01', 'AUTO_EXACT_NAME_DOB', 'm1');
    src(db, 's1', 'i1');
    src(db, 's2', 'i1'); // two same-day source events
    db.prepare('INSERT INTO Person(FullName,DateOfBirth,IsActive) VALUES(?,?,1)').run('LEE, Sam', '1990-01-01');
    const r = cleanupQueues(db, { decideIdentity, decideEvent });
    assert.equal(r.counts.exactRelinked, 1);
    assert.equal(r.counts.eventsImported + r.counts.eventsHeldConflict + r.counts.eventsHeldOther, 2);
    assert.ok(r.counts.eventsHeldConflict + r.counts.eventsHeldOther >= 1);
  } finally { db.close(); }
});

test('cleanup is repeatable without double-importing events', () => {
  const db = fixture();
  try {
    master(db, 'm1', 'PARK, Jo', '1985-03-03');
    ident(db, 'i1', 'PARK, Jo', '1985-03-03', 'AUTO_EXACT_NAME_DOB', 'm1');
    src(db, 's1', 'i1');
    db.prepare('INSERT INTO Person(FullName,DateOfBirth,IsActive) VALUES(?,?,1)').run('PARK, Jo', '1985-03-03');
    cleanupQueues(db, { decideIdentity, decideEvent });
    const again = cleanupQueues(db, { decideIdentity, decideEvent });
    assert.equal(again.counts.exactRelinked, 0);
    assert.equal(again.counts.eventsImported, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM AODTest').get().n, 1);
  } finally { db.close(); }
});

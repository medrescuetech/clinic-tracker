import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import express from 'express';
import { initReconciliation, decideIdentity, decideEvent, reconciliationRouter, sourceDate, resolvePendingForPerson, isNonPersonName } from '../reconciliation.js';
import { loadStaging, publishMasters, linkExactIdentities } from '../reconciliation-load.js';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../database/schema.sql', import.meta.url), 'utf8'));
  db.exec('DROP TABLE PatientEvent; CREATE TABLE PatientEvent(EventID INTEGER PRIMARY KEY,EventDate TEXT NOT NULL,EventTime TEXT,PersonID INTEGER,PatientName TEXT,Workgroup TEXT,WrNwr TEXT,BodyLocation TEXT,InjuryType TEXT,Classification TEXT,RtwPlan TEXT,DrConsult INTEGER,Referral TEXT,ClinicianID INTEGER,Comment TEXT,EndOfWeekTracker INTEGER,CreatedBy INTEGER)');
  initReconciliation(db);
  db.prepare('INSERT INTO ReconcileMaster VALUES(?,?,?,?,?,?)').run('master', 'SMITH, Mary Ann', '1990-01-01', '45826 Perdaman Ceres', 2, JSON.stringify({ Employer: 'Example Employer', CeasedOn: null }));
  db.prepare('INSERT INTO ReconcileIdentity(IdentityKey,SourceName,DOB,Queue,MasterKey) VALUES(?,?,?,?,?)').run('identity', 'SMYTH, Mary', '1990-01-01', 'REVIEW_MATCH', 'master');
  const raw = { Date: '16/12/2026', Time: '09:00:00', Name: 'SMYTH, Mary', DOB: '1990-01-01', 'Type of test': 'Random', BAC: 0, 'Oral result': 'Negative' };
  db.prepare('INSERT INTO ReconcileSource(SourceKey,Source,Sheet,RowNumber,Disposition,IdentityKey,RawJSON) VALUES(?,?,?,?,?,?,?)').run('source', 'AOD', 'AODS', 3, 'STAGED', 'identity', JSON.stringify(raw));
  return db;
}

test('date parsing validates calendar dates and retains valid source dates', () => {
  assert.equal(sourceDate('16/12/2026'), '2026-12-16');
  assert.equal(sourceDate('2026-12-16T00:00:00'), '2026-12-16');
  assert.equal(sourceDate('31/02/2026'), null);
  assert.equal(sourceDate('2026-99-99'), null);
});

test('master linking creates authoritative person, audits, and rejects stale decisions', () => {
  const db = fixture();
  try {
    const result = decideIdentity(db, 'identity', { version: 0, action: 'LINK_MASTER', masterKey: 'master' }, null);
    assert.equal(db.prepare('SELECT FullName FROM Person WHERE PersonID=?').get(result.personId).FullName, 'SMITH, Mary Ann');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM AODTest').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ReconcileAudit').get().n, 1);
    assert.throws(() => decideIdentity(db, 'identity', { version: 0, action: 'NEW' }, null), /changed/);
  } finally { db.close(); }
});

test('non-person masters cannot publish a patient', () => {
  assert.ok(isNonPersonName('Perdaman CeresPerdaman'));
  assert.ok(isNonPersonName('Perdaman CeresSaipem SCJV Project Ceres'));
  assert.ok(isNonPersonName('SCJV, Site Notices'));
  assert.ok(isNonPersonName('TEMP WORKGROUP'));
  assert.ok(!isNonPersonName('CACERES, Bryan'));
  assert.ok(!isNonPersonName('SMITH, Mary Ann'));
  const db = fixture();
  try {
    db.prepare('INSERT INTO ReconcileMaster VALUES(?,?,?,?,?,?)').run('corp', 'Perdaman CeresPerdaman', null, 'TEMP WORKGROUP', 5, '{}');
    db.prepare('INSERT INTO ReconcileIdentity(IdentityKey,SourceName,DOB,Queue,MasterKey) VALUES(?,?,?,?,?)').run('corp-id', 'Perdaman CeresPerdaman', null, 'REVIEW_MATCH', 'corp');
    assert.throws(() => decideIdentity(db, 'corp-id', { version: 0, action: 'LINK_MASTER', masterKey: 'corp' }, null), /not a person/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM Person').get().n, 0);
  } finally { db.close(); }
});

test('events require resolved person, preserve zero BAC and prevent double import', () => {
  const db = fixture();
  try {
    assert.throws(() => decideEvent(db, 'source', { version: 0, action: 'IMPORT' }, null), /Resolve/);
    decideIdentity(db, 'identity', { version: 0, action: 'LINK_MASTER', masterKey: 'master' }, null);
    const result = decideEvent(db, 'source', { version: 0, action: 'IMPORT' }, null);
    const event = db.prepare('SELECT * FROM AODTest WHERE TestID=?').get(result.recordId);
    assert.equal(event.BACInitialValue, 0);
    assert.equal(event.BACUndertaken, 1);
    assert.equal(event.FinalDrugOutcome, null);
    assert.equal(event.TestStatus, 'Review Required');
    assert.throws(() => decideEvent(db, 'source', { version: 0, action: 'IMPORT' }, null), /already processed/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM AODTest').get().n, 1);
  } finally { db.close(); }
});

test('same day history requires explicit comparison or duplicate decision', () => {
  const db = fixture();
  try {
    decideIdentity(db, 'identity', { version: 0, action: 'LINK_MASTER', masterKey: 'master' }, null);
    const result = decideEvent(db, 'source', { version: 0, action: 'IMPORT' }, null);
    db.exec("INSERT INTO ReconcileSource(SourceKey,Source,Sheet,RowNumber,Disposition,IdentityKey,RawJSON) SELECT 'second',Source,Sheet,4,Disposition,IdentityKey,RawJSON FROM ReconcileSource WHERE SourceKey='source'");
    assert.throws(() => decideEvent(db, 'second', { version: 0, action: 'IMPORT' }, null), /Same-day/);
    assert.equal(db.prepare("SELECT Status FROM ReconcileSource WHERE SourceKey='second'").get().Status, 'PENDING');
    decideEvent(db, 'second', { version: 0, action: 'DUPLICATE', recordId: result.recordId }, null);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM AODTest').get().n, 1);
  } finally { db.close(); }
});

test('failed event mapping rolls back and leaves raw source untouched', () => {
  const db = fixture();
  try {
    decideIdentity(db, 'identity', { version: 0, action: 'NEW' }, null);
    const raw = db.prepare("SELECT RawJSON FROM ReconcileSource WHERE SourceKey='source'").get().RawJSON;
    db.prepare("UPDATE ReconcileSource SET RawJSON=? WHERE SourceKey='source'").run(JSON.stringify({ Date: '16/12/2026', 'Type of test': 'Unrecognized' }));
    assert.throws(() => decideEvent(db, 'source', { version: 0, action: 'IMPORT' }, null), /Unknown test type/);
    assert.equal(db.prepare("SELECT Version FROM ReconcileSource WHERE SourceKey='source'").get().Version, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM AODTest').get().n, 0);
    assert.ok(raw.includes('SMYTH'));
  } finally { db.close(); }
});

test('staging load is repeatable and preserves application accounts and history', () => {
  const db = fixture();
  const source = new DatabaseSync(':memory:');
  try {
    source.exec(`CREATE TABLE MasterPerson AS SELECT '' AS MasterKey,'' AS FullName,NULL AS DOB,'' AS Workgroup,0 AS SourceRow,'' AS RawJSON WHERE 0;
      CREATE TABLE Identity(IdentityKey TEXT,SourceName TEXT,DOB TEXT,Decision TEXT,MasterKey TEXT);
      CREATE TABLE Candidate(IdentityKey TEXT,MasterKey TEXT,Score REAL,Reason TEXT);
      CREATE TABLE SourceRow(SourceKey TEXT,Source TEXT,Sheet TEXT,RowNumber INTEGER,Disposition TEXT,Reason TEXT,IdentityKey TEXT,RawJSON TEXT);`);
    source.prepare('INSERT INTO MasterPerson VALUES(?,?,?,?,?,?)').run('new-master','TESTER, Sam',null,'TEMP WORKGROUP',3,'{"CeasedOn":null}');
    assert.equal(loadStaging(db, source).ReconcileMaster, 1);
    assert.equal(loadStaging(db, source).ReconcileMaster, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM Person').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ReconcileSource').get().n, 1);
    source.prepare('INSERT INTO MasterPerson VALUES(?,?,?,?,?,?)').run('bad','BAD, Row',null,'OTHER',4,'{}');
    assert.throws(() => loadStaging(db, source), /filter/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ReconcileMaster').get().n, 2);
  } finally { db.close(); source.close(); }
});

test('patient history keeps authoritative display name, original raw data, and clinical fields', () => {
  const db = fixture();
  try {
    const raw = { Date: '16/12/26', Time: '10:00:00', 'PATIENT NAME': 'SMYTH, Mary', WORKGROUP: 'Example workgroup', 'WR/NWR': 'WR', 'BODY LOCATION': 'Hand', 'INJURY TYPE': 'Cut', CLASSIFICATION: 'First Aid', 'RTW PLAN': 'Normal duties', 'DR CONSULT?': 'Yes', Referral: 'GP', CLINICIAN: 'Example Clinician', Comment: 'Original note' };
    db.prepare("UPDATE ReconcileSource SET Source='PATIENT',RawJSON=? WHERE SourceKey='source'").run(JSON.stringify(raw));
    decideIdentity(db, 'identity', { version: 0, action: 'LINK_MASTER', masterKey: 'master' }, null);
    decideEvent(db, 'source', { version: 0, action: 'IMPORT' }, null);
    const event = db.prepare('SELECT * FROM PatientEvent').get();
    assert.equal(event.PatientName, 'SMITH, Mary Ann');
    assert.equal(event.Comment, 'Original note');
    assert.equal(event.BodyLocation, 'Hand');
    assert.equal(event.DrConsult, 1);
    assert.equal(db.prepare("SELECT RawJSON FROM ReconcileSource WHERE SourceKey='source'").get().RawJSON, JSON.stringify(raw));
  } finally { db.close(); }
});

test('DNA rows retain attendance without inventing a zero BAC test', () => {
  const db = fixture();
  try {
    db.prepare("UPDATE ReconcileSource SET RawJSON=? WHERE SourceKey='source'").run(JSON.stringify({ Date: '16/12/2026', 'Type of test': 'Did Not Attend', BAC: 0 }));
    decideIdentity(db, 'identity', { version: 0, action: 'LINK_MASTER', masterKey: 'master' }, null);
    decideEvent(db, 'source', { version: 0, action: 'IMPORT' }, null);
    assert.equal(db.prepare('SELECT BACInitialValue,BACUndertaken FROM AODTest').get().BACInitialValue, null);
    assert.equal(db.prepare('SELECT BACUndertaken FROM AODTest').get().BACUndertaken, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM AttendanceRecord').get().n, 1);
  } finally { db.close(); }
});

test('reviewer can explicitly create a distinct same-name person with a reason', () => {
  const db = fixture();
  try {
    db.prepare('INSERT INTO Person(FullName,DateOfBirth) VALUES(?,?)').run('SMYTH, Mary', '1980-01-01');
    assert.throws(() => decideIdentity(db, 'identity', { version: 0, action: 'NEW' }, null), /name already exists/);
    decideIdentity(db, 'identity', { version: 0, action: 'NEW', confirmDistinct: true, note: 'Confirmed different individual and DOB' }, null);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM Person').get().n, 2);
  } finally { db.close(); }
});

test('exact identities link once while ambiguous identities and events remain staged', () => {
  const db = fixture();
  try {
    publishMasters(db);
    assert.equal(linkExactIdentities(db), 0);
    db.exec("UPDATE ReconcileIdentity SET Queue='AUTO_EXACT_NAME_DOB',SourceName='SMITH, Mary Ann' WHERE IdentityKey='identity'");
    assert.equal(linkExactIdentities(db), 1);
    assert.equal(linkExactIdentities(db), 0);
    assert.equal(db.prepare('SELECT Status FROM ReconcileIdentity').get().Status, 'RESOLVED');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM AODTest').get().n, 0);
  } finally { db.close(); }
});

test('master publication is repeatable and does not overwrite existing identities', () => {
  const db = fixture();
  try {
    assert.equal(publishMasters(db).created, 1);
    assert.equal(publishMasters(db).created, 0);
    assert.equal(publishMasters(db).reused, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM Person').get().n, 1);
  } finally { db.close(); }
});

test('confirmed merge moves history atomically and retains original details in audit', () => {
  const db = fixture();
  try {
    const target = Number(db.prepare('INSERT INTO Person(FullName,DateOfBirth) VALUES(?,?)').run('SMITH, Mary Ann', '1990-01-01').lastInsertRowid);
    const source = Number(db.prepare('INSERT INTO Person(FullName,DateOfBirth) VALUES(?,?)').run('SMYTH, Mary', '1990-01-01').lastInsertRowid);
    db.prepare('INSERT INTO PatientEvent(EventDate,PersonID,PatientName) VALUES(?,?,?)').run('2026-12-01', source, 'SMYTH, Mary');
    assert.throws(() => decideIdentity(db, 'identity', { version: 0, action: 'LINK_MASTER', masterKey: 'master', existingPersonId: source }, null), /Explicit confirmation/);
    assert.equal(db.prepare('SELECT PersonID FROM PatientEvent').get().PersonID, source);
    decideIdentity(db, 'identity', { version: 0, action: 'LINK_MASTER', masterKey: 'master', existingPersonId: source, confirmMerge: true }, null);
    assert.equal(db.prepare('SELECT PersonID,PatientName FROM PatientEvent').get().PersonID, target);
    assert.equal(db.prepare('SELECT PatientName FROM PatientEvent').get().PatientName, 'SMITH, Mary Ann');
    assert.equal(db.prepare('SELECT IsActive FROM Person WHERE PersonID=?').get(source).IsActive, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ReconcileAudit WHERE Action='MERGE_EXISTING_PERSON'").get().n, 1);
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  } finally { db.close(); }
});

test('saving a record for a matching name+DOB resolves the pending identity; DOB mismatches stay pending', () => {
  const db = fixture();
  try {
    db.prepare("UPDATE ReconcileIdentity SET Queue='REVIEW_MATCH',SourceName='SMITH, John',DOB='1990-01-01' WHERE IdentityKey='identity'").run();
    db.prepare('INSERT INTO ReconcileIdentity(IdentityKey,SourceName,DOB,Queue) VALUES(?,?,?,?)').run('other', 'SMITH, John', '1985-05-05', 'REVIEW_MATCH');
    const personId = Number(db.prepare('INSERT INTO Person(FullName,DateOfBirth,IsActive) VALUES(?,?,1)').run('SMITH, John', '1990-01-01').lastInsertRowid);
    const result = resolvePendingForPerson(db, personId, null);
    assert.equal(result.resolved, 1);
    assert.equal(db.prepare("SELECT Status FROM ReconcileIdentity WHERE IdentityKey='identity'").get().Status, 'RESOLVED');
    assert.equal(db.prepare("SELECT Status FROM ReconcileIdentity WHERE IdentityKey='other'").get().Status, 'PENDING');
    // Person with no DOB resolves nothing
    const noDob = Number(db.prepare('INSERT INTO Person(FullName,DateOfBirth,IsActive) VALUES(?,?,1)').run('SMITH, John', null).lastInsertRowid);
    assert.equal(resolvePendingForPerson(db, noDob, null).resolved, 0);
    assert.equal(db.prepare("SELECT Status FROM ReconcileIdentity WHERE IdentityKey='other'").get().Status, 'PENDING');
  } finally { db.close(); }
});

test('person-match categorizes pending identities for the patient entry banner', async () => {
  const db = fixture();
  const app = express();
  app.use(express.json());
  app.use('/review', reconciliationRouter(db, (req, res, next) => { req.user = { userId: null }; next(); }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/review`;
  try {
    db.prepare("UPDATE ReconcileIdentity SET SourceName='SMITH, Mary Ann',DOB='1990-01-01' WHERE IdentityKey='identity'").run();
    db.prepare('INSERT INTO ReconcileIdentity(IdentityKey,SourceName,DOB,Queue) VALUES(?,?,?,?)').run('variant', 'SMITH, Margaret', null, 'REVIEW_MATCH');
    db.prepare('INSERT INTO ReconcileIdentity(IdentityKey,SourceName,DOB,Queue) VALUES(?,?,?,?)').run('other-surname', 'JONES, Bob', '1990-01-01', 'REVIEW_MATCH');
    const response = await fetch(`${base}/person-match?name=${encodeURIComponent('SMITH, Mary Ann')}&dob=1990-01-01`);
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.deepEqual(data.exact.map(i => i.IdentityKey), ['identity']);
    assert.equal(data.exact[0].Events, 1);
    assert.deepEqual(data.variant.map(i => i.IdentityKey), ['variant']);
    assert.deepEqual(data.sameDOB.map(i => i.IdentityKey), ['other-surname']);
    const empty = await (await fetch(`${base}/person-match?name=`)).json();
    assert.deepEqual(empty, { exact: [], sameName: [], sameDOB: [], variant: [] });
  } finally { await new Promise(resolve => server.close(resolve)); db.close(); }
});

test('queue listing labels and filters pending identities by reason', async () => {
  const db = fixture();
  const app = express();
  app.use(express.json());
  app.use('/review', reconciliationRouter(db, (req, res, next) => { req.user = { userId: null }; next(); }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/review`;
  try {
    // fixture identity 'SMYTH, Mary' with candidate 'SMITH, Mary Ann' (same DOB, different spelling) -> name-variant
    db.prepare('INSERT INTO ReconcileCandidate(IdentityKey,MasterKey,Score,Reason) VALUES(?,?,?,?)').run('identity', 'master', 0.8, 'name variant');
    db.prepare('INSERT INTO ReconcileIdentity(IdentityKey,SourceName,DOB,Queue) VALUES(?,?,?,?)').run('conflict', 'SMITH, Mary Ann', '1985-05-05', 'REVIEW_MATCH');
    db.prepare('INSERT INTO ReconcileCandidate(IdentityKey,MasterKey,Score,Reason) VALUES(?,?,?,?)').run('conflict', 'master', 0.9, 'same name');
    const allRows = await (await fetch(`${base}/?queue=REVIEW_MATCH`)).json();
    const reasons = Object.fromEntries(allRows.rows.map(r => [r.IdentityKey, r.PendingReason]));
    assert.equal(reasons.identity, 'name-variant');
    assert.equal(reasons.conflict, 'dob-conflict');
    assert.equal(allRows.reasons['name-variant'], 1);
    assert.equal(allRows.reasons['dob-conflict'], 1);
    const filtered = await (await fetch(`${base}/?queue=REVIEW_MATCH&reason=dob-conflict`)).json();
    assert.equal(filtered.total, 1);
    assert.equal(filtered.rows[0].IdentityKey, 'conflict');
  } finally { await new Promise(resolve => server.close(resolve)); db.close(); }
});

test('review routes reject unauthorized requests and show raw history after authorization', async () => {
  const db = fixture();
  const app = express();
  app.use(express.json());
  app.use('/review', reconciliationRouter(db, (req,res,next) => {
    if (req.headers.authorization !== 'test-authorized') return res.status(401).json({ error: 'Unauthorized' });
    req.user = { userId: null }; next();
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/review`;
  try {
    assert.equal((await fetch(base)).status, 401);
    const response = await fetch(`${base}/identity`, { headers: { Authorization: 'test-authorized' } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal((await response.json()).sources.length, 1);
  } finally { await new Promise(resolve => server.close(resolve)); db.close(); }
});

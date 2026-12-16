import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { planNewPeople,applyNewPeople } from './approve_new_people.mjs';

function fixture() {
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE Person(PersonID INTEGER PRIMARY KEY,FullName TEXT,DateOfBirth TEXT,IsActive INTEGER);
  CREATE TABLE ReconcileMaster(FullName TEXT,DOB TEXT);
  CREATE TABLE ReconcileIdentity(IdentityKey TEXT,SourceName TEXT,DOB TEXT,Version INTEGER DEFAULT 0,Queue TEXT DEFAULT 'REVIEW_NEW',Status TEXT DEFAULT 'PENDING',PersonID INTEGER);
  CREATE TABLE ReconcileSource(IdentityKey TEXT,RawJSON TEXT);
  CREATE TABLE ReconcileAudit(IdentityKey TEXT,Action TEXT,Details TEXT);`);
  return db;
}
test('one DOB approved, two DOBs and missing DOBs remain pending, records retained',()=>{
 const db=fixture();
 try {
  const insert=db.prepare('INSERT INTO ReconcileIdentity(IdentityKey,SourceName,DOB) VALUES(?,?,?)');
  insert.run('one','UNIQUE, Alice','1990-01-01');
  insert.run('two','CONFLICT, Bob','1980-01-01');
  insert.run('three','CONFLICT, Bob','1981-01-01');
  insert.run('four','MISSING, David',null);
  db.prepare('INSERT INTO ReconcileSource VALUES(?,?)').run('one',JSON.stringify({DOB:'01/01/1990',Comment:'Keep this record'}));
  const plan=planNewPeople(db);
  assert.equal(plan.counts.eligibleGroups,1);
  assert.equal(plan.counts.conflictingDOB,1);
  assert.equal(plan.counts.missingOrInvalidDOB,1);
  assert.deepEqual(applyNewPeople(db,plan),{created:1,linked:1});
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ReconcileIdentity WHERE Status='PENDING'").get().n,3);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ReconcileSource').get().n,1);
  assert.equal(planNewPeople(db).counts.eligibleGroups,0);
 }finally{db.close();}
});
test('DOB conflict in raw source blocks approval, and any master DOB match stays pending',()=>{
 const db=fixture();
 try {
  db.prepare('INSERT INTO ReconcileIdentity(IdentityKey,SourceName,DOB) VALUES(?,?,?)').run('a','HISTORY, Alice','1990-01-01');
  db.prepare('INSERT INTO ReconcileSource VALUES(?,?)').run('a','{"DOB":"02/01/1990"}');
  assert.equal(planNewPeople(db).counts.conflictingDOB,1);
  db.exec("DELETE FROM ReconcileSource; INSERT INTO ReconcileMaster VALUES('DIFFERENT, Somebody','1990-01-01')");
  assert.equal(planNewPeople(db).counts.possibleMaster,1);
 }finally{db.close();}
});

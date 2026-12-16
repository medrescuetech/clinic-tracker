import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { initReconciliation } from '../clinic-tracker-app/server/reconciliation.js';
import { updateDirectory } from './update_december_directory.mjs';
const hash=v=>createHash('sha256').update(v).digest('hex');
function fixture(){
 const db=new DatabaseSync(':memory:');
 db.exec(readFileSync(new URL('../clinic-tracker-app/server/database/schema.sql',import.meta.url),'utf8'));
 initReconciliation(db);return db;
}
function payload(names){return {version:1,records:names.map((name,i)=>({key:hash(`${hash('file')}:${i+2}`),sha256:hash('file'),filename:'daily.xlsx',sheet:'EvacListReport',row:i+2,snapshot:'2026-12-16',raw:{Name:name,Workgroup:'45826 Perdaman Ceres',Organisation:'Employer Example',EmployeeID:null}}))};}
function identity(db,key,name,dob,queue='REVIEW_NEW',version=0){db.prepare('INSERT INTO ReconcileIdentity(IdentityKey,SourceName,DOB,Queue,Version) VALUES(?,?,?,?,?)').run(key,name,dob,queue,version);}

test('directory adds no-DOB masters and evidence without clearing existing DOB or importing events',()=>{
 const db=fixture();try{
 db.prepare('INSERT INTO ReconcileMaster VALUES(?,?,?,?,?,?)').run('old','KNOWN, Alice','1990-01-01','45826 Perdaman Ceres',2,'{}');
 const data=payload(['KNOWN, Alice','NEWCOMER, Bob']);
 let result=updateDirectory(db,data);
 assert.equal(result.evidenceAdded,2);assert.equal(result.directoryMastersAdded,1);
 assert.equal(db.prepare("SELECT DOB FROM ReconcileMaster WHERE MasterKey='old'").get().DOB,'1990-01-01');
 assert.equal(db.prepare("SELECT DOB FROM ReconcileMaster WHERE FullName='NEWCOMER, Bob'").get().DOB,null);
 result=updateDirectory(db,data);assert.equal(result.evidenceAdded,0);assert.equal(result.directoryMastersAdded,0);
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM AODTest').get().n,0);
 }finally{db.close();}
});
test('new directory match requeues TBC new but never auto-links a name-only match',()=>{
 const db=fixture();try{
 identity(db,'i','MATCH, Alice','1990-01-01');
 const result=updateDirectory(db,payload(['MATCH, Alice']));
 assert.equal(result.identitiesRequeued,1);
 assert.equal(db.prepare('SELECT Queue,Status FROM ReconcileIdentity').get().Queue,'REVIEW_MATCH');
 assert.equal(db.prepare('SELECT Status FROM ReconcileIdentity').get().Status,'PENDING');
 }finally{db.close();}
});
test('one DOB new people approved; both conflicting DOBs and manually held identities untouched',()=>{
 const db=fixture();try{
 identity(db,'a','UNIQUE, Alice','1990-01-01');
 identity(db,'b','CONFLICT, Bob','1980-01-01');identity(db,'c','CONFLICT, Bob','1981-01-01');
 identity(db,'held','HELD, Harry','1970-01-01','REVIEW_NEW',1);
 const result=updateDirectory(db,payload([]));assert.equal(result.newPeopleCreated,1);
 for(const key of ['b','c','held'])assert.equal(db.prepare('SELECT Status FROM ReconcileIdentity WHERE IdentityKey=?').get(key).Status,'PENDING');
 assert.equal(updateDirectory(db,payload([])).newPeopleCreated,0);
 }finally{db.close();}
});
test('middle-name approval requires unique DOB and retains source and authoritative identity',()=>{
 const db=fixture();try{
 db.prepare('INSERT INTO ReconcileMaster VALUES(?,?,?,?,?,?)').run('m','SMITH, John Alan','1990-01-01','45826 Perdaman Ceres',2,'{}');
 db.prepare('INSERT INTO Person(FullName,DateOfBirth) VALUES(?,?)').run('SMITH, John Alan','1990-01-01');
 identity(db,'i','SMITH, John','1990-01-01','REVIEW_MATCH');
 const result=updateDirectory(db,payload(['SMITH, John Alan']));assert.equal(result.middleNamesApproved,1);
 assert.equal(db.prepare('SELECT Status FROM ReconcileIdentity').get().Status,'RESOLVED');
 assert.equal(db.prepare('SELECT FullName FROM Person').get().FullName,'SMITH, John Alan');
 }finally{db.close();}
});
test('December conflicting employee IDs quarantine evidence rather than creating a person',()=>{
 const db=fixture();try{
 const data=payload(['DUPLICATE, Person','DUPLICATE, Person']);data.records[0].raw.EmployeeID='A';data.records[1].raw.EmployeeID='B';
 const result=updateDirectory(db,data);assert.equal(result.directoryGroupsHeld,1);
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ReconcileMaster').get().n,0);
 assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ReconcileSource WHERE Source='MASTER_EXCLUDED'").get().n,2);
 }finally{db.close();}
});
test('shared employee IDs across different names are quarantined on the first run',()=>{
 const db=fixture();try{
 const data=payload(['FIRST, Person','SECOND, Person']);data.records.forEach(r=>r.raw.EmployeeID='SHARED');
 const result=updateDirectory(db,data);assert.equal(result.directoryGroupsHeld,2);assert.equal(result.directoryMastersAdded,0);
 assert.equal(updateDirectory(db,data).directoryGroupsHeld,2);
 }finally{db.close();}
});
test('previously resolved and manually held reviews are preserved',()=>{
 const db=fixture();try{
 identity(db,'held','MATCH, Alice','1990-01-01','REVIEW_NEW',1);
 identity(db,'resolved','RESOLVED, Bob','1980-01-01');db.exec("UPDATE ReconcileIdentity SET Status='RESOLVED',Version=2 WHERE IdentityKey='resolved'");
 const before=db.prepare('SELECT * FROM ReconcileIdentity ORDER BY IdentityKey').all();
 updateDirectory(db,payload(['MATCH, Alice','RESOLVED, Bob']));
 assert.deepEqual(db.prepare('SELECT * FROM ReconcileIdentity ORDER BY IdentityKey').all(),before);
 }finally{db.close();}
});
test('failed payload rolls back evidence and all approvals',()=>{
 const db=fixture();try{
 const data=payload(['GOOD, Person','BAD, Workgroup']);data.records[1].key='invalid';
 assert.throws(()=>updateDirectory(db,data),/Invalid/);
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ReconcileMaster').get().n,0);
 }finally{db.close();}
});

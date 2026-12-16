import { DatabaseSync,backup } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { loadStaging,publishMasters,linkExactIdentities } from '../clinic-tracker-app/server/reconciliation-load.js';
import { updateDirectory } from './update_december_directory.mjs';

const [livePath,stagingPath,evidencePath,copyPath]=process.argv.slice(2);
if(!copyPath)throw new Error('Provide live, staging, evidence and disposable copy paths');
const source=new DatabaseSync(livePath,{readOnly:true});
const staging=new DatabaseSync(stagingPath,{readOnly:true});
let db;
try{
 await backup(source,copyPath);db=new DatabaseSync(copyPath);
 loadStaging(db,staging);publishMasters(db);linkExactIdentities(db);
 const before={accounts:db.prepare('SELECT COUNT(*) AS n FROM User').get().n,tests:db.prepare('SELECT COUNT(*) AS n FROM AODTest').get().n,events:db.prepare('SELECT COUNT(*) AS n FROM PatientEvent').get().n};
 const people=db.prepare('SELECT PersonID,DateOfBirth FROM Person').all();
 const result=updateDirectory(db,JSON.parse(readFileSync(evidencePath,'utf8')));
 const after={accounts:db.prepare('SELECT COUNT(*) AS n FROM User').get().n,tests:db.prepare('SELECT COUNT(*) AS n FROM AODTest').get().n,events:db.prepare('SELECT COUNT(*) AS n FROM PatientEvent').get().n};
 assert.deepEqual(after,before);
 for(const person of people)assert.equal(db.prepare('SELECT DateOfBirth FROM Person WHERE PersonID=?').get(person.PersonID).DateOfBirth,person.DateOfBirth);
 assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
 assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
 const repeat=updateDirectory(db,JSON.parse(readFileSync(evidencePath,'utf8')));
 assert.equal(repeat.evidenceAdded,0);assert.equal(repeat.directoryMastersAdded,0);assert.equal(repeat.middleNamesApproved,0);assert.equal(repeat.newPeopleCreated,0);
 console.log(JSON.stringify({mode:'LOCAL_COPY_ONLY',result,repeat,preserved:before,knownDOBsPreserved:people.length},null,2));
}finally{db?.close();staging.close();source.close();}

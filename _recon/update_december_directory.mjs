import { DatabaseSync, backup } from 'node:sqlite';
import { readFileSync,openSync,closeSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { planNewPeople,applyNewPeople } from './approve_new_people.mjs';

const norm=value=>String(value??'').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const present=value=>!['','0','n a','unknown'].includes(norm(value));
const hash=value=>createHash('sha256').update(value).digest('hex');
function parts(value) {
  const p=String(value??'').split(',');
  return p.length===2 && norm(p[0]) && norm(p[1]) ? {surname:norm(p[0]),given:norm(p[1]).split(' ')}:null;
}
function audit(db,key,action,details) {
  db.prepare('INSERT INTO ReconcileAudit(IdentityKey,Action,Details) VALUES(?,?,?)').run(key,action,JSON.stringify(details));
}
function validDate(value) {
  if (!present(value)) return null;
  if (typeof value==='number' && value>20000 && value<80000) return new Date((Math.floor(value)-25569)*86400000).toISOString().slice(0,10);
  const s=String(value),iso=s.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/),local=s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  const y=local?(local[3].length===2?Number(local[3])+(Number(local[3])<=68?2000:1900):local[3]):'';
  const result=iso?`${iso[1]}-${iso[2]}-${iso[3]}`:local?`${y}-${local[2].padStart(2,'0')}-${local[1].padStart(2,'0')}`:'';
  const d=new Date(`${result}T00:00:00Z`);
  return result && Number.isFinite(d.getTime()) && d.toISOString().slice(0,10)===result?result:'INVALID';
}
function nearName(a,b) {
  const x=parts(a),y=parts(b);
  if (!x||!y) return false;
  if (x.surname===y.surname) return true;
  return x.given[0]===y.given[0] && (x.surname.startsWith(y.surname)||y.surname.startsWith(x.surname));
}
export function updateDirectory(db,payload,{approve=true}={}) {
  if (payload.version!==1 || !Array.isArray(payload.records)) throw new Error('Unsupported directory payload');
  const counts={evidenceAdded:0,directoryMastersAdded:0,directoryGroupsHeld:0,identitiesRequeued:0,middleNamesApproved:0,newPeopleCreated:0,newIdentitiesApproved:0};
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS ReconcileDirectoryEvidence(EvidenceKey TEXT PRIMARY KEY,Filename TEXT NOT NULL,FileHash TEXT NOT NULL,Sheet TEXT NOT NULL,SourceRow INTEGER NOT NULL,Snapshot TEXT NOT NULL,Name TEXT NOT NULL,MasterKeys TEXT NOT NULL,RawJSON TEXT NOT NULL);`);
    const masterRows=db.prepare('SELECT * FROM ReconcileMaster').all();
    const byName=new Map(),byId=new Map();
    for (const master of masterRows) {
      const name=norm(master.FullName);
      byName.set(name,[...(byName.get(name)||[]),master]);
      const raw=JSON.parse(master.RawJSON),id=present(raw.EmployeeID)?norm(raw.EmployeeID):'';
      if (id) byId.set(id,[...(byId.get(id)||[]),master]);
    }
    const groups=new Map();
    for (const row of payload.records) {
      if (!row.raw||!/^[a-f0-9]{64}$/.test(row.key)||hash(`${row.sha256}:${row.row}`)!==row.key) throw new Error('Invalid directory evidence row');
      const name=norm(row.raw.Name);
      groups.set(name,[...(groups.get(name)||[]),row]);
    }
    const directoryIds=new Map();
    for (const row of payload.records) if(present(row.raw.EmployeeID)) {
      const key=norm(row.raw.EmployeeID);
      if(!directoryIds.has(key))directoryIds.set(key,new Set());
      directoryIds.get(key).add(norm(row.raw.Name));
    }
    for (const [name,rows] of groups) {
      rows.sort((a,b)=>a.snapshot.localeCompare(b.snapshot)||a.row-b.row);
      const latest=rows.at(-1),p=parts(latest.raw.Name);
      const ids=new Set(rows.filter(r=>present(r.raw.EmployeeID)).map(r=>norm(r.raw.EmployeeID)));
      const mappedIds=[...new Set([...ids].flatMap(id=>(byId.get(id)||[]).map(m=>m.MasterKey)))];
      let matches=byName.get(name)||[];
      const company=/\b(pty|ltd|limited|scjv|workgroup)\b/.test(name)||name.startsWith('perdaman ceres');
      const held=!p||company||rows.some(r=>r.raw.Workgroup!=='45826 Perdaman Ceres')||ids.size>1||[...ids].some(id=>directoryIds.get(id).size>1)||mappedIds.some(key=>!matches.some(m=>m.MasterKey===key));
      if (held) counts.directoryGroupsHeld++;
      if (!held&&!matches.length) {
        const combined={};
        for (const row of rows) for (const [key,value] of Object.entries(row.raw)) if(present(value)) combined[key]=value;
        const key=`evac-${hash(name)}`;
        const raw={...combined,Employer:combined.Organisation||null,GivenName:p.given.join(' '),Surname:latest.raw.Name.split(',')[0].trim(),CeasedOn:null,SourceType:'December evacuation directory',DirectorySources:rows.map(r=>({filename:r.filename,row:r.row,snapshot:r.snapshot})),DOBSource:'Not supplied'};
        db.prepare('INSERT INTO ReconcileMaster(MasterKey,FullName,DOB,Workgroup,SourceRow,RawJSON) VALUES(?,?,NULL,?,?,?)').run(key,latest.raw.Name,'45826 Perdaman Ceres',latest.row,JSON.stringify(raw));
        const master={MasterKey:key,FullName:latest.raw.Name,DOB:null,Workgroup:'45826 Perdaman Ceres',SourceRow:latest.row,RawJSON:JSON.stringify(raw)};
        matches=[master];byName.set(name,matches);masterRows.push(master);counts.directoryMastersAdded++;
      }
      for (const row of rows) {
        counts.evidenceAdded+=Number(db.prepare('INSERT OR IGNORE INTO ReconcileDirectoryEvidence VALUES(?,?,?,?,?,?,?,?,?)').run(row.key,row.filename,row.sha256,row.sheet,row.row,row.snapshot,row.raw.Name||'',JSON.stringify(matches.map(m=>m.MasterKey)),JSON.stringify(row.raw)).changes);
        if (held) db.prepare("INSERT OR IGNORE INTO ReconcileSource(SourceKey,Source,Sheet,RowNumber,Disposition,Reason,RawJSON) VALUES(?,'MASTER_EXCLUDED',?,?, 'EXCLUDED_REVIEW',?,?)").run(`evac-held-${row.key}`,row.sheet,row.row,'December directory identity conflict or non-person; inspect source evidence',JSON.stringify({...row.raw,SourceFile:row.filename,Snapshot:row.snapshot}));
      }
    }
    const bySurname=new Map();
    for(const master of masterRows) {
      const p=parts(master.FullName);
      if(p) bySurname.set(p.surname,[...(bySurname.get(p.surname)||[]),master]);
    }
    const identities=db.prepare('SELECT * FROM ReconcileIdentity').all();
    const sources=new Map();
    for(const row of db.prepare('SELECT IdentityKey,Source,RawJSON FROM ReconcileSource WHERE IdentityKey IS NOT NULL').all()) sources.set(row.IdentityKey,[...(sources.get(row.IdentityKey)||[]),{source:row.Source,raw:JSON.parse(row.RawJSON)}]);
    const familyDOB=new Map();
    for(const i of identities) {
      const p=parts(i.SourceName);if(!p)continue;
      const key=`${p.surname}|${p.given[0]}`,set=familyDOB.get(key)||new Set();
      for(const value of [i.DOB,...(sources.get(i.IdentityKey)||[]).map(r=>r.raw.DOB)]) {const dob=validDate(value);if(dob)set.add(dob);}
      familyDOB.set(key,set);
    }
    for(const i of identities) {
      if(i.Status!=='PENDING'||i.Version!==0)continue;
      const p=parts(i.SourceName);if(!p)continue;
      const candidates=(bySurname.get(p.surname)||[]).filter(m=>nearName(i.SourceName,m.FullName));
      for(const m of candidates) db.prepare('INSERT OR IGNORE INTO ReconcileCandidate VALUES(?,?,?,?)').run(i.IdentityKey,m.MasterKey,norm(i.SourceName)===norm(m.FullName)?1:.8,'Directory/master surname candidate; DOB may be missing; human review unless strict approval criteria pass');
      if(i.Queue==='REVIEW_NEW'&&candidates.length) {
        db.prepare("UPDATE ReconcileIdentity SET Queue='REVIEW_MATCH',Version=Version+1 WHERE IdentityKey=?").run(i.IdentityKey);
        audit(db,i.IdentityKey,'DIRECTORY_REQUEUE',{beforeQueue:i.Queue,candidates:candidates.map(m=>m.MasterKey)});counts.identitiesRequeued++;
      }
      if(!approve||i.Queue!=='REVIEW_MATCH'||p.given.length!==1||!i.DOB)continue;
      const dobs=familyDOB.get(`${p.surname}|${p.given[0]}`);
      if(!dobs||dobs.size!==1||!dobs.has(i.DOB))continue;
      const possible=candidates.filter(m=>parts(m.FullName)?.given[0]===p.given[0]);
      const dated=possible.filter(m=>m.DOB===i.DOB);
      if(dated.length!==1||parts(dated[0].FullName).given.length<2)continue;
      const master=dated[0],raw=JSON.parse(master.RawJSON);
      if(possible.some(m=>m.MasterKey!==master.MasterKey && (norm(m.FullName)!==norm(master.FullName)||m.DOB&&m.DOB!==i.DOB)))continue;
      let conflict=false;
      const employerValues=[raw.Employer,...(groups.get(norm(master.FullName))||[]).map(r=>r.raw.Organisation)].filter(present).map(norm);
      if(new Set(employerValues).size>1)continue;
      for(const {raw:s} of sources.get(i.IdentityKey)||[]) {
        for(const field of ['Company','Employer']) if(present(s[field])&&employerValues.length&&norm(s[field])!==employerValues[0])conflict=true;
        for(const field of ['Sex','Gender']) if(present(s[field])&&present(raw.Gender)&&norm(s[field])!==norm(raw.Gender))conflict=true;
      }
      const people=db.prepare('SELECT PersonID,FullName,DateOfBirth FROM Person WHERE IsActive=1 AND DateOfBirth=?').all(i.DOB).filter(person=>norm(person.FullName)===norm(master.FullName));
      if(conflict||people.length!==1)continue;
      db.prepare("UPDATE ReconcileIdentity SET MasterKey=?,PersonID=?,Status='RESOLVED',Version=Version+1 WHERE IdentityKey=?").run(master.MasterKey,people[0].PersonID,i.IdentityKey);
      audit(db,i.IdentityKey,'APPROVE_MISSING_MIDDLE_NAME',{masterKey:master.MasterKey,personId:people[0].PersonID,reason:'Unique authoritative full name and DOB; middle names omitted in source; December evidence checked; no DOB/employer/sex conflict'});counts.middleNamesApproved++;
    }
    if(approve) {
      const plan=planNewPeople(db);
      const result=applyNewPeople(db,plan,false);
      counts.newPeopleCreated=result.created;counts.newIdentitiesApproved=result.linked;counts.newPeopleHeld=plan.counts;
    }
    audit(db,null,'DECEMBER_DIRECTORY_UPDATE',counts);
    db.exec('COMMIT');return counts;
  }catch(e){db.exec('ROLLBACK');throw e;}
}
async function main() {
  const args=process.argv.slice(2),option=name=>args[args.indexOf(name)+1];
  if(!args.includes('--database')||!args.includes('--evidence'))throw new Error('Provide --database and --evidence');
  const payload=JSON.parse(readFileSync(option('--evidence'),'utf8'));
  const source=new DatabaseSync(option('--database'),{readOnly:true});
  let target;
  try {
    if(source.prepare('PRAGMA integrity_check').get().integrity_check!=='ok'||source.prepare('PRAGMA foreign_key_check').all().length)throw new Error('Database integrity check failed');
    if(args.includes('--apply')) {
      if(!args.includes('--backup'))throw new Error('--apply requires a fresh --backup filename');
      closeSync(openSync(option('--backup'),'wx',0o600));
      await backup(source,option('--backup'));
      const saved=new DatabaseSync(option('--backup'),{readOnly:true});
      try{if(saved.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw new Error('Backup integrity check failed');}finally{saved.close();}
      target=new DatabaseSync(option('--database'));
    }else {
      if(!args.includes('--preview-copy'))throw new Error('Preview requires --preview-copy with a new private filename');
      closeSync(openSync(option('--preview-copy'),'wx',0o600));
      await backup(source,option('--preview-copy'));
      target=new DatabaseSync(option('--preview-copy'));
    }
    target.exec('PRAGMA busy_timeout=15000; PRAGMA foreign_keys=ON;');
    const counts=updateDirectory(target,payload);
    console.log(JSON.stringify({mode:args.includes('--apply')?'APPLIED':'PREVIEW_ON_COPY_ONLY',counts,history:'Existing DOBs, prior manual decisions, accounts, clinical events and source rows preserved; no historical events imported'},null,2));
  }finally{source.close();target?.close();}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)main().catch(e=>{console.error(e.message);process.exitCode=1;});

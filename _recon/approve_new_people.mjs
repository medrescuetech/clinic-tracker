import { DatabaseSync, backup } from 'node:sqlite';
import { openSync, closeSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const norm = value => String(value ?? '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function nameParts(value) {
  const values = String(value || '').split(',');
  if (values.length !== 2) return null;
  const surname = norm(values[0]);
  const given = norm(values[1]);
  return surname && given ? { surname, given, key: `${surname}|${given}` } : null;
}
function date(value) {
  if (typeof value === 'number' && value > 20000 && value < 80000) return new Date((Math.floor(value) - 25569) * 86400000).toISOString().slice(0,10);
  const text = String(value ?? '').trim();
  if (!text || ['0','00:00:00','n/a'].includes(text.toLowerCase())) return null;
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/);
  const local = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  const year = local ? local[3].length === 2 ? Number(local[3]) + (Number(local[3]) <= 68 ? 2000 : 1900) : Number(local[3]) : null;
  const result = iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : local ? `${year}-${local[2].padStart(2,'0')}-${local[1].padStart(2,'0')}` : '';
  const parsed = new Date(`${result}T00:00:00Z`);
  return result && Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,10) === result ? result : 'INVALID';
}
function grams(value) { return new Set(Array.from({length:Math.max(0,value.length-1)},(_,i)=>value.slice(i,i+2))); }
function possibleName(a,b,ag,bg) {
  const max=Math.max(a.length,b.length);
  if (!max || Math.abs(a.length-b.length)>.2*max) return false;
  let overlap=0;
  for (const g of ag) if(bg.has(g)) overlap++;
  if (overlap < Math.max(ag.size,bg.size)-3*Math.floor(.2*max)) return false;
  return 1-distance(a,b)/max>=.8;
}
function distance(a,b) {
  let previous = Array.from({length:b.length+1},(_,i)=>i);
  for (let i=1;i<=a.length;i++) {
    const current = [i];
    for (let j=1;j<=b.length;j++) current[j]=Math.min(current[j-1]+1,previous[j]+1,previous[j-1]+(a[i-1]===b[j-1]?0:1));
    previous=current;
  }
  return previous[b.length];
}
export function planNewPeople(db) {
  const identities = db.prepare('SELECT * FROM ReconcileIdentity').all();
  const groups = new Map();
  for (const identity of identities) {
    const parts = nameParts(identity.SourceName);
    if (!parts) continue;
    if (!groups.has(parts.key)) groups.set(parts.key, { ...parts, identities: [], dobs: new Set(), invalid: false });
    const group = groups.get(parts.key);
    group.identities.push(identity);
    const dob = date(identity.DOB);
    if (dob === 'INVALID') group.invalid=true;
    else if (dob) group.dobs.add(dob);
  }
  const byIdentity = new Map([...groups.values()].flatMap(g=>g.identities.map(i=>[i.IdentityKey,g])));
  for (const row of db.prepare("SELECT IdentityKey,RawJSON FROM ReconcileSource WHERE IdentityKey IS NOT NULL").all()) {
    const group = byIdentity.get(row.IdentityKey);
    if (!group) continue;
    const dob = date(JSON.parse(row.RawJSON).DOB);
    if (dob === 'INVALID') group.invalid=true;
    else if (dob) group.dobs.add(dob);
  }
  const related = new Map();
  for (const group of groups.values()) {
    const key=`${group.surname}|${group.given.split(' ')[0]}`;
    if (!related.has(key)) related.set(key,[]);
    related.get(key).push(group);
  }
  for (const siblings of related.values()) {
    const dobs=new Set(siblings.flatMap(g=>[...g.dobs]));
    if (dobs.size>1) for (const group of siblings) group.dobs=dobs;
  }
  const masters = db.prepare('SELECT FullName,DOB FROM ReconcileMaster').all().map(m=>({...m, parts:nameParts(m.FullName), name:norm(m.FullName), grams:grams(norm(m.FullName))}));
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ReconcileDirectoryEvidence'").get()) {
    for (const row of db.prepare('SELECT DISTINCT Name FROM ReconcileDirectoryEvidence').all()) masters.push({FullName:row.Name,DOB:null,parts:nameParts(row.Name),name:norm(row.Name),grams:grams(norm(row.Name))});
  }
  const people = db.prepare('SELECT PersonID,FullName,DateOfBirth,IsActive FROM Person').all();
  const approved = [];
  const counts = { conflictingDOB:0, missingOrInvalidDOB:0, possibleMaster:0, existingPersonConflict:0, nonPersonLabel:0, eligibleGroups:0, eligibleIdentities:0 };
  for (const group of groups.values()) {
    const pending = group.identities.filter(i=>i.Queue==='REVIEW_NEW' && i.Status==='PENDING');
    if (!pending.length) continue;
    if (/\b(pty|ltd|limited|scjv|workgroup|site notices)\b/.test(norm(pending[0].SourceName)) || norm(pending[0].SourceName).startsWith('perdaman ceres')) {counts.nonPersonLabel++;continue;}
    if (group.dobs.size>1) {counts.conflictingDOB++;continue;}
    if (group.invalid || group.dobs.size!==1) {counts.missingOrInvalidDOB++;continue;}
    const dob = [...group.dobs][0];
    const name = norm(pending[0].SourceName);
    const nameGrams=grams(name);
    const possible = masters.some(m=>{
      if (norm(m.FullName)===name || m.DOB===dob) return true;
      if (!m.parts) return false;
      if (m.parts.surname===group.surname) return true;
      if (m.parts.given.split(' ')[0]===group.given.split(' ')[0] && distance(m.parts.surname,group.surname)<=2) return true;
      return possibleName(name,m.name,nameGrams,m.grams);
    });
    if (possible) {counts.possibleMaster++;continue;}
    const existing = people.filter(p=>{
      const parts=nameParts(p.FullName);
      return parts && (parts.key===group.key || (parts.surname===group.surname && parts.given.split(' ')[0]===group.given.split(' ')[0]));
    });
    if (existing.length || related.get(`${group.surname}|${group.given.split(' ')[0]}`).length>1 || group.identities.some(i=>i.Status==='RESOLVED' || i.Version>0)) {counts.existingPersonConflict++;continue;}
    approved.push({ name:pending[0].SourceName, dob, identities:pending.map(i=>({key:i.IdentityKey,version:i.Version})) });
    counts.eligibleGroups++;
    counts.eligibleIdentities+=pending.length;
  }
  return { approved, counts };
}
export function applyNewPeople(db, plan, manageTransaction = true) {
  if (manageTransaction) db.exec('BEGIN IMMEDIATE');
  try {
    let created=0,linked=0;
    const current = planNewPeople(db);
    if (JSON.stringify(current.approved)!==JSON.stringify(plan.approved)) throw new Error('Review data changed; run approval again');
    for (const group of current.approved) {
      const id=Number(db.prepare('INSERT INTO Person(FullName,DateOfBirth,IsActive) VALUES(?,?,1)').run(group.name,group.dob).lastInsertRowid);
      created++;
      for (const identity of group.identities) {
        const result=db.prepare("UPDATE ReconcileIdentity SET PersonID=?,Status='RESOLVED',Version=Version+1 WHERE IdentityKey=? AND Version=? AND Status='PENDING' AND Queue='REVIEW_NEW'").run(id,identity.key,identity.version);
        if (Number(result.changes)!==1) throw new Error('Review changed; all approvals rolled back');
        db.prepare('INSERT INTO ReconcileAudit(IdentityKey,Action,Details) VALUES(?,?,?)').run(identity.key,'APPROVE_NEW_SINGLE_DOB',JSON.stringify({personId:id,dob:group.dob,reason:'One distinct DOB across same-name identities and original source rows; no potential master or existing application person'}));
        linked++;
      }
    }
    if (manageTransaction) db.exec('COMMIT');
    return {created,linked};
  } catch(error) {if (manageTransaction) db.exec('ROLLBACK');throw error;}
}
async function main() {
  const args=process.argv.slice(2);
  const option=name=>args[args.indexOf(name)+1];
  if (!args.includes('--database')) throw new Error('Provide --database');
  const apply=args.includes('--apply');
  const db=new DatabaseSync(option('--database'),{readOnly:!apply});
  try {
    if (db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok' || db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Database integrity check failed');
    if (apply) {
      if (!args.includes('--backup')) throw new Error('--apply requires a fresh --backup path');
      closeSync(openSync(option('--backup'),'wx',0o600));
      await backup(db,option('--backup'));
    }
    const plan=planNewPeople(db);
    const result=apply?applyNewPeople(db,plan):null;
    console.log(JSON.stringify({mode:apply?'APPROVED':'DRY_RUN',...plan.counts,result,history:'Existing records untouched; events remain staged for live review'},null,2));
  } finally {db.close();}
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) main().catch(e=>{console.error(e.message);process.exitCode=1;});

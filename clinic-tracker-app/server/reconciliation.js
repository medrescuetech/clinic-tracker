import express from 'express';
import { randomUUID } from 'node:crypto';

const norm = value => String(value ?? '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const clean = value => value == null || value === '' ? null : String(value).trim();
const yes = value => /^(yes|y|true|1)$/i.test(String(value ?? '')) ? 1 : 0;
export function sourceDate(value) {
  if (typeof value === 'number' && value > 20000 && value < 80000) return new Date((Math.floor(value) - 25569) * 86400000).toISOString().slice(0, 10);
  const s = String(value ?? '');
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/);
  const local = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  const year = local ? local[3].length === 2 ? String(Number(local[3]) + (Number(local[3]) <= 68 ? 2000 : 1900)) : local[3] : null;
  const result = iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : local ? `${year}-${local[2].padStart(2, '0')}-${local[1].padStart(2, '0')}` : null;
  const parsed = result ? new Date(`${result}T00:00:00Z`) : null;
  return parsed && Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === result ? result : null;
}

export function initReconciliation(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ReconcileMaster (MasterKey TEXT PRIMARY KEY, FullName TEXT NOT NULL, DOB TEXT, Workgroup TEXT, SourceRow INTEGER, RawJSON TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS ReconcileIdentity (IdentityKey TEXT PRIMARY KEY, SourceName TEXT NOT NULL, DOB TEXT, Queue TEXT NOT NULL, MasterKey TEXT, PersonID INTEGER REFERENCES Person(PersonID), Status TEXT NOT NULL DEFAULT 'PENDING', Version INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS ReconcileCandidate (IdentityKey TEXT NOT NULL REFERENCES ReconcileIdentity(IdentityKey), MasterKey TEXT NOT NULL REFERENCES ReconcileMaster(MasterKey), Score REAL, Reason TEXT, PRIMARY KEY(IdentityKey,MasterKey));
    CREATE TABLE IF NOT EXISTS ReconcileSource (SourceKey TEXT PRIMARY KEY, Source TEXT, Sheet TEXT, RowNumber INTEGER, Disposition TEXT, Reason TEXT, IdentityKey TEXT REFERENCES ReconcileIdentity(IdentityKey), RawJSON TEXT NOT NULL, Status TEXT NOT NULL DEFAULT 'PENDING', RecordID INTEGER, Version INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS ReconcileAudit (AuditID INTEGER PRIMARY KEY, IdentityKey TEXT, SourceKey TEXT, Action TEXT NOT NULL, UserID INTEGER, Details TEXT NOT NULL, CreatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE INDEX IF NOT EXISTS idx_reconcile_queue ON ReconcileIdentity(Status,Queue);
    CREATE INDEX IF NOT EXISTS idx_reconcile_source_identity ON ReconcileSource(IdentityKey,Status);
  `);
  // Legacy production Person tables may predate these columns; the update path
  // (PUT /api/persons/:id) writes UpdatedAt, so ensure it exists here too —
  // this module ships to deployments whose index.js cannot be replaced.
  for (const col of ['UpdatedAt', 'CreatedAt']) {
    if (!db.prepare('PRAGMA table_info(Person)').all().some(c => c.name === col)) {
      db.exec(`ALTER TABLE Person ADD COLUMN ${col} TEXT`);
    }
  }
}

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const one = (db, sql, args = []) => db.prepare(sql).get(...args);
const all = (db, sql, args = []) => db.prepare(sql).all(...args);
const run = (db, sql, args = []) => db.prepare(sql).run(...args);
export function atomic(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
function audit(db, identity, source, action, user, details) {
  run(db, 'INSERT INTO ReconcileAudit(IdentityKey,SourceKey,Action,UserID,Details) VALUES(?,?,?,?,?)', [identity, source, action, user, JSON.stringify(details)]);
}
function insert(db, table, fields) {
  const columns = new Set(all(db, `PRAGMA table_info(${table})`).map(r => r.name));
  const entries = Object.entries(fields).filter(([key, value]) => columns.has(key) && value !== undefined);
  return Number(run(db, `INSERT INTO ${table} (${entries.map(([key]) => key).join(',')}) VALUES (${entries.map(() => '?').join(',')})`, entries.map(([, value]) => value)).lastInsertRowid);
}
function mergePeople(db, sourceId, targetId, user, identityKey) {
  const previous = one(db, 'SELECT * FROM Person WHERE PersonID=? AND IsActive=1', [sourceId]);
  if (!previous) fail(400, 'Source patient not found or inactive');
  const moved = [];
  const quote = value => `"${value.replaceAll('"', '""')}"`;
  for (const { name } of all(db, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")) {
    const references = new Set(all(db, `PRAGMA foreign_key_list(${quote(name)})`).filter(f => f.table === 'Person' && f.to === 'PersonID').map(f => f.from));
    if (name !== 'Person' && !name.startsWith('Archived')) {
      for (const column of all(db, `PRAGMA table_info(${quote(name)})`)) if (['PersonID', 'MatchedPersonID'].includes(column.name)) references.add(column.name);
    }
    for (const column of references) {
      const rows = all(db, `SELECT rowid AS id FROM ${quote(name)} WHERE ${quote(column)}=?`, [sourceId]).map(r => r.id);
      if (!rows.length) continue;
      run(db, `UPDATE ${quote(name)} SET ${quote(column)}=? WHERE ${quote(column)}=?`, [targetId, sourceId]);
      moved.push({ table: name, column, rows });
    }
  }
  const patientNames = all(db, 'SELECT EventID,PatientName FROM PatientEvent WHERE PersonID=?', [targetId]);
  run(db, 'UPDATE PatientEvent SET PatientName=(SELECT FullName FROM Person WHERE PersonID=?) WHERE PersonID=?', [targetId, targetId]);
  run(db, 'UPDATE Person SET IsActive=0,UpdatedAt=CURRENT_TIMESTAMP WHERE PersonID=?', [sourceId]);
  audit(db, identityKey, null, 'MERGE_EXISTING_PERSON', user, { before: previous, targetId, moved, patientNames });
}
const NON_PERSON_PATTERN = /\b(pty|ltd|limited|scjv|site notices|workgroup)\b/;
const NON_PERSON_EXACT = new Set(['pending', 'run test', 'dna', 'unknown', 'tbc']);
export function isNonPersonName(value) {
  const v = norm(value);
  if (!v || v === '0') return true;
  return NON_PERSON_PATTERN.test(v) || v.startsWith('perdaman ceres') || NON_PERSON_EXACT.has(v);
}
function personFromMaster(db, key, existingId = null, user = null, identityKey = null, confirmMerge = false) {
  const master = one(db, 'SELECT * FROM ReconcileMaster WHERE MasterKey=?', [key]);
  if (!master) fail(400, 'Select a valid master person');
  if (isNonPersonName(master.FullName)) fail(409, 'This master looks like a workgroup or company label, not a person. Hold it rather than publishing a patient.');
  const matches = all(db, 'SELECT PersonID,FullName,DateOfBirth,IsActive FROM Person').filter(p => norm(p.FullName) === norm(master.FullName));
  const exact = matches.filter(p => p.IsActive === 1 && master.DOB && p.DateOfBirth === master.DOB);
  if (exact.length > 1) fail(409, 'Multiple existing patients exactly match this master. Resolve those duplicates first.');
  if (existingId && exact.length === 1 && Number(existingId) !== exact[0].PersonID) {
    if (!confirmMerge) fail(409, 'Explicit confirmation is required to merge existing patient history');
    mergePeople(db, Number(existingId), exact[0].PersonID, user, identityKey);
    return exact[0].PersonID;
  }
  if (existingId) {
    const previous = one(db, 'SELECT PersonID,FullName,DateOfBirth FROM Person WHERE PersonID=? AND IsActive=1', [existingId]);
    if (!previous) fail(400, 'Existing patient not found or inactive');
    if (!master.DOB && previous.DateOfBirth) fail(409, 'Master DOB is missing; link the existing patient without overwriting their identity');
    run(db, 'UPDATE Person SET FullName=?,DateOfBirth=?,UpdatedAt=CURRENT_TIMESTAMP WHERE PersonID=?', [master.FullName, master.DOB, existingId]);
    const hasPatientName = all(db, 'PRAGMA table_info(PatientEvent)').some(c => c.name === 'PatientName');
    const patientNames = hasPatientName ? all(db, 'SELECT EventID,PatientName FROM PatientEvent WHERE PersonID=?', [existingId]) : [];
    if (hasPatientName) run(db, 'UPDATE PatientEvent SET PatientName=? WHERE PersonID=?', [master.FullName, existingId]);
    audit(db, identityKey, null, 'MASTER_DETAILS_APPLIED', user, { before: previous, after: { FullName: master.FullName, DateOfBirth: master.DOB }, masterKey: key, patientNames });
    return existingId;
  }
  if (exact.length === 1) return exact[0].PersonID;
  if (matches.length) fail(409, 'Existing patients share this master name. Choose the existing patient explicitly.');
  const raw = JSON.parse(master.RawJSON);
  let employerId = null;
  if (clean(raw.Employer)) {
    const employers = all(db, 'SELECT EmployerID,CompanyName FROM Employer').filter(e => norm(e.CompanyName) === norm(raw.Employer));
    employerId = employers[0]?.EmployerID ?? insert(db, 'Employer', { CompanyName: raw.Employer, IsActive: 1 });
  }
  const sex = all(db, 'SELECT SexID,Name FROM Sex').find(s => norm(s.Name) === norm(raw.Gender));
  return insert(db, 'Person', { FullName: master.FullName, DateOfBirth: master.DOB, SexID: sex?.SexID ?? null, Department: master.Workgroup,
    EmployeeNumber: clean(raw['Oracle ID']), Position: clean(raw['Project Position'] || raw.Role), Email: clean(raw.Email), Phone: clean(raw.Mobile), EmployerID: employerId, IsActive: 1 });
}
export function decideIdentity(db, key, body, user) {
  return atomic(db, () => {
    const identity = one(db, 'SELECT * FROM ReconcileIdentity WHERE IdentityKey=?', [key]);
    if (!identity) fail(404, 'Review identity not found');
    if (body.version !== identity.Version) fail(409, 'This review changed. Reload before saving.');
    if (identity.Status !== 'PENDING') fail(409, 'Identity already resolved');
    if (!['NEW', 'LINK_MASTER', 'LINK_EXISTING', 'HOLD'].includes(body.action)) fail(400, 'Invalid review action');
    let personId = null;
    if (body.action === 'LINK_MASTER') personId = personFromMaster(db, body.masterKey, body.existingPersonId || null, user, key, body.confirmMerge === true);
    if (body.action === 'LINK_EXISTING') {
      personId = Number(body.personId);
      if (!Number.isSafeInteger(personId) || !one(db, 'SELECT PersonID FROM Person WHERE PersonID=? AND IsActive=1', [personId])) fail(400, 'Select an active existing patient');
    }
    if (body.action === 'NEW') {
      if (/\b(pty|ltd|limited|scjv|workgroup)\b/i.test(identity.SourceName) || /^perdaman ceres/i.test(identity.SourceName)) fail(400, 'Employer or placeholder names cannot become patients');
      const existing = all(db, 'SELECT PersonID,FullName FROM Person').filter(p => norm(p.FullName) === norm(identity.SourceName));
      if (existing.length && (body.confirmDistinct !== true || !clean(body.note))) fail(409, 'This name already exists. To create a distinct person, confirm the decision and record why they are different.');
      personId = insert(db, 'Person', { FullName: identity.SourceName, DateOfBirth: identity.DOB, IsActive: 1 });
    }
    run(db, 'UPDATE ReconcileIdentity SET Status=?,PersonID=?,MasterKey=?,Version=Version+1 WHERE IdentityKey=?', [personId ? 'RESOLVED' : 'PENDING', personId, body.action === 'LINK_MASTER' ? body.masterKey : identity.MasterKey, key]);
    audit(db, key, null, body.action, user, { before: identity, personId, masterKey: body.masterKey || null, note: clean(body.note) });
    return { personId };
  });
}
function eventMatches(db, row, personId) {
  const raw = JSON.parse(row.RawJSON);
  const aod = row.Source === 'AOD';
  const table = aod ? 'AODTest' : 'PatientEvent';
  const dateColumn = aod ? 'TestDate' : 'EventDate';
  return all(db, `SELECT * FROM ${table} WHERE PersonID=? AND ${dateColumn}=?`, [personId, sourceDate(raw.Date)]);
}
export function decideEvent(db, key, body, user) {
  return atomic(db, () => {
    const row = one(db, 'SELECT * FROM ReconcileSource WHERE SourceKey=?', [key]);
    if (!row) fail(404, 'Source row not found');
    if (body.version !== row.Version || row.Status !== 'PENDING') fail(409, 'This source row changed or is already processed');
    if (!['IMPORT', 'DUPLICATE', 'EXCLUDE', 'HOLD'].includes(body.action)) fail(400, 'Invalid source decision');
    const identity = row.IdentityKey && one(db, 'SELECT * FROM ReconcileIdentity WHERE IdentityKey=?', [row.IdentityKey]);
    let recordId = null;
    if (body.action === 'IMPORT' || body.action === 'DUPLICATE') {
      if (row.Disposition !== 'STAGED' || !['AOD', 'PATIENT'].includes(row.Source)) fail(400, 'Only primary, valid history rows can be imported');
      if (!identity?.PersonID || identity.Status !== 'RESOLVED') fail(409, 'Resolve this person first');
      const existing = eventMatches(db, row, identity.PersonID);
      if (body.action === 'DUPLICATE') {
        recordId = Number(body.recordId);
        const idColumn = row.Source === 'AOD' ? 'TestID' : 'EventID';
        if (!existing.some(e => e[idColumn] === recordId)) fail(400, 'Select a same-person, same-date existing event');
      } else {
        if (existing.length && body.confirmSeparate !== true) fail(409, 'Same-day history exists. Compare it and confirm this is a separate event.');
        recordId = materializeEvent(db, row, identity.PersonID, user);
      }
    }
    const status = { IMPORT: 'IMPORTED', DUPLICATE: 'DUPLICATE', EXCLUDE: 'EXCLUDED', HOLD: 'PENDING' }[body.action];
    if (body.action === 'EXCLUDE' && !clean(body.note)) fail(400, 'Explain why this row is excluded');
    run(db, 'UPDATE ReconcileSource SET Status=?,RecordID=?,Version=Version+1 WHERE SourceKey=?', [status, recordId, key]);
    audit(db, row.IdentityKey, key, body.action, user, { recordId, note: clean(body.note), confirmedSeparate: body.confirmSeparate === true });
    return { status, recordId };
  });
}
function materializeEvent(db, row, personId, user) {
  const raw = JSON.parse(row.RawJSON);
  const date = sourceDate(raw.Date);
  if (!date) fail(400, 'Invalid source date');
  const person = one(db, 'SELECT FullName FROM Person WHERE PersonID=?', [personId]);
  const clinicianName = clean(row.Source === 'PATIENT' ? raw.CLINICIAN : raw['Tester Name']);
  const clinicianId = clinicianName && clinicianName !== '0' ? all(db, 'SELECT ClinicianID,Name FROM Clinician').find(c => norm(c.Name) === norm(clinicianName))?.ClinicianID ?? insert(db, 'Clinician', { Name: clinicianName, IsActive: 1 }) : null;
  const timeValue = raw.Time ?? raw.Column1;
  const minutes = typeof timeValue === 'number' ? Math.round((timeValue % 1) * 1440) % 1440 : null;
  const time = minutes === null ? clean(timeValue) : `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  if (row.Source === 'PATIENT') return insert(db, 'PatientEvent', { EventDate: date, EventTime: time, PersonID: personId, ClinicianID: clinicianId, PatientName: person.FullName,
    WrNwr: clean(raw['WR/NWR']), Workgroup: clean(raw.WORKGROUP), BodyLocation: clean(raw['BODY LOCATION']), InjuryType: clean(raw['INJURY TYPE']),
    Classification: clean(raw.CLASSIFICATION), RtwPlan: clean(raw['RTW PLAN']), DrConsult: yes(raw['DR CONSULT?']), Referral: clean(raw.Referral),
    Comment: clean(raw.Comment), EndOfWeekTracker: clean(raw['End of Week Tracker?']), CreatedBy: user });
  const testTypes = { random: 'RND', 'port authority': 'PA', 'pre employment rtw': 'PRE', 'pre employment': 'PRE', 'post incident': 'INC', 'for cause': 'CAU', cause: 'CAU', blanket: 'BLK', 'did not attend': 'DNA' };
  const type = one(db, 'SELECT TestTypeID FROM TestType WHERE Code=?', [testTypes[norm(raw['Type of test'])] || '']);
  if (!type) fail(400, 'Unknown test type: source needs correction before import');
  const dna = testTypes[norm(raw['Type of test'])] === 'DNA';
  const bac = !dna && raw.BAC !== null && raw.BAC !== '' && Number.isFinite(Number(raw.BAC)) ? Number(raw.BAC) : null;
  const second = raw['Second BAC'] !== null && raw['Second BAC'] !== '' && raw['Second BAC'] !== undefined && Number.isFinite(Number(raw['Second BAC'])) ? Number(raw['Second BAC']) : null;
  const oral = clean(raw['Oral result']);
  const urine = clean(raw['Urine Result']);
  const nonnegative = /non[ -]?negative/i.test(oral || '') || /non[ -]?negative/i.test(urine || '') || (bac != null && bac > 0);
  const testId = insert(db, 'AODTest', { TestNumber: `REC-${randomUUID()}`, TestDate: date, TestTime: time, PersonID: personId, ClinicianID: clinicianId,
    TestTypeID: type.TestTypeID, OralUndertaken: oral && oral !== '0' ? 1 : 0, OralResult: oral === '0' ? null : oral,
    BACUndertaken: bac == null ? 0 : 1, BACInitialValue: bac, BACFinalValue: second,
    UrineUndertaken: yes(raw['Urine Undertaken?']), UrineResult: urine === '0' ? null : urine, SampleSentToLab: yes(raw['Sample Sent to Lab']),
    ConfirmatoryResult: clean(raw['Confirmatory result']), OverrideBACResult: clean(raw['Overwrite BAC Result']), OverrideDrugResult: clean(raw['Overwrite Drug Result']),
    TestStatus: 'Review Required', IsPending: /pending/i.test(raw['Confirmatory result'] || '') ? 1 : 0, IsNonNegative: nonnegative ? 1 : 0,
    Notes: clean(raw.Notes), CreatedBy: user });
  if (nonnegative) insert(db, 'NonNegativeRecord', { TestID: testId, TypeOfTest: bac > 0 ? 'BAC' : /non[ -]?negative/i.test(oral || '') ? 'Oral' : 'Urine', Status: 'In Review' });
  if (bac > 0) insert(db, 'PositiveBACRecord', { TestID: testId, MeasuredBAC: bac, Status: 'In Review' });
  if (dna) insert(db, 'AttendanceRecord', { PersonID: personId, ScheduledDate: date, Status: 'Did Not Attend', Reason: clean(raw.Notes) });
  return testId;
}

export function pendingReason(db, identity) {
  if (!identity.DOB) return 'no-dob';
  const cands = all(db, 'SELECT m.FullName,m.DOB FROM ReconcileCandidate c JOIN ReconcileMaster m ON m.MasterKey=c.MasterKey WHERE c.IdentityKey=?', [identity.IdentityKey]);
  if (!cands.length) return 'no-candidates';
  if (cands.every(c => !c.DOB)) return 'master-no-dob';
  const sameName = cands.filter(c => norm(c.FullName) === norm(identity.SourceName));
  if (sameName.length && sameName.every(c => c.DOB !== identity.DOB)) return 'dob-conflict';
  return 'name-variant';
}
export const PENDING_REASONS = {
  'dob-conflict': 'Same name, different DOB',
  'name-variant': 'Name spelling variant',
  'master-no-dob': 'Master has no DOB',
  'no-candidates': 'No matching master',
  'no-dob': 'No DOB recorded',
};

export function resolvePendingForPerson(db, personId, user = null) {
  const person = one(db, 'SELECT PersonID,FullName,DateOfBirth FROM Person WHERE PersonID=?', [personId]);
  if (!person?.FullName || !person.DateOfBirth) return { resolved: 0 };
  return atomic(db, () => {
    let resolved = 0;
    for (const i of all(db, "SELECT * FROM ReconcileIdentity WHERE Status='PENDING' AND DOB IS NOT NULL")) {
      if (norm(i.SourceName) !== norm(person.FullName) || i.DOB !== person.DateOfBirth) continue;
      run(db, "UPDATE ReconcileIdentity SET PersonID=?,Status='RESOLVED',Version=Version+1 WHERE IdentityKey=? AND Version=?", [personId, i.IdentityKey, i.Version]);
      audit(db, i.IdentityKey, null, 'AUTO_LINK_ON_RECORD', user, { personId, reason: 'Record saved for a person with the same name and DOB' });
      resolved++;
    }
    return { resolved };
  });
}

export function reconciliationRouter(db, authorize) {
  initReconciliation(db);
  const router = express.Router();
  router.use(authorize);
  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.post('/person/:personId/sync', (req, res) => res.json(resolvePendingForPerson(db, Number(req.params.personId), req.user?.userId ?? req.user?.id ?? null)));
  router.get('/person-match', (req, res) => {
    const name = String(req.query.name || '').slice(0, 120);
    const dob = sourceDate(req.query.dob);
    const tokens = norm(name).split(' ');
    if (!tokens[0]) return res.json({ exact: [], sameName: [], sameDOB: [], variant: [] });
    const rows = all(db, `SELECT i.IdentityKey,i.SourceName,i.DOB,i.Queue,COUNT(s.SourceKey) AS Events FROM ReconcileIdentity i LEFT JOIN ReconcileSource s ON s.IdentityKey=i.IdentityKey AND s.Status='PENDING' WHERE i.Status='PENDING' AND (i.SourceName LIKE ? OR (i.DOB IS NOT NULL AND i.DOB=?)) GROUP BY i.IdentityKey`, [`%${tokens[0]}%`, dob]);
    const buckets = { exact: [], sameName: [], sameDOB: [], variant: [] };
    for (const i of rows) {
      const sameName = norm(i.SourceName) === norm(name);
      const cat = sameName && dob && i.DOB === dob ? 'exact'
        : sameName ? 'sameName'
        : dob && i.DOB === dob ? 'sameDOB'
        : (i.SourceName && norm(i.SourceName).split(' ')[1]?.[0] === tokens[1]?.[0]) ? 'variant' : null;
      if (cat && buckets[cat].length < 10) buckets[cat].push(i);
    }
    res.json(buckets);
  });
  router.get('/', (req, res) => {
    const queue = ['REVIEW_NEW', 'REVIEW_MATCH', 'AUTO_EXACT_NAME_DOB'].includes(req.query.queue) ? req.query.queue : 'REVIEW_MATCH';
    const status = req.query.status === 'RESOLVED' ? 'RESOLVED' : 'PENDING';
    const page = Math.max(1, Math.min(100000, parseInt(req.query.page) || 1));
    const search = String(req.query.search || '').slice(0, 120);
    const reason = Object.keys(PENDING_REASONS).includes(req.query.reason) ? req.query.reason : null;
    const where = 'Queue=? AND Status=? AND SourceName LIKE ?';
    const params = [queue, status, `%${search}%`];
    const labeled = all(db, `SELECT * FROM ReconcileIdentity WHERE ${where} ORDER BY SourceName`, params)
      .map(i => ({ ...i, PendingReason: status === 'PENDING' ? pendingReason(db, i) : null }));
    const reasons = {};
    for (const i of labeled) if (i.PendingReason) reasons[i.PendingReason] = (reasons[i.PendingReason] || 0) + 1;
    const filtered = reason ? labeled.filter(i => i.PendingReason === reason) : labeled;
    res.json({ rows: filtered.slice((page - 1) * 30, page * 30),
      total: filtered.length, reasons,
      counts: all(db, 'SELECT Queue,Status,COUNT(*) AS n FROM ReconcileIdentity GROUP BY Queue,Status'), page });
  });
  router.get('/masters', (req, res) => res.json(all(db, 'SELECT MasterKey,FullName,DOB,Workgroup FROM ReconcileMaster WHERE FullName LIKE ? ORDER BY FullName LIMIT 30', [`%${String(req.query.search || '').slice(0, 120)}%`])));
  router.get('/registry', (req, res) => {
    const search = `%${String(req.query.search || '').slice(0, 120)}%`;
    const page = Math.max(1, parseInt(req.query.page) || 1);
    res.json({ rows: all(db, 'SELECT * FROM ReconcileMaster WHERE FullName LIKE ? ORDER BY FullName LIMIT 30 OFFSET ?', [search, (page - 1) * 30]), total: one(db, 'SELECT COUNT(*) AS n FROM ReconcileMaster WHERE FullName LIKE ?', [search]).n, counts: [] });
  });
  router.post('/registry/:key/activate', (req, res, next) => {
    try { res.json(atomic(db, () => {
      const personId = personFromMaster(db, req.params.key, req.body.existingPersonId || null, req.user.userId, null, req.body.confirmMerge === true);
      audit(db, null, null, 'ACTIVATE_MASTER', req.user.userId, { masterKey: req.params.key, personId });
      return { personId };
    })); } catch (e) { next(e); }
  });
  router.get('/people', (req, res) => res.json(all(db, 'SELECT PersonID,FullName,DateOfBirth FROM Person WHERE IsActive=1 AND FullName LIKE ? ORDER BY FullName LIMIT 30', [`%${String(req.query.search || '').slice(0, 120)}%`])));
  router.get('/excluded', (req, res) => {
    const source = ['MASTER_EXCLUDED', 'AOD', 'PATIENT', 'AOD_BASE', 'NON_ATTENDANCE'].includes(req.query.source) ? req.query.source : null;
    res.json(all(db, `SELECT SourceKey,Source,Sheet,RowNumber,Reason,Status,Version,RawJSON FROM ReconcileSource WHERE Disposition='EXCLUDED_REVIEW' ${source ? 'AND Source=?' : ''} ORDER BY Source,RowNumber LIMIT 100 OFFSET ?`, [...(source ? [source] : []), (Math.max(1, parseInt(req.query.page) || 1) - 1) * 100]));
  });
  router.get('/source/:key', (req, res) => {
    const row = one(db, 'SELECT * FROM ReconcileSource WHERE SourceKey=?', [req.params.key]);
    if (!row) return res.status(404).json({ error: 'Source row not found' });
    const identity = one(db, 'SELECT * FROM ReconcileIdentity WHERE IdentityKey=?', [row.IdentityKey]);
    res.json({ row, existing: identity?.PersonID && ['AOD', 'PATIENT'].includes(row.Source) ? eventMatches(db, row, identity.PersonID) : [] });
  });
  router.get('/:key', (req, res) => {
    const identity = one(db, 'SELECT * FROM ReconcileIdentity WHERE IdentityKey=?', [req.params.key]);
    if (!identity) return res.status(404).json({ error: 'Review identity not found' });
    res.json({ identity, candidates: all(db, 'SELECT m.MasterKey,m.FullName,m.DOB,m.Workgroup,c.Score,c.Reason FROM ReconcileCandidate c JOIN ReconcileMaster m ON m.MasterKey=c.MasterKey WHERE c.IdentityKey=? ORDER BY c.Score DESC', [req.params.key]),
      sources: all(db, 'SELECT * FROM ReconcileSource WHERE IdentityKey=? ORDER BY Source,RowNumber', [req.params.key]),
      audit: all(db, 'SELECT * FROM ReconcileAudit WHERE IdentityKey=? ORDER BY AuditID DESC', [req.params.key]) });
  });
  router.post('/:key/decision', (req, res, next) => { try { res.json(decideIdentity(db, req.params.key, req.body, req.user.userId)); } catch (e) { next(e); } });
  router.post('/source/:key/decision', (req, res, next) => { try { res.json(decideEvent(db, req.params.key, req.body, req.user.userId)); } catch (e) { next(e); } });
  router.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.status ? err.message : 'Review operation failed; no changes were saved' }));
  return router;
}

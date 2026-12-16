# -*- coding: utf-8 -*-
"""
Clinic Tracker data reconciliation.

1. Copies the live aod_tracker.db, wipes person/event data (keeps lookups,
   users, chemicals, clinicians).
2. Imports master staff register (filtered workgroups, active only).
3. Imports AOD tests + Patient events, linking each record to a master person
   when confidently matched; otherwise creates a provisional new person.
4. Writes two review workbooks:
     TBC1_new_persons.xlsx  — event persons with no similar master entry
     TBC2_review.xlsx       — event persons with possible master matches
                              (DOB mismatch / spelling / shortened names)
"""
import openpyxl, sqlite3, shutil, re, os, datetime
from difflib import SequenceMatcher
from openpyxl import Workbook

raise SystemExit('Legacy database replacement is disabled. Use stage_reconciliation.py to generate review-only staging data; do not deploy clinic_tracker_clean.db.')

BASE = os.path.dirname(os.path.abspath(__file__))
SRC_DB  = r"C:\Users\agill\OneDrive\AOD tracker\clinic-tracker-app\server\database\aod_tracker.db"
OUT_DB  = os.path.join(BASE, "clinic_tracker_clean.db")
MASTER  = r"C:\Users\agill\Downloads\SCJV-master.xlsx"
AOD     = r"C:\Users\agill\Downloads\AOD Tracker V2.xlsx"
PT      = r"C:\Users\agill\Downloads\Patient Tracker V2.xlsx"

ALLOWED_WORKGROUPS = {'45819 project traveler', '45826 perdaman ceres', 'temp workgroup'}

# ── helpers ──────────────────────────────────────────────────────────────────

def val(v):
    if v is None: return None
    s = str(v).strip()
    if s in ('', '0', '0:00', '00:00') or s.lower() == 'n/a': return None
    return s

def to_date(v):
    if v is None: return None
    if isinstance(v, datetime.datetime) or isinstance(v, datetime.date):
        return v.strftime('%Y-%m-%d')
    if isinstance(v, datetime.time):
        return None
    s = str(v).strip()
    if not s: return None
    m = re.match(r'(\d{4})-(\d{2})-(\d{2})', s)
    if m: return m.group(0)
    m = re.match(r'(\d{1,2})/(\d{1,2})/(\d{4})', s)
    if m: return f"{m.group(3)}-{int(m.group(2)):02d}-{int(m.group(1)):02d}"
    return None

def to_time(v):
    if v is None: return None
    if isinstance(v, datetime.time):
        return v.strftime('%H:%M')
    if isinstance(v, datetime.datetime):
        return v.strftime('%H:%M')
    s = str(v).strip()
    if not s or s == '0' or s == '0:00': return None
    m = re.match(r'(\d{1,2}):(\d{2})', s)
    if m: return f"{int(m.group(1)):02d}:{m.group(2)}"
    return s

def bool_val(v):
    if v is None: return 0
    return 1 if str(v).strip().lower() in ('yes','y','1','true') else 0

def split_name(raw):
    """-> (surname, given) normalised"""
    s = re.sub(r'\s+', ' ', str(raw)).strip()
    if ',' in s:
        sur, gi = s.split(',', 1)
        gi = gi.strip()
        return sur.strip(), gi.split(' ')[0] if gi else ''
    parts = s.split(' ')
    if len(parts) > 1:
        return parts[-1], parts[0]
    return s, ''

def fmt_name(sur, gi):
    return f"{sur}, {gi}" if gi else sur

SEX = {'male':1, 'm':1, 'female':2, 'f':2, 'other':3}

TEST_TYPE_MAP = {
    'random':'RND','port authority':'PA','pre-employment / rtw':'PRE',
    'pre-employment/rtw':'PRE','pre employment':'PRE','pre-employment':'PRE',
    'post incident':'INC','cause':'CAU','for cause':'CAU','blanket':'BLK',
    'did not attend':'DNA',
}

def map_result(s):
    if not s: return None
    l = str(s).strip().lower()
    if l == 'negative': return 'Negative'
    if l.replace(' ','') == 'non-negative': return 'Non-Negative'
    if l == 'refused': return 'Refused'
    if l == 'unable to test': return 'Unable to Test'
    return None

def map_confirmatory(s):
    if not s: return None
    l = str(s).strip().lower()
    if l == 'negative': return 'Negative'
    if 'positive' in l or 'confirmed' in l: return 'Substance Confirmed'
    if 'pending' in l: return 'Pending'
    return None

def sim(a, b):
    return SequenceMatcher(None, a, b).ratio()

COMPANY_TOKENS = {'pty','ltd','limited','perdaman','saipem','scjv','ceres','clough',
    'project','employer','company','workgroup','contractor','contracting','services',
    'group','unknown','n/a','tbc','test','na','jv','ventures','australia','aus'}
def is_company_name(raw):
    s = re.sub(r'\s+', ' ', str(raw)).strip().lower()
    toks = set(re.split(r'[^a-z]+', s))
    if not toks - {''}:
        return True
    # person names never contain these; hit on any
    if toks & {'pty','ltd','limited','scjv','saipem','clough','perdaman'}:
        return True
    # name fully made of non-person words (e.g. "Perdaman Ceres", "TEMP WORKGROUP")
    if toks <= COMPANY_TOKENS:
        return True
    return False

skipped_names = []

# ── 1. build clean db ────────────────────────────────────────────────────────

shutil.copyfile(SRC_DB, OUT_DB)
con = sqlite3.connect(OUT_DB)
cur = con.cursor()

for t in ['AODTest','PatientEvent','NonNegativeRecord','PositiveBACRecord',
          'AuditLog','Person','Employer']:
    cur.execute(f"DELETE FROM {t}")
con.commit()

test_type = {r[0]: r[1] for r in cur.execute("SELECT Code, TestTypeID FROM TestType")}
DEFAULT_TYPE = test_type.get('RND', 1)

emp_cache = {}
for r in cur.execute("SELECT EmployerID, CompanyName FROM Employer"):
    emp_cache[r[1].strip().lower()] = r[0]
cli_cache = {}
for r in cur.execute("SELECT ClinicianID, Name FROM Clinician"):
    cli_cache[r[1].strip().lower()] = r[0]

def get_employer(name):
    if not name: return None
    k = name.strip().lower()
    if k in emp_cache: return emp_cache[k]
    cat = 'SCJV' if ('scjv' in k or k == 'town & country') else 'Contractor'
    cur.execute("INSERT INTO Employer (CompanyName, Category, IsActive) VALUES (?,?,1)", (name.strip(), cat))
    emp_cache[k] = cur.lastrowid
    return cur.lastrowid

def get_clinician(name):
    if not name: return None
    k = name.strip().lower()
    if k in cli_cache: return cli_cache[k]
    cur.execute("INSERT INTO Clinician (Name, IsActive) VALUES (?,1)", (name.strip(),))
    cli_cache[k] = cur.lastrowid
    return cur.lastrowid

def add_person(fullname, dob=None, sex=None, emp=None, wt=2, empnum=None,
               pos=None, dept=None, email=None, phone=None, active=1):
    cur.execute("""INSERT INTO Person (FullName, DateOfBirth, SexID, EmployerID, WorkerTypeID,
        BadgeNumber, EmployeeNumber, Department, Position, Email, Phone, IsActive)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
        (fullname, dob, sex, emp, wt, None, empnum, dept, pos, email, phone, active))
    return cur.lastrowid

# ── 2. master register ───────────────────────────────────────────────────────

print("Loading master…")
wb = openpyxl.load_workbook(MASTER, read_only=True, data_only=True)
ws = wb['Table']
rows = ws.iter_rows(values_only=True)
hdr = [str(h).strip().lower() if h else '' for h in next(rows)]
def idx(n):
    return hdr.index(n) if n in hdr else -1

M = {k: idx(k) for k in ['surname','givenname','birthdate','employer','gender',
     'lookupname','workgroup','ceasedon','active','oracle id','role','email',
     'mobile','project position','employmentclass']}

master = []          # {pid, sur, gi, dob, key}
seen_master = set()
total_master_rows = 0
for r in rows:
    total_master_rows += 1
    wg = val(r[M['workgroup']]) if M['workgroup'] >= 0 else None
    if not wg or wg.lower() not in ALLOWED_WORKGROUPS:
        continue
    if val(r[M['ceasedon']]):
        continue
    sur = val(r[M['surname']]); gi = val(r[M['givenname']])
    if not sur: continue
    if is_company_name(sur) or is_company_name(gi or 'x'):
        continue
    dob = to_date(r[M['birthdate']])
    fullname = fmt_name(sur, gi)
    key = (fullname.lower(), dob or '')
    if key in seen_master:
        continue
    seen_master.add(key)

    emp_name = val(r[M['employer']])
    wt = 1 if ('scjv' in (val(r[M['employmentclass']]) or '').lower()
               or 'scjv' in (emp_name or '').lower()
               or 'town' in (emp_name or '').lower()) else 2
    pid = add_person(fullname, dob, SEX.get((val(r[M['gender']]) or '').lower()),
                     get_employer(emp_name), wt,
                     empnum=val(r[M['oracle id']]),
                     pos=val(r[M['role']]) or val(r[M['project position']]),
                     dept=wg, email=val(r[M['email']]),
                     phone=val(r[M['mobile']]), active=1)
    master.append({'pid': pid, 'sur': sur.lower(), 'gi': (gi or '').lower(),
                   'dob': dob, 'fullname': fullname})
wb.close()
con.commit()
print(f"  master rows scanned={total_master_rows} imported={len(master)}")

by_exact = {}
by_surname = {}
for m in master:
    by_exact.setdefault((m['sur'], m['gi']), []).append(m)
    by_surname.setdefault(m['sur'], []).append(m)

# ── 3. person resolution ─────────────────────────────────────────────────────

resolved = {}        # (norm_fullname, dob) -> dict
tbc1 = []            # no similar master entry -> new person
tbc2 = []            # possible match -> provisional person + candidates

def resolve(name_raw, dob, source, row_ref):
    sur, gi = split_name(name_raw)
    fullname = fmt_name(sur, gi)
    ck = (fullname.lower(), dob or '')
    if ck in resolved:
        r = resolved[ck]
        r['rows'].append(f"{source} {row_ref}")
        return r['pid']

    # exact name match
    cands = by_exact.get((sur.lower(), gi.lower()), [])
    if len(cands) == 1:
        m = cands[0]
        if dob and m['dob'] and dob != m['dob']:
            pid = add_person(fullname, dob, wt=2)
            tbc2.append({'src': source, 'row': row_ref, 'name': fullname, 'dob': dob,
                         'issue': 'DOB mismatch (name exact)',
                         'candidate': m['fullname'], 'cand_dob': m['dob'],
                         'cand_pid': m['pid'], 'new_pid': pid})
        else:
            resolved[ck] = {'pid': m['pid'], 'how': 'exact', 'rows': [f"{source} {row_ref}"]}
            return m['pid']
    elif len(cands) > 1:
        # multiple same-name master rows; pick dob match if unique
        dmatch = [m for m in cands if dob and m['dob'] == dob]
        if len(dmatch) == 1:
            resolved[ck] = {'pid': dmatch[0]['pid'], 'how': 'exact+dob', 'rows': [f"{source} {row_ref}"]}
            return dmatch[0]['pid']
        pid = add_person(fullname, dob, wt=2)
        for m in cands[:5]:
            tbc2.append({'src': source, 'row': row_ref, 'name': fullname, 'dob': dob,
                         'issue': 'Duplicate names in master',
                         'candidate': m['fullname'], 'cand_dob': m['dob'],
                         'cand_pid': m['pid'], 'new_pid': pid})
    else:
        # fuzzy: same surname OR high overall similarity
        sims = []
        for m in by_surname.get(sur.lower(), []):
            sims.append((sim(f"{m['sur']} {m['gi']}", f"{sur.lower()} {gi.lower()}"), m))
        if not sims and gi:
            # surname variant search (costly but bounded): only if first given matches
            for msur, group in by_surname.items():
                if sim(msur, sur.lower()) >= 0.80:
                    for m in group:
                        if sim(m['gi'], gi.lower()) >= 0.75 or m['gi'][:1] == gi.lower()[:1]:
                            sims.append((sim(f"{m['sur']} {m['gi']}", f"{sur.lower()} {gi.lower()}"), m))
        sims = [(s, m) for s, m in sims if s >= 0.82]
        sims.sort(key=lambda x: -x[0])
        if sims:
            pid = add_person(fullname, dob, wt=2)
            for s, m in sims[:5]:
                tbc2.append({'src': source, 'row': row_ref, 'name': fullname, 'dob': dob,
                             'issue': f'Possible match ({s:.0%})',
                             'candidate': m['fullname'], 'cand_dob': m['dob'],
                             'cand_pid': m['pid'], 'new_pid': pid})
        else:
            pid = add_person(fullname, dob, wt=2)
            tbc1.append({'src': source, 'row': row_ref, 'name': fullname, 'dob': dob, 'new_pid': pid})

    resolved[ck] = {'pid': pid, 'how': 'new', 'rows': [f"{source} {row_ref}"]}
    return pid

# ── 4. AOD tests ─────────────────────────────────────────────────────────────

print("Loading AOD tracker…")
wb = openpyxl.load_workbook(AOD, read_only=True, data_only=True)
ws = wb['AOD_Base']
rows = list(ws.iter_rows(values_only=True))
H = [str(h).strip().lower() if h else '' for h in rows[0]]
def ci(*names):
    for n in names:
        if n in H: return H.index(n)
    return -1

A = {
 'date': ci('date'), 'time': ci('time'), 'name': ci('name'), 'dob': ci('dob'),
 'sex': ci('sex'), 'employer': ci('employer'), 'worker': ci('worker type'),
 'type': ci('type of test'), 'oral': ci('oral result'), 'bac': ci('bac'),
 'tester': ci('tester'), 'urine_und': ci('urine undertaken?'), 'urine_res': ci('urine result'),
 'sample': ci('sample sent to lab?'), 'confirm': ci('confirmatory result'),
 'notes': ci('notes'), 'ovr_bac': ci('override bac result'), 'ovr_drug': ci('override drug result'),
 'final_bac': ci('final bac outcome'), 'final_drug': ci('final drug outcome'),
}

aod_stats = {'rows':0,'inserted':0,'dupes':0,'skipped':0}
aod_dedup = set()
test_counter = 0

def next_test_num():
    global test_counter
    test_counter += 1
    return f"IMP-{test_counter:06d}"

for i, r in enumerate(rows[1:], start=2):
    test_date = to_date(r[A['date']])
    name = val(r[A['name']])
    if not test_date or not name:
        aod_stats['skipped'] += 1; continue
    if is_company_name(name):
        skipped_names.append({'src':'AOD','row':i,'name':name,'date':test_date})
        aod_stats['skipped'] += 1; continue
    aod_stats['rows'] += 1

    dob = to_date(r[A['dob']])
    emp_id = get_employer(val(r[A['employer']]))
    pid = resolve(name, dob, 'AOD', i)
    cli_id = get_clinician(val(r[A['tester']]))

    type_raw = (val(r[A['type']]) or '').lower()
    type_id = test_type.get(TEST_TYPE_MAP.get(type_raw, 'RND'), DEFAULT_TYPE)
    test_time = to_time(r[A['time']])

    dk = (pid, test_date, test_time or '', type_id)
    if dk in aod_dedup:
        aod_stats['dupes'] += 1; continue
    aod_dedup.add(dk)

    oral = map_result(r[A['oral']])
    urine_und = bool_val(r[A['urine_und']])
    urine_res = map_result(r[A['urine_res']]) if urine_und else None
    confirm = map_confirmatory(r[A['confirm']])
    bac = r[A['bac']]
    bac = float(bac) if isinstance(bac, (int, float)) and bac > 0 else None
    bac_pos = bac is not None
    sample = bool_val(r[A['sample']])
    notes = val(r[A['notes']])
    final_bac_raw = val(r[A['final_bac']]); final_drug_raw = val(r[A['final_drug']])

    is_nonneg = 1 if (oral == 'Non-Negative' or urine_res == 'Non-Negative' or bac_pos) else 0
    is_pending = 1 if (confirm == 'Pending' or (is_nonneg and not confirm and not bac_pos)) else 0
    oral_und = 1 if oral else 0
    bac_und = 1 if (bac_pos or (not oral_und and not urine_und)) else 0

    final_bac = final_bac_raw or ('Positive' if bac_pos else ('Negative' if bac_und else None))
    if final_bac and 'negative' in final_bac.lower(): final_bac = 'Negative'
    elif final_bac and 'positive' in final_bac.lower(): final_bac = 'Positive'
    final_drug = final_drug_raw or ((confirm or 'Pending Confirmation') if is_nonneg
                  else ('Negative' if (oral == 'Negative' or urine_res == 'Negative') else None))
    if final_drug and 'negative' in final_drug.lower() and 'non' not in final_drug.lower():
        final_drug = 'Negative'

    status = 'Pending Lab' if is_pending else ('Review Required' if is_nonneg and confirm != 'Negative' else 'Closed')
    overall = 'Negative'
    if final_drug and final_drug != 'Negative': overall = final_drug
    elif final_bac == 'Positive': overall = 'Positive BAC'

    created = f"{test_date} 00:00:00"
    cur.execute("""INSERT INTO AODTest (TestNumber, TestDate, TestTime, PersonID, TestTypeID,
        ClinicianID, OralUndertaken, OralResult, BACUndertaken, BACInitialValue, BACResult,
        UrineUndertaken, UrineResult, SampleSentToLab, ConfirmatoryResult,
        FinalBACOutcome, FinalDrugOutcome, OverallAODResult, TestStatus, IsPending,
        IsNonNegative, Notes, CreatedAt, UpdatedAt)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (next_test_num(), test_date, test_time, pid, type_id, cli_id,
         oral_und, oral, bac_und, bac, 'Positive' if bac_pos else ('Negative' if bac_und else None),
         urine_und, urine_res, sample, confirm, final_bac, final_drug, overall,
         status, is_pending, is_nonneg, notes, created, created))
    tid = cur.lastrowid
    if is_nonneg:
        subs = []
        if bac_pos: subs.append(f"BAC: {bac}")
        if oral == 'Non-Negative': subs.append('Oral Fluid')
        if urine_res == 'Non-Negative': subs.append('Urine')
        cur.execute("INSERT INTO NonNegativeRecord (TestID, DetectedSubstances, TypeOfTest, Status) VALUES (?,?,?,'Closed')",
                    (tid, ', '.join(subs), 'BAC' if bac_pos else ('Oral' if oral == 'Non-Negative' else 'Urine')))
    if bac_pos:
        cur.execute("INSERT INTO PositiveBACRecord (TestID, MeasuredBAC, FinalBACOutcome, Status) VALUES (?,?,?,'Closed')",
                    (tid, bac, final_bac or 'Positive'))
    aod_stats['inserted'] += 1
wb.close()
con.commit()
print(f"  AOD: {aod_stats}")

# ── 5. Patient events ────────────────────────────────────────────────────────

print("Loading Patient tracker…")
wb = openpyxl.load_workbook(PT, read_only=True, data_only=True)
ws = wb['Patient Tracker']
rows = list(ws.iter_rows(values_only=True))
# header row = row 2 (index 1)
H = [str(h).strip().lower() if h else '' for h in rows[1]]
P = {
 'date': ci('date'), 'time': ci('time'), 'wrnwr': ci('wr/nwr'), 'name': ci('patient name'),
 'dob': ci('dob'), 'workgroup': ci('workgroup'), 'body': ci('body location'),
 'injury': ci('injury type'), 'classification': ci('classification'),
 'rtw': ci('rtw plan'), 'dr': ci('dr consult?'), 'referral': ci('referral'),
 'clinician': ci('clinician'), 'comment': ci('comment'),
}

pt_stats = {'rows':0,'inserted':0,'dupes':0,'skipped':0}
pt_dedup = set()

for i, r in enumerate(rows[2:], start=3):
    ev_date = to_date(r[P['date']])
    name = val(r[P['name']])
    if not ev_date or not name:
        pt_stats['skipped'] += 1; continue
    if is_company_name(name):
        skipped_names.append({'src':'PT','row':i,'name':name,'date':ev_date})
        pt_stats['skipped'] += 1; continue
    pt_stats['rows'] += 1

    dob = to_date(r[P['dob']]) if P['dob'] >= 0 else None
    workgroup = val(r[P['workgroup']])
    wg_emp = get_employer(workgroup) if workgroup else None
    pid = resolve(name, dob, 'PT', i)
    cli_id = get_clinician(val(r[P['clinician']]))
    comment = val(r[P['comment']])
    # formula strings like '=IF(...)' are junk
    if comment and comment.startswith('='): comment = None

    dk = (ev_date, name.strip().lower(), val(r[P['wrnwr']]) or '',
          val(r[P['body']]) or '', val(r[P['injury']]) or '',
          val(r[P['classification']]) or '', (comment or '').lower())
    if dk in pt_dedup:
        pt_stats['dupes'] += 1; continue
    pt_dedup.add(dk)

    cur.execute("""INSERT INTO PatientEvent (EventDate, EventTime, PersonID, PatientName,
        Workgroup, WorkgroupEmployerID, WrNwr, BodyLocation, InjuryType, Classification,
        RtwPlan, DrConsult, Referral, Comment, ClinicianID, CreatedAt)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (ev_date, to_time(r[P['time']]), pid, name, workgroup, wg_emp,
         val(r[P['wrnwr']]), val(r[P['body']]), val(r[P['injury']]),
         val(r[P['classification']]), val(r[P['rtw']]), bool_val(r[P['dr']]),
         val(r[P['referral']]), comment, cli_id, f"{ev_date} 00:00:00"))
    pt_stats['inserted'] += 1
wb.close()
con.commit()
print(f"  PT: {pt_stats}")

# ── 6. TBC reports ───────────────────────────────────────────────────────────

def write_xlsx(path, headers, data):
    w = Workbook(); s = w.active
    s.append(headers)
    for d in data: s.append(list(d.values()))
    w.save(path)

write_xlsx(os.path.join(BASE, 'skipped_junk_names.xlsx'),
    ['Source','Row','Value','Date'], skipped_names)
write_xlsx(os.path.join(BASE, 'TBC1_new_persons.xlsx'),
    ['Source','Row','Name (provisional)','DOB','NewPersonID'], tbc1)
write_xlsx(os.path.join(BASE, 'TBC2_review.xlsx'),
    ['Source','Row','Name (as recorded)','DOB recorded','Issue',
     'Candidate (master)','Candidate DOB','MasterPersonID','NewPersonID'], tbc2)

print(f"TBC1 (new persons, no master match): {len(tbc1)}")
print(f"TBC2 (possible matches to review): {len(tbc2)}")
print("Done →", OUT_DB)

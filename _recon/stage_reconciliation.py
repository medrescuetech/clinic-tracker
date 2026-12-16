import argparse
import collections
import datetime as dt
import hashlib
import json
import pathlib
import re
import sqlite3
import unicodedata
import zipfile
from difflib import SequenceMatcher

import openpyxl

ALLOWED = {'45819 project traveler', '45826 perdaman ceres', 'temp workgroup'}


def text(value):
    return re.sub(r'\s+', ' ', str(value)).strip() if value is not None else ''


def norm(value):
    return re.sub(r'[^\w]+', ' ', unicodedata.normalize('NFKD', text(value)).casefold()).strip()


def date(value):
    if isinstance(value, dt.datetime):
        return value.date().isoformat()
    if isinstance(value, dt.date):
        return value.isoformat()
    if isinstance(value, (int, float)) and 20000 < value < 80000:
        return openpyxl.utils.datetime.from_excel(value).date().isoformat()
    for fmt in ('%Y-%m-%d', '%d/%m/%Y', '%d/%m/%y', '%d-%m-%Y', '%Y-%m-%d %H:%M:%S', '%Y-%m-%dT%H:%M:%S'):
        try:
            return dt.datetime.strptime(text(value), fmt).date().isoformat()
        except ValueError:
            pass
    return None


def parts(value):
    value = text(value)
    if ',' in value:
        surname, given = value.split(',', 1)
        return norm(surname), norm(given)
    tokens = norm(value).split()
    return (' '.join(tokens[-1:]), ' '.join(tokens[:-1]))


def nonperson(value):
    value = norm(value)
    if not value or value == '0':
        return True
    return bool(re.search(r'\b(pty|ltd|limited|scjv|site notices|workgroup)\b', value) or
                value.startswith('perdaman ceres') or value in {'pending', 'run test', 'dna', 'unknown', 'tbc'})


def serial(value):
    if isinstance(value, (dt.date, dt.time, dt.datetime)):
        return value.isoformat()
    return value


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, default=serial, ensure_ascii=False).encode()).hexdigest()


def read_sheet(path, sheet, header_row, max_col):
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        rows = wb[sheet].iter_rows(max_col=max_col, values_only=True)
        for _ in range(header_row - 1):
            next(rows)
        headers = [text(v) or f'Column{i + 1}' for i, v in enumerate(next(rows))]
        for number, values in enumerate(rows, header_row + 1):
            yield number, dict(zip(headers, values))
    finally:
        wb.close()


def write_book(path, headers, rows):
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(headers)
    for row in rows:
        ws.append([serial(v) for v in row])
        for cell in ws[ws.max_row]:
            if isinstance(cell.value, str) and cell.value.startswith(('=', '+', '-', '@')):
                cell.data_type = 's'
    ws.freeze_panes = 'A2'
    ws.auto_filter.ref = ws.dimensions
    wb.save(path)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--master', required=True)
    parser.add_argument('--aod', required=True)
    parser.add_argument('--patient', required=True)
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    output = pathlib.Path(args.output)
    output.mkdir(exist_ok=False)
    db = sqlite3.connect(output / 'reconciliation_staging.db')
    db.executescript('''
        PRAGMA foreign_keys=ON;
        CREATE TABLE MasterPerson (MasterKey TEXT PRIMARY KEY, FullName TEXT NOT NULL, DOB TEXT, Workgroup TEXT, SourceRow INTEGER, RawJSON TEXT NOT NULL);
        CREATE TABLE SourceRow (SourceKey TEXT PRIMARY KEY, Source TEXT, Sheet TEXT, RowNumber INTEGER, Disposition TEXT, Reason TEXT, IdentityKey TEXT, RawJSON TEXT NOT NULL);
        CREATE TABLE Identity (IdentityKey TEXT PRIMARY KEY, SourceName TEXT, DOB TEXT, Decision TEXT, MasterKey TEXT REFERENCES MasterPerson(MasterKey), Reason TEXT);
        CREATE TABLE Candidate (IdentityKey TEXT REFERENCES Identity(IdentityKey), MasterKey TEXT REFERENCES MasterPerson(MasterKey), Score REAL, Reason TEXT, PRIMARY KEY(IdentityKey, MasterKey));
    ''')
    masters = {}
    exact = collections.defaultdict(list)
    by_surname = collections.defaultdict(list)
    by_dob = collections.defaultdict(list)
    stats = collections.Counter()
    excluded = []
    for row, raw in read_sheet(args.master, 'Table', 1, 66):
        stats['master_scanned'] += 1
        wg = text(raw.get('Workgroup'))
        if wg.casefold() not in ALLOWED or text(raw.get('CeasedOn')):
            stats['master_outside_filter'] += 1
            continue
        fullname = text(raw.get('LookupName')) or f"{text(raw.get('Surname'))}, {text(raw.get('GivenName'))}"
        if nonperson(fullname) or not text(raw.get('Surname')) or not text(raw.get('GivenName')):
            reason = 'Non-person label' if nonperson(fullname) else 'Missing structured surname or given name; requires review'
            excluded.append(('master', 'Table', row, fullname, reason, json.dumps(raw, default=serial)))
            stats['master_nonperson_review'] += 1
            continue
        dob = date(raw.get('BirthDate'))
        key = fingerprint(['master', row, fullname, dob])
        master = {'key': key, 'name': fullname, 'dob': dob, 'parts': parts(fullname), 'row': row, 'wg': wg}
        masters[key] = master
        exact[master['parts']].append(master)
        by_surname[master['parts'][0]].append(master)
        if dob:
            by_dob[dob].append(master)
        db.execute('INSERT INTO MasterPerson VALUES (?,?,?,?,?,?)', (key, fullname, dob, wg, row, json.dumps(raw, default=serial)))
        stats['master_staged'] += 1
    identities = {}
    references = collections.defaultdict(list)
    duplicate_rows = []
    rows_by_source = collections.defaultdict(dict)
    for source, path, sheet, header, width, name_column in (
        ('AOD', args.aod, 'AODS', 2, 22, 'Name'),
        ('AOD_BASE', args.aod, 'AOD_Base', 1, 22, 'Name'),
        ('NON_ATTENDANCE', args.aod, 'Non-Attendance', 2, 27, 'Name'),
        ('PATIENT', args.patient, 'Patient Tracker', 2, 40, 'PATIENT NAME'),
    ):
        seen = {}
        for row, raw in read_sheet(path, sheet, header, width):
            stats[source + '_scanned'] += 1
            raw_json = json.dumps(raw, default=serial, ensure_ascii=False)
            sourcekey = fingerprint([source, sheet, row, raw_json])
            name = text(raw.get(name_column))
            day = date(raw.get('Date'))
            disposition, reason, identity = 'STAGED', '', None
            if not any(v is not None and text(v) for v in raw.values()):
                disposition, reason = 'EMPTY', 'Empty row'
            elif not name or name == '0':
                disposition, reason = 'EXCLUDED_REVIEW', 'Missing person name or formula placeholder'
            elif nonperson(name):
                disposition, reason = 'EXCLUDED_REVIEW', 'Non-person label'
            elif not day:
                disposition, reason = 'EXCLUDED_REVIEW', 'Missing or invalid event date'
            else:
                dob = date(raw.get('DOB'))
                identity = fingerprint([parts(name), dob])
                identities.setdefault(identity, {'name': name, 'dob': dob, 'parts': parts(name)})
                references[identity].append(f'{source}:{sheet}:{row}')
                event_hash = fingerprint(raw)
                if event_hash in seen:
                    reason = f'Exact row duplicate candidate of row {seen[event_hash]}; retained'
                    duplicate_rows.append((source, sheet, row, seen[event_hash], name, day))
                seen[event_hash] = row
                rows_by_source[source][row] = {'name': norm(name), 'dob': dob, 'date': day}
            if disposition == 'EXCLUDED_REVIEW':
                excluded.append((source, sheet, row, name, reason, raw_json))
            stats[source + '_' + disposition] += 1
            db.execute('INSERT INTO SourceRow VALUES (?,?,?,?,?,?,?,?)', (sourcekey, source, sheet, row, disposition, reason, identity, raw_json))
    for key, identity in identities.items():
        surname, given = identity['parts']
        candidates = exact.get((surname, given), [])
        dob_matches = [m for m in candidates if identity['dob'] and identity['dob'] == m['dob']]
        target = dob_matches[0] if len(dob_matches) == 1 else None
        decision, reason = ('AUTO_EXACT_NAME_DOB', 'Unique full name and DOB') if target else ('REVIEW_NEW', 'No viable master candidate')
        pool = {m['key']: m for m in candidates + by_surname.get(surname, []) + by_dob.get(identity['dob'], [])}
        if surname:
            for msurname, group in by_surname.items():
                if SequenceMatcher(None, surname, msurname).ratio() >= .80:
                    for m in group:
                        if SequenceMatcher(None, given, m['parts'][1]).ratio() >= .65:
                            pool[m['key']] = m
        ranked = []
        for m in pool.values():
            score = SequenceMatcher(None, ' '.join(identity['parts']), ' '.join(m['parts'])).ratio()
            same_dob = bool(identity['dob'] and identity['dob'] == m['dob'])
            same_name = identity['parts'] == m['parts']
            prefix = surname == m['parts'][0] and bool(given and m['parts'][1]) and (given.startswith(m['parts'][1]) or m['parts'][1].startswith(given))
            if same_name or score >= .80 or prefix or (same_dob and score >= .55):
                why = 'Exact name' if same_name else 'Name variant'
                if same_dob:
                    why += '; DOB agrees'
                elif identity['dob'] and m['dob']:
                    why += '; DOB differs'
                else:
                    why += '; DOB missing'
                ranked.append((score, m, why))
        if not target and ranked:
            decision, reason = 'REVIEW_MATCH', 'Potential master matches; no automatic merge'
        db.execute('INSERT INTO Identity VALUES (?,?,?,?,?,?)', (key, identity['name'], identity['dob'], decision, target['key'] if target else None, reason))
        for score, m, why in sorted(ranked, key=lambda r: -r[0]):
            db.execute('INSERT INTO Candidate VALUES (?,?,?,?)', (key, m['key'], score, why))
        stats[decision] += 1
    db.commit()
    assert db.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    assert not db.execute('PRAGMA foreign_key_check').fetchall()
    columns = ['IdentityKey', 'Recorded name', 'DOB', 'Source references', 'Decision (NEW/LINK/HOLD)', 'Chosen MasterKey']
    new_rows, match_rows, audit_rows = [], [], []
    for key, name, dob, decision, target, reason in db.execute('SELECT * FROM Identity'):
        refs = '; '.join(references[key])
        audit_rows.append((key, name, dob, decision, target, reason, refs))
        if decision == 'REVIEW_NEW':
            new_rows.append((key, name, dob, refs, 'HOLD', ''))
        elif decision == 'REVIEW_MATCH':
            for masterkey, score, why in db.execute('SELECT MasterKey,Score,Reason FROM Candidate WHERE IdentityKey=? ORDER BY Score DESC', (key,)):
                m = masters[masterkey]
                match_rows.append((key, name, dob, refs, 'HOLD', '', masterkey, m['name'], m['dob'], score, why, m['row'], m['wg']))
    write_book(output / 'TBC1_new_persons.xlsx', columns, new_rows)
    write_book(output / 'TBC2_review.xlsx', columns + ['Candidate MasterKey', 'Master name', 'Master DOB', 'Similarity', 'Reason', 'Master source row', 'Master workgroup'], match_rows)
    write_book(output / 'identity_audit.xlsx', ['IdentityKey', 'Recorded name', 'DOB', 'Outcome', 'MasterKey', 'Reason', 'Source references'], audit_rows)
    write_book(output / 'excluded_rows.xlsx', ['Source', 'Sheet', 'Row', 'Recorded name', 'Reason', 'Raw source values'], excluded)
    write_book(output / 'duplicate_candidates.xlsx', ['Source', 'Sheet', 'Row', 'Previous row', 'Name', 'Date'], duplicate_rows)
    aods = collections.Counter(tuple(v.values()) for v in rows_by_source['AOD'].values())
    base = collections.Counter(tuple(v.values()) for v in rows_by_source['AOD_BASE'].values())
    stats['aod_only_identity_date_rows'] = sum((aods - base).values())
    stats['base_only_identity_date_rows'] = sum((base - aods).values())
    manifest = {'status': 'REVIEW_ONLY_NOT_FOR_PRODUCTION_REPLACEMENT', 'counts': dict(stats), 'sources': {k: {'filename': pathlib.Path(v).name, 'sha256': hashlib.file_digest(open(v, 'rb'), 'sha256').hexdigest()} for k, v in [('master', args.master), ('aod', args.aod), ('patient', args.patient)]}, 'validation': {'integrity_check': 'ok', 'foreign_key_check': 'ok'}, 'deployment': 'No application database, accounts, settings or uploads are included. Unresolved identities are HOLD. All source rows preserved; duplicate candidates retained.'}
    (output / 'manifest.json').write_text(json.dumps(manifest, indent=2), encoding='utf-8')
    db.close()
    with zipfile.ZipFile(output / 'clinic-review-preflight.zip', 'w', zipfile.ZIP_DEFLATED) as archive:
        for filename in ('reconciliation_staging.db', 'manifest.json', 'TBC1_new_persons.xlsx', 'TBC2_review.xlsx', 'identity_audit.xlsx', 'excluded_rows.xlsx', 'duplicate_candidates.xlsx'):
            archive.write(output / filename, filename)
        archive.write(pathlib.Path(__file__).with_name('deployment_preflight.py'), 'deployment_preflight.py')
        archive.write(pathlib.Path(__file__).with_name('plan_production_import.py'), 'plan_production_import.py')
    print(json.dumps(manifest, indent=2))


if __name__ == '__main__':
    main()

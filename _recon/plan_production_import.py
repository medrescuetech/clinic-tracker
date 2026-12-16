import argparse
import collections
from contextlib import closing
import csv
import datetime
import hashlib
import json
import os
import pathlib
import re
import sqlite3
import unicodedata


def norm(value):
    return re.sub(r'[^\w]+', ' ', unicodedata.normalize('NFKD', str(value or '')).casefold()).strip()


def day(value):
    if not value:
        return None
    value = str(value).strip()
    for fmt in ('%Y-%m-%d', '%Y-%m-%dT%H:%M:%S', '%Y-%m-%d %H:%M:%S', '%d/%m/%Y', '%d/%m/%y'):
        try:
            return datetime.datetime.strptime(value, fmt).date().isoformat()
        except ValueError:
            pass
    return None


def readonly(path):
    db = sqlite3.connect(pathlib.Path(path).resolve().as_uri() + '?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    db.execute('BEGIN')
    return db


def decisions(path, identities, masters):
    result = {}
    if not path:
        return result
    with open(path, newline='', encoding='utf-8-sig') as f:
        reader = csv.DictReader(f)
        if not {'IdentityKey', 'Decision', 'MasterKey'} <= set(reader.fieldnames or []):
            raise ValueError('Decisions CSV requires IdentityKey, Decision, MasterKey columns')
        for row in reader:
            key, action, target = row['IdentityKey'].strip(), row['Decision'].strip().upper(), row['MasterKey'].strip()
            if key not in identities or action not in {'HOLD', 'NEW', 'LINK'}:
                raise ValueError('Unknown identity or invalid decision')
            if action == 'LINK' and target not in masters:
                raise ValueError('LINK must reference a known master key')
            if action != 'LINK' and target:
                raise ValueError('Only LINK decisions may specify a MasterKey')
            if key in result and result[key] != (action, target):
                raise ValueError('Conflicting decisions for one identity')
            result[key] = action, target
    return result


def private_json(path, value):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        json.dump(value, f, indent=2, ensure_ascii=False)


def plan(live_path, staging_path, output, decisions_path=None):
    output = pathlib.Path(output)
    if output.exists():
        raise FileExistsError('Choose a new output directory; existing plans are never overwritten')
    with closing(readonly(live_path)) as live, closing(readonly(staging_path)) as stage:
        for label, db in [('live', live), ('staging', stage)]:
            if db.execute('PRAGMA integrity_check').fetchone()[0] != 'ok' or db.execute('PRAGMA foreign_key_check').fetchall():
                raise ValueError(label + ' database integrity or foreign-key check failed')
        masters = {r['MasterKey']: dict(r) for r in stage.execute('SELECT * FROM MasterPerson')}
        identities = {r['IdentityKey']: dict(r) for r in stage.execute('SELECT * FROM Identity')}
        approved = decisions(decisions_path, identities, masters)
        people = [dict(r) for r in live.execute('SELECT PersonID,FullName,DateOfBirth FROM Person')]
        exact, by_name, by_surname = (collections.defaultdict(list) for _ in range(3))
        for p in people:
            exact[(norm(p['FullName']), day(p['DateOfBirth']))].append(p['PersonID'])
            by_name[norm(p['FullName'])].append(p['PersonID'])
            by_surname[norm(p['FullName'].split(',')[0])].append(p['PersonID'])
        master_groups = collections.Counter((norm(m['FullName']), day(m['DOB'])) for m in masters.values())
        def map_person(name, dob):
            surname = norm(str(name or '').split(',')[0])
            name, dob = norm(name), day(dob)
            matches = exact.get((name, dob), []) if dob else []
            if len(matches) == 1:
                return {'action': 'REUSE_EXISTING', 'PersonID': matches[0], 'candidates': matches}
            candidates = sorted(set(matches + by_name.get(name, []) + by_surname.get(surname, [])))
            if candidates:
                return {'action': 'REVIEW_EXISTING_PERSON', 'PersonID': None, 'candidates': candidates}
            return {'action': 'CREATE_CANDIDATE', 'PersonID': None, 'candidates': []}
        master_plan = {}
        for key, master in masters.items():
            item = map_person(master['FullName'], master['DOB'])
            if master_groups[(norm(master['FullName']), day(master['DOB']))] > 1:
                item['action'] = 'REVIEW_DUPLICATE_MASTER'
                item['PersonID'] = None
            master_plan[key] = item
        identity_plan = {}
        for key, identity in identities.items():
            action, target = approved.get(key, ('LINK', identity['MasterKey']) if identity['Decision'] == 'AUTO_EXACT_NAME_DOB' else ('HOLD', ''))
            if action == 'HOLD':
                mapping = {'action': 'HOLD_REVIEW', 'PersonID': None, 'candidates': []}
            elif action == 'LINK':
                mapping = dict(master_plan[target])
            else:
                mapping = map_person(identity['SourceName'], identity['DOB'])
                if mapping['action'] == 'REUSE_EXISTING':
                    mapping['action'] = 'REVIEW_NEW_CONFLICTS_EXISTING'
                    mapping['PersonID'] = None
            identity_plan[key] = {**mapping, 'decision': action, 'MasterKey': target or None}
        event_by_name, event_by_person = collections.defaultdict(list), collections.defaultdict(list)
        for source, table, id_column, date_column in [('AOD', 'AODTest', 'TestID', 'TestDate'), ('PATIENT', 'PatientEvent', 'EventID', 'EventDate')]:
            for row in live.execute(f'SELECT e.*,p.FullName AS LinkedName FROM {table} e LEFT JOIN Person p ON p.PersonID=e.PersonID'):
                event = {'id': row[id_column], 'date': day(row[date_column])}
                for name in {row['LinkedName'], row['PatientName'] if source == 'PATIENT' else None} - {None, ''}:
                    event_by_name[(source, event['date'], norm(name))].append(event['id'])
                if row['PersonID']:
                    event_by_person[(source, event['date'], row['PersonID'])].append(event['id'])
        source_rows = [dict(r) for r in stage.execute("SELECT * FROM SourceRow WHERE Source IN ('AOD','PATIENT') AND Disposition='STAGED'")]
        def event_group(row):
            mapping = identity_plan[row['IdentityKey']]
            target = ('person', mapping['PersonID']) if mapping['PersonID'] else ('master', mapping['MasterKey']) if mapping['MasterKey'] else ('identity', row['IdentityKey'])
            return row['Source'], target, day(json.loads(row['RawJSON']).get('Date'))
        event_groups = collections.Counter(event_group(r) for r in source_rows)
        event_plan, counts = [], collections.Counter()
        for row in source_rows:
            raw = json.loads(row['RawJSON'])
            identity = identities[row['IdentityKey']]
            mapping = identity_plan[row['IdentityKey']]
            event_date = day(raw.get('Date'))
            names = {identity['SourceName']}
            if mapping['MasterKey']:
                names.add(masters[mapping['MasterKey']]['FullName'])
            existing = set(event_by_person.get((row['Source'], event_date, mapping['PersonID']), []))
            for name in names:
                existing.update(event_by_name.get((row['Source'], event_date, norm(name)), []))
            status = 'INSERT_CANDIDATE'
            if not event_date:
                status = 'HOLD_INVALID_DATE'
            elif mapping['action'] not in {'REUSE_EXISTING', 'CREATE_CANDIDATE'}:
                status = 'HOLD_PERSON_REVIEW'
            elif existing:
                status = 'HOLD_EXISTING_EVENT_COMPARISON'
            elif event_groups[event_group(row)] > 1:
                status = 'HOLD_MULTIPLE_SOURCE_EVENTS_SAME_DAY'
            counts[status] += 1
            event_plan.append({'SourceKey': row['SourceKey'], 'Source': row['Source'], 'Sheet': row['Sheet'], 'RowNumber': row['RowNumber'],
                               'IdentityKey': row['IdentityKey'], 'PersonID': mapping['PersonID'], 'MasterKey': mapping['MasterKey'], 'action': status,
                               'existing_event_ids_to_compare': sorted(existing)})
        source_hash = hashlib.sha256(json.dumps([(r['SourceKey'], r['RawJSON']) for r in source_rows], sort_keys=True).encode()).hexdigest()
        snapshot_hash = hashlib.sha256(json.dumps({'persons': people, 'events': event_plan}, sort_keys=True).encode()).hexdigest()
        summary = {'mode': 'PLAN_ONLY_NO_DATABASE_CHANGES', 'ready_to_apply': False,
                   'master_person_actions': dict(collections.Counter(m['action'] for m in master_plan.values())),
                   'historical_identity_actions': dict(collections.Counter(m['action'] for m in identity_plan.values())),
                   'event_actions': dict(counts), 'source_events_accounted_for': len(event_plan),
                   'source_snapshot_hash': source_hash, 'comparison_snapshot_hash': snapshot_hash,
                   'manual_decision_count': len(approved),
                   'remaining_gates': ['Resolve person and event comparison holds', 'Verify clinical field mapping on a database backup', 'Approve production apply and rollback procedure']}
        output.mkdir(mode=0o700)
        private_json(output / 'summary.json', summary)
        private_json(output / 'master_plan.json', master_plan)
        private_json(output / 'identity_plan.json', identity_plan)
        private_json(output / 'event_plan.json', event_plan)
        fd = os.open(output / 'decisions_template.csv', os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w', newline='', encoding='utf-8') as f:
            writer = csv.writer(f)
            writer.writerow(['IdentityKey', 'Decision', 'MasterKey'])
            for key, item in identity_plan.items():
                if item['decision'] == 'HOLD':
                    writer.writerow([key, 'HOLD', ''])
        return summary


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--live-db', required=True)
    parser.add_argument('--staging-db', required=True)
    parser.add_argument('--output', required=True)
    parser.add_argument('--decisions')
    args = parser.parse_args()
    print(json.dumps(plan(args.live_db, args.staging_db, args.output, args.decisions), indent=2))


if __name__ == '__main__':
    main()

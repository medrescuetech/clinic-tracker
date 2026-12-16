import argparse
import collections
from contextlib import closing
import json
import pathlib
import sqlite3
import zipfile

from stage_reconciliation import date, norm, write_book


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('directory')
    args = parser.parse_args()
    root = pathlib.Path(args.directory)
    manifest = json.loads((root / 'manifest.json').read_text(encoding='utf-8'))
    with closing(sqlite3.connect((root / 'reconciliation_staging.db').resolve().as_uri() + '?mode=ro', uri=True)) as db:
        assert db.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
        assert not db.execute('PRAGMA foreign_key_check').fetchall()
        rows = collections.defaultdict(list)
        for source, row, raw in db.execute("SELECT Source,RowNumber,RawJSON FROM SourceRow WHERE Disposition='STAGED'"):
            value = json.loads(raw)
            key = (date(value.get('Date')), norm(value.get('Name') or value.get('PATIENT NAME')), date(value.get('DOB')))
            rows[source].append((key, row, raw))
        counters = {s: collections.Counter(k for k, _, _ in records) for s, records in rows.items()}
        difference_rows = []
        for source, other in [('AOD', 'AOD_BASE'), ('AOD_BASE', 'AOD')]:
            remaining = counters[source] - counters[other]
            for key, row, raw in rows[source]:
                if remaining[key] > 0:
                    difference_rows.append((source, row, 'Identity/date differs between sheets; retain for review', raw))
                    remaining[key] -= 1
        unresolved_refs = db.execute('SELECT COUNT(*) FROM SourceRow s LEFT JOIN Identity i ON s.IdentityKey=i.IdentityKey WHERE s.IdentityKey IS NOT NULL AND i.IdentityKey IS NULL').fetchone()[0]
        assert unresolved_refs == 0
        for source, count in db.execute('SELECT Source,COUNT(*) FROM SourceRow GROUP BY Source'):
            assert count == manifest['counts'][source + '_scanned']
        coverage = {'all_source_rows_accounted_for': True, 'source_rows_stored': db.execute('SELECT COUNT(*) FROM SourceRow').fetchone()[0],
                    'missing_identity_references': unresolved_refs,
                    'aod_base_identity_date_discrepancies': len(difference_rows),
                    'nonattendance_rows_already_in_aods': sum(key in counters['AOD'] for key, _, _ in rows['NON_ATTENDANCE']),
                    'nonattendance_rows_staged': len(rows['NON_ATTENDANCE'])}
    write_book(root / 'source_discrepancies.xlsx', ['Source', 'Row', 'Reason', 'Raw source values'], difference_rows)
    manifest['validation'].update(coverage)
    (root / 'manifest.json').write_text(json.dumps(manifest, indent=2), encoding='utf-8')
    with zipfile.ZipFile(root / 'clinic-review-preflight.zip', 'w', zipfile.ZIP_DEFLATED) as archive:
        for filename in ('reconciliation_staging.db', 'manifest.json', 'TBC1_new_persons.xlsx', 'TBC2_review.xlsx', 'identity_audit.xlsx', 'excluded_rows.xlsx', 'duplicate_candidates.xlsx', 'source_discrepancies.xlsx'):
            archive.write(root / filename, filename)
        archive.write(pathlib.Path(__file__).with_name('deployment_preflight.py'), 'deployment_preflight.py')
        archive.write(pathlib.Path(__file__).with_name('plan_production_import.py'), 'plan_production_import.py')
    with zipfile.ZipFile(root / 'clinic-review-preflight.zip') as archive:
        assert archive.testzip() is None
    print(json.dumps(coverage, indent=2))


if __name__ == '__main__':
    main()

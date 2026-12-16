import argparse
from contextlib import closing
import json
import os
import pathlib
import sqlite3


def readonly(path):
    return sqlite3.connect(pathlib.Path(path).resolve().as_uri() + '?mode=ro', uri=True)


def inspect(live_path, staging_path):
    with closing(readonly(live_path)) as live, closing(readonly(staging_path)) as stage:
        for name, db in [('live', live), ('staging', stage)]:
            if db.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
                raise ValueError(name + ' database integrity check failed')
            if db.execute('PRAGMA foreign_key_check').fetchall():
                raise ValueError(name + ' database contains foreign-key violations')
        names = {r[0] for r in live.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        required = {'Person', 'AODTest', 'PatientEvent', 'Employer', 'User'}
        if not required <= names:
            raise ValueError('Live database is missing required application tables')
        outcomes = dict(stage.execute('SELECT Decision,COUNT(*) FROM Identity GROUP BY Decision'))
        return {'mode': 'READ_ONLY_NO_IMPORT',
                'live_counts': {t: live.execute('SELECT COUNT(*) FROM "' + t + '"').fetchone()[0] for t in sorted(required)},
                'staging_identity_outcomes': outcomes,
                'ready_to_apply': False,
                'blockers': ['Human decisions must be applied to HOLD identities',
                             'Existing production persons/events must be mapped before any insertion',
                             'Application-specific event field mappings and rollback must be verified on a backup'],
                'preserved': 'No changes to production accounts, settings, uploads, persons or events'}


def backup(source, destination):
    fd = os.open(destination, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(fd)
    with closing(readonly(source)) as live, closing(sqlite3.connect(destination)) as target:
        live.backup(target)
        if target.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
            raise ValueError('Backup integrity check failed')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--live-db', required=True)
    parser.add_argument('--staging-db', required=True)
    parser.add_argument('--backup', help='Optional new private backup file; never overwrites an existing path')
    args = parser.parse_args()
    result = inspect(args.live_db, args.staging_db)
    if args.backup:
        backup(args.live_db, args.backup)
        result['backup'] = 'Created and integrity-checked; live database unchanged'
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()

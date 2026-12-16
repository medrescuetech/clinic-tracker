import argparse
import datetime
import json
import os
import pathlib
import re
import sqlite3
import unicodedata


def norm(value):
    return re.sub(r'[^\w]+', ' ', unicodedata.normalize('NFKD', str(value or '')).casefold()).strip()


def parts(value):
    tokens = str(value or '').split(',')
    return (norm(tokens[0]), norm(tokens[1]).split()) if len(tokens) == 2 else ('', [])


def eligible(db):
    masters = db.execute('SELECT MasterKey,FullName,DOB,RawJSON FROM ReconcileMaster').fetchall()
    people = db.execute('SELECT PersonID,FullName,DateOfBirth FROM Person WHERE IsActive=1').fetchall()
    approved = []
    for identity in db.execute("SELECT IdentityKey,SourceName,DOB,Version FROM ReconcileIdentity WHERE Queue='REVIEW_MATCH' AND Status='PENDING'").fetchall():
        key, name, dob, version = identity
        surname, given = parts(name)
        if not surname or len(given) != 1 or not dob:
            continue
        candidates = []
        for master in masters:
            msurname, mgiven = parts(master[1])
            if msurname == surname and mgiven and mgiven[0] == given[0] and master[2] == dob:
                candidates.append(master)
        if len(candidates) != 1 or len(parts(candidates[0][1])[1]) < 2:
            continue
        master = candidates[0]
        raw_master = json.loads(master[3])
        conflicts = False
        for source, raw in db.execute("SELECT Source,RawJSON FROM ReconcileSource WHERE IdentityKey=? AND Source IN ('AOD','PATIENT')", (key,)):
            raw = json.loads(raw)
            for field, master_field in [('Company', 'Employer'), ('Employer', 'Employer'), ('Gender', 'Gender'), ('Sex', 'Gender')]:
                value, authoritative = norm(raw.get(field)), norm(raw_master.get(master_field))
                if value not in ('', '0', 'n a', 'unknown') and authoritative and value != authoritative:
                    conflicts = True
        matching_people = [p for p in people if norm(p[1]) == norm(master[1]) and p[2] == dob]
        if conflicts or len(matching_people) != 1:
            continue
        approved.append((key, master[0], matching_people[0][0], version))
    return approved


def apply(db, rows):
    for key, master, person, version in rows:
        changed = db.execute("UPDATE ReconcileIdentity SET MasterKey=?,PersonID=?,Status='RESOLVED',Version=Version+1 WHERE IdentityKey=? AND Version=? AND Status='PENDING'", (master, person, key, version)).rowcount
        if changed != 1:
            raise ValueError('Review changed during approval; transaction rolled back')
        db.execute('INSERT INTO ReconcileAudit(IdentityKey,Action,Details) VALUES(?,?,?)', (key, 'APPROVE_MISSING_MIDDLE_NAME', json.dumps({'masterKey': master, 'personId': person, 'reason': 'Source has first name only; unique matching surname/first name/DOB master with middle names; supplied employer/sex have no conflicts; unique active authoritative patient'})))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--database', required=True)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--backup')
    args = parser.parse_args()
    path = pathlib.Path(args.database).resolve()
    db = sqlite3.connect(path.as_uri() + ('?mode=rw' if args.apply else '?mode=ro'), uri=True)
    try:
        if args.apply:
            if not args.backup:
                raise ValueError('--apply requires a new --backup path')
            fd = os.open(args.backup, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            os.close(fd)
            saved = sqlite3.connect(args.backup)
            try:
                db.backup(saved)
                if saved.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
                    raise ValueError('Backup failed validation')
            finally:
                saved.close()
        db.execute('BEGIN IMMEDIATE' if args.apply else 'BEGIN')
        rows = eligible(db)
        if args.apply:
            apply(db, rows)
            db.commit()
        else:
            db.rollback()
        print(json.dumps({'mode': 'APPROVED' if args.apply else 'DRY_RUN', 'identities': len(rows), 'history': 'Events remain staged; no clinical records merged, deleted or imported'}, indent=2))
    finally:
        db.close()


if __name__ == '__main__':
    main()

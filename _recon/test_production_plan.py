import csv
from contextlib import closing
import json
import pathlib
import sqlite3
import tempfile
import unittest

from plan_production_import import plan


class ProductionPlanTests(unittest.TestCase):
    def test_readonly_plan_existing_events_holds_and_decisions(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            live, stage = root / 'live.db', root / 'stage.db'
            with closing(sqlite3.connect(live)) as db:
                db.executescript('''
                    CREATE TABLE Person(PersonID INTEGER,FullName TEXT,DateOfBirth TEXT);
                    CREATE TABLE AODTest(TestID INTEGER,TestDate TEXT,PersonID INTEGER);
                    CREATE TABLE PatientEvent(EventID INTEGER,EventDate TEXT,PersonID INTEGER,PatientName TEXT);
                    INSERT INTO Person VALUES(1,'SMITH, Mary Ann','1990-01-01');
                    INSERT INTO AODTest VALUES(7,'2026-12-16',1);
                ''')
                db.commit()
            with closing(sqlite3.connect(stage)) as db:
                db.executescript('''
                    CREATE TABLE MasterPerson(MasterKey TEXT,FullName TEXT,DOB TEXT);
                    CREATE TABLE Identity(IdentityKey TEXT,SourceName TEXT,DOB TEXT,Decision TEXT,MasterKey TEXT);
                    CREATE TABLE SourceRow(SourceKey TEXT,Source TEXT,Sheet TEXT,RowNumber INTEGER,Disposition TEXT,IdentityKey TEXT,RawJSON TEXT);
                    INSERT INTO MasterPerson VALUES('m','SMITH, Mary Ann','1990-01-01');
                    INSERT INTO Identity VALUES('i','SMITH, Mary Ann','1990-01-01','AUTO_EXACT_NAME_DOB','m');
                    INSERT INTO Identity VALUES('h','SMYTH, Mary','1991-01-01','REVIEW_MATCH',NULL);
                ''')
                for key, identity, date in [('e1', 'i', '16/12/2026'), ('e2', 'i', '17/12/2026'), ('e3', 'h', '17/12/2026')]:
                    db.execute('INSERT INTO SourceRow VALUES(?,?,?,?,?,?,?)', (key, 'AOD', 'AODS', 3, 'STAGED', identity, json.dumps({'Date': date})))
                db.commit()
            before = live.read_bytes(), stage.read_bytes()
            summary = plan(live, stage, root / 'plan')
            self.assertFalse(summary['ready_to_apply'])
            self.assertEqual(summary['event_actions'], {'HOLD_EXISTING_EVENT_COMPARISON': 1, 'INSERT_CANDIDATE': 1, 'HOLD_PERSON_REVIEW': 1})
            self.assertEqual((live.read_bytes(), stage.read_bytes()), before)
            with self.assertRaises(FileExistsError):
                plan(live, stage, root / 'plan')
            decisions = root / 'decisions.csv'
            with decisions.open('w', newline='') as f:
                writer = csv.writer(f)
                writer.writerows([['IdentityKey', 'Decision', 'MasterKey'], ['h', 'LINK', 'm']])
            result = plan(live, stage, root / 'approved', decisions)
            self.assertEqual(result['manual_decision_count'], 1)
            self.assertNotIn('HOLD_PERSON_REVIEW', result['event_actions'])
            self.assertEqual(result['event_actions']['HOLD_MULTIPLE_SOURCE_EVENTS_SAME_DAY'], 2)
            with decisions.open('a', newline='') as f:
                csv.writer(f).writerow(['h', 'NEW', ''])
            with self.assertRaisesRegex(ValueError, 'Conflicting'):
                plan(live, stage, root / 'conflict', decisions)
            self.assertEqual((live.read_bytes(), stage.read_bytes()), before)


if __name__ == '__main__':
    unittest.main()

import datetime
from contextlib import closing
import pathlib
import sqlite3
import subprocess
import sys
import tempfile
import unittest

import openpyxl
from stage_reconciliation import date, nonperson, parts
from deployment_preflight import inspect, backup


class ReconciliationTests(unittest.TestCase):
    def test_dates(self):
        self.assertEqual(date('16/12/2026'), '2026-12-16')
        self.assertEqual(date(datetime.datetime(2026, 12, 16)), '2026-12-16')
        self.assertIsNone(date(datetime.time(0)))
        self.assertIsNone(date('31/02/2026'))

    def test_full_names(self):
        self.assertEqual(parts('SMITH, Mary Ann'), ('smith', 'mary ann'))
        self.assertNotEqual(parts('SMITH, Mary Ann'), parts('SMITH, Mary Jane'))
        self.assertTrue(nonperson('Perdaman CeresPerdaman'))
        self.assertTrue(nonperson('SCJV, Site Notices'))
        self.assertFalse(nonperson('CACERES, Bryan'))
        self.assertFalse(nonperson('CLOUGH, James'))

    def test_staging_retains_events_and_holds_uncertainty(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            def workbook(path, sheets):
                wb = openpyxl.Workbook()
                wb.remove(wb.active)
                for name, rows in sheets.items():
                    ws = wb.create_sheet(name)
                    for row in rows:
                        ws.append(row)
                wb.save(path)
            master = root / 'master.xlsx'
            workbook(master, {'Table': [
                ['LookupName', 'Surname', 'GivenName', 'BirthDate', 'Workgroup', 'CeasedOn'],
                ['SMITH, Mary Ann', 'SMITH', 'Mary Ann', '1990-01-01', '45826 Perdaman Ceres', None],
                ['OTHER, Person', 'OTHER', 'Person', '1990-01-01', '45826 Perdaman Ceres', '2026-01-01'],
                ['Perdaman CeresPerdaman', 'Perdaman', None, None, 'TEMP WORKGROUP', None],
            ]})
            headers = ['Date', 'Time', 'Name', 'DOB', 'BAC']
            rows = [['16/12/2026', '09:00', 'SMITH, Mary Ann', '1990-01-01', 0],
                    ['16/12/2026', '10:00', 'SMITH, Mary Ann', '1990-01-01', 0],
                    ['16/12/2026', '11:00', 'SMITH, Mary', '1991-01-01', None]]
            aod = root / 'aod.xlsx'
            workbook(aod, {'AODS': [[], headers] + rows, 'AOD_Base': [headers] + rows,
                           'Non-Attendance': [[], headers]})
            patient = root / 'patient.xlsx'
            workbook(patient, {'Patient Tracker': [[], ['Date', 'Time', 'PATIENT NAME', 'DOB'],
                                                   ['16/12/2026', '09:00', 'SMITH, Mary Ann', '1990-01-01'],
                                                   ['16/12/2026', '10:00', 'SMITH, Mary Ann', '1990-01-01']]})
            output = root / 'output'
            cmd = [sys.executable, str(pathlib.Path(__file__).with_name('stage_reconciliation.py')),
                   '--master', str(master), '--aod', str(aod), '--patient', str(patient), '--output', str(output)]
            result = subprocess.run(cmd, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            with closing(sqlite3.connect(output / 'reconciliation_staging.db')) as db:
                self.assertEqual(db.execute('SELECT count(*) FROM MasterPerson').fetchone()[0], 1)
                self.assertEqual(db.execute("SELECT count(*) FROM SourceRow WHERE Source='PATIENT' AND Disposition='STAGED'").fetchone()[0], 2)
                self.assertEqual(db.execute("SELECT count(*) FROM Identity WHERE Decision='AUTO_EXACT_NAME_DOB'").fetchone()[0], 1)
                self.assertEqual(db.execute("SELECT count(*) FROM Identity WHERE Decision='REVIEW_MATCH'").fetchone()[0], 1)
                self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])
            live = root / 'live.db'
            with closing(sqlite3.connect(live)) as db:
                for table in ('Person', 'AODTest', 'PatientEvent', 'Employer', 'User'):
                    db.execute(f'CREATE TABLE {table} (ID INTEGER PRIMARY KEY)')
                db.execute('INSERT INTO User VALUES (1)')
                db.commit()
            before = live.read_bytes()
            result = inspect(live, output / 'reconciliation_staging.db')
            self.assertFalse(result['ready_to_apply'])
            self.assertEqual(result['live_counts']['User'], 1)
            self.assertEqual(live.read_bytes(), before)
            saved = root / 'backup.db'
            backup(live, saved)
            self.assertEqual(live.read_bytes(), before)
            with closing(sqlite3.connect(saved)) as db:
                self.assertEqual(db.execute('SELECT COUNT(*) FROM User').fetchone()[0], 1)
            with self.assertRaises(FileExistsError):
                backup(live, saved)
            self.assertNotEqual(subprocess.run(cmd, capture_output=True).returncode, 0)


if __name__ == '__main__':
    unittest.main()

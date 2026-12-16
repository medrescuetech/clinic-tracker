import collections
import datetime
import json
import os
import openpyxl

BASE = os.path.dirname(os.path.abspath(__file__))
FILES = {'aod': r'C:\Users\agill\Downloads\AOD Tracker V2.xlsx', 'patient': r'C:\Users\agill\Downloads\Patient Tracker V2.xlsx'}
report = {}
for kind, path in FILES.items():
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    report[kind] = {}
    targets = ['AOD_Base', 'AODS', 'Non-Attendance'] if kind == 'aod' else ['Patient Tracker']
    for name in targets:
        ws = wb[name]
        rows = ws.iter_rows(max_col=40, values_only=True)
        head = [next(rows) for _ in range(4)]
        print(kind, name, 'headers', [[str(v) if v is not None else None for v in r[:25]] for r in head[:2]])
        counts = collections.Counter()
        dates = []
        for r in head + list(rows):
            if not any(v is not None for v in r):
                counts['empty'] += 1
                continue
            counts['nonempty'] += 1
            v = r[0]
            counts['date_type_' + type(v).__name__] += 1
            if isinstance(v, (datetime.datetime, datetime.date)):
                dates.append(v.strftime('%Y-%m-%d'))
        result = {'dimensions': [ws.max_row, ws.max_column], 'counts': dict(counts), 'date_min': min(dates) if dates else None, 'date_max': max(dates) if dates else None}
        report[kind][name] = result
        print(json.dumps(result))
    wb.close()
with open(os.path.join(BASE, 'source_audit.json'), 'w', encoding='utf-8') as f:
    json.dump(report, f, indent=2)

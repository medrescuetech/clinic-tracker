import collections
import datetime
import json
import pathlib
import openpyxl

DATES = ('02','04','12','13','14','15','16')

def main():
    for day in DATES:
        path = pathlib.Path.home() / 'Downloads' / ('45826 - Perdaman Evacuation Report (Daily) (%s-12-2026).xlsx' % day)
        wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
        print(json.dumps({'file':path.name,'sheets':wb.sheetnames}))
        for ws in wb:
            rows = ws.iter_rows(max_col=min(ws.max_column,40), values_only=True)
            populated = 0
            workgroups = collections.Counter()
            headers = []
            for number,row in enumerate(rows,1):
                if not any(v is not None for v in row):
                    continue
                populated += 1
                if number > 1:
                    workgroups[str(row[0])] += 1
                if number <= 12:
                    headers.append((number,[str(v) if v is not None else None for v in row]))
            print(json.dumps({'sheet':ws.title,'dimensions':[ws.max_row,ws.max_column],'populated_rows':populated,'workgroups':dict(workgroups),'headers':headers[0] if headers else []}))
        wb.close()

if __name__ == '__main__':
    main()

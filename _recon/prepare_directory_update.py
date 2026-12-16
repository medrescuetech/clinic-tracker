import hashlib
import json
import pathlib
import openpyxl


def main():
    base = pathlib.Path(__file__).resolve().parent
    output = base / 'validated-review-20261216-v3' / 'december-directory-update-v2'
    output.mkdir(exist_ok=False)
    files = []
    records = []
    for day in ('02','04','12','13','14','15','16'):
        path = pathlib.Path.home() / 'Downloads' / ('45826 - Perdaman Evacuation Report (Daily) (%s-12-2026).xlsx' % day)
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
        ws = wb['EvacListReport']
        rows = ws.iter_rows(max_col=22, values_only=True)
        headers = list(next(rows))
        count = 0
        for number, row in enumerate(rows, 2):
            if not any(v is not None for v in row):
                continue
            raw = dict(zip(headers, row))
            records.append({'key': hashlib.sha256(('%s:%s' % (digest, number)).encode()).hexdigest(), 'filename': path.name, 'sha256': digest, 'sheet': ws.title, 'row': number, 'snapshot': '2026-12-%s' % day, 'raw': raw})
            count += 1
        wb.close()
        files.append({'filename': path.name, 'sha256': digest, 'rows': count})
    payload = {'version': 1, 'sources': files, 'records': records}
    (output / 'directory-evidence.json').write_text(json.dumps(payload, ensure_ascii=False, default=str), encoding='utf-8')
    print(json.dumps({'output': str(output), 'sources': files, 'records': len(records)}, indent=2))


if __name__ == '__main__':
    main()

import hashlib
import json
import pathlib
import shutil
import zipfile


def main():
    base = pathlib.Path(__file__).resolve().parent
    output = base / 'validated-review-20261216-v3' / 'december-directory-update-v2'
    files = ['update_december_directory.mjs', 'approve_new_people.mjs']
    for name in files:
        shutil.copy2(base / name, output / name)
    manifest = {'status': 'PRIVATE_PERSONNEL_DATA_NOT_FOR_WEB_ROOT', 'node': '26', 'python_required_on_server': False,
                'files': {name: hashlib.sha256((output / name).read_bytes()).hexdigest() for name in files + ['directory-evidence.json']},
                'behavior': 'Preview writes only to a new private database copy. Apply creates an SQLite backup first, preserves known DOBs, clinical events and prior review decisions. Uncertain or conflicting identities remain pending.'}
    (output / 'update-manifest.json').write_text(json.dumps(manifest, indent=2), encoding='utf-8')
    archive = output / 'clinic-december-directory-update.zip'
    with zipfile.ZipFile(archive, 'w', zipfile.ZIP_DEFLATED) as z:
        for name in files + ['directory-evidence.json', 'update-manifest.json']:
            z.write(output / name, name)
    with zipfile.ZipFile(archive) as z:
        if z.testzip():
            raise ValueError('Archive validation failed')
    print(json.dumps({'archive': str(archive), 'bytes': archive.stat().st_size, 'sha256': hashlib.sha256(archive.read_bytes()).hexdigest()}, indent=2))


if __name__ == '__main__':
    main()

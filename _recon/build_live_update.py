import argparse
import hashlib
import json
import pathlib
import shutil
import zipfile

INSTALLER = r'''import argparse
import hashlib
import json
import os
import pathlib
import shutil
import subprocess
import tempfile


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def inside(path, parent):
    return os.path.commonpath([str(path), str(parent)]) == str(parent)


def replace(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    mode = path.stat().st_mode & 0o777 if path.exists() else 0o644
    fd, name = tempfile.mkstemp(prefix='.clinic-update-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(data)
        os.chmod(name, mode)
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--app', required=True)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--backup-dir')
    parser.add_argument('--restore')
    args = parser.parse_args()
    app = pathlib.Path(args.app).resolve()
    base = pathlib.Path(__file__).resolve().parent
    if args.restore:
        saved = pathlib.Path(args.restore).resolve()
        manifest = json.loads((saved / 'backup.json').read_text())
        if str(app) != manifest['app']:
            raise ValueError('Backup belongs to a different application directory')
        for item in manifest['files']:
            if item['existed']:
                path = (saved / 'files' / item['path']).resolve()
                if not inside(path, saved / 'files') or digest(path) != item['sha256']:
                    raise ValueError('Backup verification failed')
        if args.apply:
            for item in manifest['files']:
                if item['existed']:
                    target = (app / item['path']).resolve()
                    if not inside(target, app):
                        raise ValueError('Unsafe restore target')
                    replace(target, (saved / 'files' / item['path']).read_bytes())
        print(json.dumps({'mode': 'RESTORED' if args.apply else 'RESTORE_DRY_RUN', 'new_files': 'New unused assets/modules are left in place; no files are deleted.'}, indent=2))
        return
    source = app / 'server' / 'index.js'
    original = source.read_text(encoding='utf-8')
    patch = json.loads((base / 'patch.json').read_text(encoding='utf-8'))
    anchor = 'app.use(requestLogger);'
    if original.count(anchor) != 1:
        raise ValueError('Cannot identify a unique server integration point; no changes made')
    if "app.use('/api/reconciliation'" in original and patch['mount'] not in original:
        raise ValueError('An unfamiliar reconciliation implementation exists; manual review required')
    updated = original
    if patch['import'] not in updated:
        updated = patch['import'] + '\n' + updated
    if patch['mount'] not in updated:
        updated = updated.replace(anchor, anchor + '\n' + patch['mount'])
    applied, skipped = [], []
    for rep in patch.get('replacements', []):
        expected = rep.get('count', 1)
        marker = rep.get('marker', rep['replace'])
        if marker in updated:
            skipped.append(rep.get('name', rep['find'][:40]) + ' (already applied)')
            continue
        found = updated.count(rep['find'])
        if found != expected:
            if rep.get('required', True):
                raise ValueError('Server patch %r expected %d occurrence(s), found %d; no changes made' % (rep.get('name', rep['find'][:40]), expected, found))
            skipped.append(rep.get('name', rep['find'][:40]))
            continue
        updated = updated.replace(rep['find'], rep['replace'])
        applied.append(rep.get('name', rep['find'][:40]))
    check = subprocess.run(['node', '--input-type=module', '--check'], input=updated, universal_newlines=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if check.returncode:
        raise ValueError('Server syntax validation failed: ' + check.stderr)
    changes = {'server/index.js': updated.encode('utf-8')}
    for payload in (base / 'payload').rglob('*'):
        if payload.is_file():
            changes[payload.relative_to(base / 'payload').as_posix()] = payload.read_bytes()
    for relative in changes:
        if not inside((app / relative).resolve(), app):
            raise ValueError('Update would escape application directory')
    summary = {'mode': 'APPLY' if args.apply else 'DRY_RUN', 'files': list(changes), 'server_patches': {'applied': applied, 'skipped': skipped}, 'preserved': ['root index.html routing workaround', '.htaccess', 'environment configuration', 'uploads', 'application database', 'accounts', 'other existing server source changes']}
    if args.apply:
        if not args.backup_dir:
            raise ValueError('--apply requires a new private --backup-dir outside the application directory')
        saved = pathlib.Path(args.backup_dir).resolve()
        if inside(saved, app):
            raise ValueError('Backup must be outside the application directory')
        saved.mkdir(mode=0o700)
        manifest = {'app': str(app), 'files': []}
        for relative in changes:
            target = app / relative
            item = {'path': relative, 'existed': target.exists()}
            if target.exists():
                destination = saved / 'files' / relative
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(target, destination)
                item['sha256'] = digest(destination)
            manifest['files'].append(item)
        (saved / 'backup.json').write_text(json.dumps(manifest, indent=2), encoding='utf-8')
        try:
            for relative, data in changes.items():
                replace(app / relative, data)
        except Exception:
            for item in manifest['files']:
                if item['existed']:
                    replace(app / item['path'], (saved / 'files' / item['path']).read_bytes())
            raise
        summary['backup'] = str(saved)
        summary['next'] = 'Restart Passenger, verify health and login, then load staging with a separate SQLite backup. No clinical history has been replaced.'
    print(json.dumps(summary, indent=2))


if __name__ == '__main__':
    main()
'''


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--review', required=True)
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    root = pathlib.Path(__file__).resolve().parent.parent
    app = root / 'clinic-tracker-app'
    review = pathlib.Path(args.review)
    output = pathlib.Path(args.output)
    output.mkdir(mode=0o700)
    payload = output / 'payload'
    (payload / 'server').mkdir(parents=True)
    for name in ('reconciliation.js', 'reconciliation-load.js'):
        shutil.copy2(app / 'server' / name, payload / 'server' / name)
    shutil.copytree(app / 'dist', payload / 'dist')
    (output / 'data').mkdir(mode=0o700)
    for name in ('reconciliation_staging.db', 'excluded_rows.xlsx', 'manifest.json'):
        shutil.copy2(review / name, output / 'data' / name)
    index = (app / 'server' / 'index.js').read_text(encoding='utf-8')
    mount = index.split("app.use('/api/reconciliation',", 1)[1].split('\n\nif (SERVE_FRONTEND)', 1)[0]
    # Text replacements applied to the deployed server/index.js. `find` must
    # match the PRE-UPDATE production code; `count` guards against drift.
    replacements = [
        {
            'name': 'site-tz-helper',
            'find': "const PORT = parseInt(process.env.PORT || '8080', 10);",
            'marker': "const SITE_TZ = process.env.SITE_TZ",
            'replace': "const PORT = parseInt(process.env.PORT || '8080', 10);\n"
                       "const SITE_TZ = process.env.SITE_TZ || 'Australia/Perth';\n"
                       "const siteToday = (offsetDays = 0) =>\n"
                       "  new Intl.DateTimeFormat('en-CA', { timeZone: SITE_TZ }).format(new Date(Date.now() + offsetDays * 86400000));",
            'count': 1,
        },
        {
            'name': 'site-today',
            'find': "const today = new Date().toISOString().split('T')[0];",
            'replace': "const today = siteToday();",
            'count': 3,
        },
        {
            'name': 'site-week-ago',
            'find': "const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];",
            'replace': "const weekAgo = siteToday(-7);",
            'count': 1,
        },
        {
            'name': 'site-month-ago',
            'find': "const monthAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];",
            'replace': "const monthAgo = siteToday(-30);",
            'count': 1,
        },
        {
            'name': 'site-confirmatory-date',
            'find': "confirmatoryResultDate || new Date().toISOString().split('T')[0]",
            'replace': "confirmatoryResultDate || siteToday()",
            'count': 2,
        },
        {
            'name': 'site-target-date',
            'find': "const targetDate = date || new Date().toISOString().split('T')[0];",
            'replace': "const targetDate = date || siteToday();",
            'count': 1,
        },
        {
            'name': 'site-end-date',
            'find': "const endDate = new Date();\n  endDate.setDate(endDate.getDate() + parseInt(days));",
            'replace': "const endDate = siteToday(parseInt(days) || 7);",
            'count': 1,
        },
        {
            'name': 'site-end-date-bound',
            'find': "endDate.toISOString().split('T')[0]",
            'replace': "endDate",
            'marker': ", [targetDate, endDate]);",
            'count': 1,
        },
        # Route-ordering fix: /api/users/:id shadowed /api/users/roles and
        # /api/users/me. Passthrough guards let those reach their handlers.
        {
            'name': 'users-id-passthrough',
            'find': "app.get('/api/users/:id', (req, res) => {\n"
                    "  const user = queryOne(USER_SELECT + ' WHERE u.UserID = ?', [req.params.id]);",
            'replace': "app.get('/api/users/:id', (req, res, next) => {\n"
                       "  if (req.params.id === 'roles' || req.params.id === 'me') return next();\n"
                       "  const user = queryOne(USER_SELECT + ' WHERE u.UserID = ?', [req.params.id]);",
            'count': 2,
        },
        {
            'name': 'users-me-put-passthrough',
            'find': "app.put('/api/users/:id', (req, res) => {",
            'replace': "app.put('/api/users/:id', (req, res, next) => {\n"
                       "  if (req.params.id === 'me') return next();",
            'marker': "app.put('/api/users/:id', (req, res, next) => {",
            'count': 2,
        },
    ]
    patch = {'import': "import { reconciliationRouter } from './reconciliation.js';", 'mount': "app.use('/api/reconciliation'," + mount, 'replacements': replacements}
    (output / 'patch.json').write_text(json.dumps(patch), encoding='utf-8')
    (output / 'apply-live-review.py').write_text(INSTALLER, encoding='utf-8')
    with zipfile.ZipFile(output / 'clinic-live-review-update.zip', 'w', zipfile.ZIP_DEFLATED) as archive:
        for path in output.rglob('*'):
            if path.is_file() and path.suffix != '.zip':
                archive.write(path, path.relative_to(output).as_posix())
    with zipfile.ZipFile(output / 'clinic-live-review-update.zip') as archive:
        if archive.testzip():
            raise ValueError('Archive integrity failed')
    print(json.dumps({'archive': str(output / 'clinic-live-review-update.zip'), 'sha256': hashlib.sha256((output / 'clinic-live-review-update.zip').read_bytes()).hexdigest(), 'status': 'PRIVATE_UPLOAD_OUTSIDE_WEB_ROOT_ONLY'}, indent=2))


if __name__ == '__main__':
    main()

import json
import pathlib
import subprocess
import sys
import tempfile
import unittest

from build_live_update import INSTALLER


class LiveUpdateTests(unittest.TestCase):
    def test_dry_run_apply_and_restore_preserve_deployment_configuration(self):
        with tempfile.TemporaryDirectory() as folder:
            root = pathlib.Path(folder)
            update, app = root / 'update', root / 'app'
            (update / 'payload' / 'server').mkdir(parents=True)
            (update / 'payload' / 'dist').mkdir()
            (app / 'server').mkdir(parents=True)
            (app / 'dist').mkdir()
            original = 'const app = {use() {}}; const requestLogger = () => {};\napp.use(requestLogger);\nconst today = new Date().toISOString();\n'
            (app / 'server' / 'index.js').write_text(original)
            (app / 'dist' / 'index.html').write_text('previous built frontend')
            (app / '.htaccess').write_text('passenger settings')
            (app / '.env').write_text('unchanged test fixture')
            (app / 'index.html.bak').write_text('source index routing workaround')
            (update / 'payload' / 'server' / 'reconciliation.js').write_text('export const example = true;')
            (update / 'payload' / 'dist' / 'index.html').write_text('new built frontend')
            (update / 'patch.json').write_text(json.dumps({
                'import': "import { example } from './reconciliation.js';",
                'mount': "app.use('/api/reconciliation', example);",
                'replacements': [
                    {'name': 'today-fix', 'find': "const today = new Date().toISOString();", 'replace': "const today = siteToday();", 'count': 1},
                    {'name': 'optional-miss', 'find': 'not-present', 'replace': 'x', 'count': 1, 'required': False},
                ],
            }))
            installer = update / 'apply-live-review.py'
            installer.write_text(INSTALLER)
            backup = root / 'backup'
            command = [sys.executable, str(installer), '--app', str(app), '--backup-dir', str(backup)]
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual((app / 'server' / 'index.js').read_text(), original)
            self.assertFalse(backup.exists())
            result = subprocess.run(command + ['--apply'], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn('/api/reconciliation', (app / 'server' / 'index.js').read_text())
            self.assertIn('siteToday()', (app / 'server' / 'index.js').read_text())
            self.assertEqual((app / 'dist' / 'index.html').read_text(), 'new built frontend')
            self.assertEqual((app / '.htaccess').read_text(), 'passenger settings')
            self.assertEqual((app / '.env').read_text(), 'unchanged test fixture')
            self.assertFalse((app / 'index.html').exists())
            result = subprocess.run([sys.executable, str(installer), '--app', str(app), '--restore', str(backup), '--apply'], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual((app / 'server' / 'index.js').read_text(), original)
            self.assertEqual((app / 'dist' / 'index.html').read_text(), 'previous built frontend')


if __name__ == '__main__':
    unittest.main()

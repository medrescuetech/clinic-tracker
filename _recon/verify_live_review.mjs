import assert from 'node:assert/strict';
import { DatabaseSync, backup } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadStaging, publishMasters } from '../clinic-tracker-app/server/reconciliation-load.js';

const [sourcePath, applicationPath, excludedPath] = process.argv.slice(2);
if (!sourcePath || !applicationPath) throw new Error('Provide staging database and local application database paths');
const folder = mkdtempSync(join(tmpdir(), 'clinic-reconciliation-'));
const original = new DatabaseSync(applicationPath, { readOnly: true });
const source = new DatabaseSync(sourcePath, { readOnly: true });
let db;
try {
  const path = join(folder, 'trial.db');
  await backup(original, path);
  db = new DatabaseSync(path);
  const count = table => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  const before = { users: count('User'), tests: count('AODTest'), patients: count('PatientEvent'), people: count('Person') };
  const added = loadStaging(db, source);
  assert.equal(count('User'), before.users);
  assert.equal(count('AODTest'), before.tests);
  assert.equal(count('PatientEvent'), before.patients);
  assert.equal(count('Person'), before.people);
  const repeated = loadStaging(db, source);
  assert.ok(Object.values(repeated).every(n => n === 0));
  let cli = null;
  if (excludedPath) {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('../clinic-tracker-app/server/reconciliation-load.js', import.meta.url)), '--database', path, '--source', sourcePath, '--excluded', excludedPath, '--backup', join(folder, 'before-publication.db'), '--publish-masters', '--link-exact', '--apply'], { encoding: 'utf8', timeout: 120000 });
    assert.equal(result.status, 0, result.stderr);
    cli = JSON.parse(result.stdout);
    assert.ok(cli.added.excludedMasterRows > 0);
  }
  const published = cli?.masterPatients || publishMasters(db);
  assert.equal(publishMasters(db).created, 0);
  assert.equal(count('User'), before.users);
  assert.equal(count('AODTest'), before.tests);
  assert.equal(count('PatientEvent'), before.patients);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  console.log(JSON.stringify({ trial: 'DISPOSABLE_LOCAL_COPY_ONLY', added, published, cli, preserved: before, checks: 'idempotency, account/history preservation, SQLite integrity and foreign keys passed' }, null, 2));
} finally { db?.close(); original.close(); source.close(); rmSync(folder, { recursive: true }); }
